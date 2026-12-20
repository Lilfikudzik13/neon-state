const loading = document.getElementById('loading');
    const loadNote = document.getElementById('loadNote');
    const loadProgress = document.getElementById('loadProgress');
    let bootComplete = false;
    let startupWatchdog = 0;

    function showStartupError(message) {
      if (bootComplete || loading.classList.contains('failed')) return;
      loading.classList.add('failed');
      loadProgress.style.width = '100%';
      loadNote.textContent = String(message || 'Не удалось запустить 3D-сцену.').slice(0, 180);
      let retry = document.getElementById('loadRetry');
      if (!retry) {
        retry = document.createElement('button');
        retry.id = 'loadRetry';
        retry.type = 'button';
        retry.className = 'load-retry';
        retry.textContent = 'ПОВТОРИТЬ ЗАПУСК';
        retry.addEventListener('click', () => location.reload());
        loading.querySelector('.load-card').appendChild(retry);
      }
    }

    window.addEventListener('error', event => {
      if (!bootComplete) showStartupError(`Ошибка запуска: ${event.message || 'сбой JavaScript'}`);
    });
    window.addEventListener('unhandledrejection', event => {
      if (!bootComplete) showStartupError(`Ошибка загрузки: ${event.reason?.message || event.reason || 'неизвестная ошибка'}`);
    });

    async function loadingStep(percent, message) {
      loadProgress.style.width = `${percent}%`;
      loadNote.textContent = message;
      // Give Safari a chance to paint the progress before the next build stage.
      await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
    }

    function importWithTimeout(url, timeoutMs = 30000) {
      return Promise.race([
        import(url),
        new Promise((_, reject) => setTimeout(() => reject(new Error('Превышено время ожидания загрузки 3D-движка')), timeoutMs))
      ]);
    }

    loadProgress.style.width = '12%';
    loadNote.textContent = 'Подключаем встроенный 3D-движок…';
    let THREE;
    try {
      // Three.js хранится в этом проекте: внешний CDN больше не нужен.
      THREE = await importWithTimeout('../vendor/three.module.js', 30000);
    } catch (engineError) {
      showStartupError('Не удалось загрузить встроенный 3D-движок. Открой опубликованный сайт NEON STATE и проверь соединение.');
      throw engineError;
    }

    startupWatchdog = setTimeout(() => {
      if (!bootComplete) showStartupError('Сцена загружается слишком долго. Возможно, браузеру не хватает памяти или графический модуль не запустился.');
    }, 45000);

    const root = document.getElementById('scene');
    const isMobile = matchMedia('(max-width: 800px)').matches || /iPhone|iPad|Android/i.test(navigator.userAgent);
    const reportedMemory = Number(navigator.deviceMemory || 0);
    const reportedCores = Number(navigator.hardwareConcurrency || 0);
    // Coarse mobile hardware hints are advisory; measured frame time remains authoritative.
    const isLowPower = isMobile && ((reportedMemory > 0 && reportedMemory <= 4) || (reportedCores > 0 && reportedCores <= 4));
    await loadingStep(20, '3D-движок подключён. Подготавливаем графику…');

    const scene = new THREE.Scene();
    scene.fog = new THREE.FogExp2(0x9bc7d7, 0.00155);

    const camera = new THREE.PerspectiveCamera(54, innerWidth / innerHeight, 0.1, 900);
    let renderer;
    try {
      renderer = new THREE.WebGLRenderer({ antialias: !isMobile, alpha: false, depth: true, stencil: false, preserveDrawingBuffer: false, powerPreference: isMobile ? 'low-power' : 'high-performance' });
    } catch (error) {
      loadNote.textContent = 'WebGL недоступен на этом устройстве или заблокирован браузером.';
      document.getElementById('worldStatus').textContent = 'ОШИБКА ГРАФИКИ';
      throw error;
    }
    renderer.setPixelRatio(1);
    renderer.setSize(innerWidth, innerHeight);
    renderer.outputColorSpace = THREE.SRGBColorSpace;
    renderer.toneMapping = THREE.ACESFilmicToneMapping;
    renderer.toneMappingExposure = 1.12;
    renderer.shadowMap.enabled = !isMobile;
    renderer.shadowMap.type = THREE.PCFSoftShadowMap;
    renderer.info.autoReset = true;
    root.appendChild(renderer.domElement);
    const maxAnisotropy = Math.min(renderer.capabilities.getMaxAnisotropy(), isMobile ? 2 : 8);
    await loadingStep(9, 'Графический контекст создан. Собираем материалы…');

    // Local diagnostics only: samples actual rendered frames and renderer counters.
    const gl = renderer.getContext();
    const webglVersion = gl.getParameter(gl.VERSION) || 'WebGL';
    const webglRenderer = gl.getParameter(gl.RENDERER) || 'Renderer unavailable';
    const debugInfo = gl.getExtension('WEBGL_debug_renderer_info');
    const gpuName = debugInfo ? (gl.getParameter(debugInfo.UNMASKED_RENDERER_WEBGL) || webglRenderer) : webglRenderer;
    const gpuVendor = debugInfo ? (gl.getParameter(debugInfo.UNMASKED_VENDOR_WEBGL) || 'Vendor hidden') : 'Vendor hidden by browser';
    const ua = navigator.userAgent || '';
    const browserDevice = /iPhone/i.test(ua) ? 'iPhone · Safari' : (/iPad/i.test(ua) ? 'iPad · Safari' : (/Android/i.test(ua) ? 'Android · браузер' : (isMobile ? 'Мобильный браузер' : 'Компьютер · браузер')));
    const webgpuAvailable = !!navigator.gpu;
    const perfSamples = [];
    let lastPerfUiUpdate = 0;
    let latestPerfSnapshot = null;

    const clock = new THREE.Clock();
    const rand = (() => { let s = 54891; return () => { s = (s * 1664525 + 1013904223) >>> 0; return s / 4294967296; }; })();
    const pick = arr => arr[Math.floor(rand() * arr.length)];
    const clamp = (v, a, b) => Math.max(a, Math.min(b, v));

    const world = new THREE.Group();
    scene.add(world);

    // Sky dome with a smoothly blended horizon.
    const skyUniforms = { topColor: { value: new THREE.Color('#3184b4') }, midColor: { value: new THREE.Color('#a9d8e8') }, bottomColor: { value: new THREE.Color('#e8d8c3') } };
    const skyMat = new THREE.ShaderMaterial({
      side: THREE.BackSide, depthWrite: false,
      uniforms: skyUniforms,
      vertexShader: `varying vec3 vWorldPosition; void main(){ vec4 wp=modelMatrix*vec4(position,1.0); vWorldPosition=wp.xyz; gl_Position=projectionMatrix*viewMatrix*wp; }`,
      fragmentShader: `uniform vec3 topColor; uniform vec3 midColor; uniform vec3 bottomColor; varying vec3 vWorldPosition; void main(){ float h=normalize(vWorldPosition).y; float a=smoothstep(-0.15,0.28,h); float b=smoothstep(0.18,0.88,h); vec3 c=mix(bottomColor,midColor,a); c=mix(c,topColor,b); gl_FragColor=vec4(c,1.0); }`
    });
    const sky = new THREE.Mesh(new THREE.SphereGeometry(480, 32, 18), skyMat);
    scene.add(sky);

    const hemi = new THREE.HemisphereLight(0xdff5ff, 0x52645d, 1.55);
    scene.add(hemi);
    const sun = new THREE.DirectionalLight(0xffedcf, 3.0);
    sun.position.set(-80, 115, 60);
    sun.castShadow = !isMobile;
    sun.shadow.mapSize.set(isMobile ? 1024 : 2048, isMobile ? 1024 : 2048);
    sun.shadow.radius = isMobile ? 3 : 4;
    sun.shadow.camera.left = -72; sun.shadow.camera.right = 72; sun.shadow.camera.top = 72; sun.shadow.camera.bottom = -72;
    sun.shadow.bias = -0.00025;
    scene.add(sun);
    const fill = new THREE.DirectionalLight(0x73cbe5, 0.65);
    fill.position.set(80, 35, -80); scene.add(fill);

    // Canvas-based façade textures keep the city detailed without thousands of draw calls.
    function facadeTexture(base, lit, seed) {
      const c = document.createElement('canvas'); c.width = 256; c.height = 512;
      const ctx = c.getContext('2d');
      const grad = ctx.createLinearGradient(0, 0, 256, 512);
      grad.addColorStop(0, base); grad.addColorStop(1, '#091b29');
      ctx.fillStyle = grad; ctx.fillRect(0, 0, 256, 512);
      const r = (() => { let s = seed >>> 0; return () => { s = (s * 1103515245 + 12345) >>> 0; return s / 4294967296; }; })();
      const cols = 8, rows = 17, padX = 8, padY = 8, ww = 21, wh = 21;
      for (let y = 0; y < rows; y++) {
        for (let x = 0; x < cols; x++) {
          const on = r() > 0.36;
          ctx.fillStyle = on ? (r() > .78 ? '#fbd79c' : lit) : 'rgba(2,12,22,.86)';
          ctx.fillRect(padX + x * 30, padY + y * 29, ww, wh);
          ctx.fillStyle = 'rgba(255,255,255,.10)';
          ctx.fillRect(padX + x * 30, padY + y * 29, ww, 2);
        }
      }
      for (let x = 0; x <= 256; x += 64) { ctx.fillStyle = 'rgba(190,230,240,.12)'; ctx.fillRect(x, 0, 2, 512); }
      const tex = new THREE.CanvasTexture(c); tex.colorSpace = THREE.SRGBColorSpace; tex.wrapS = THREE.RepeatWrapping; tex.wrapT = THREE.RepeatWrapping; tex.anisotropy = maxAnisotropy;
      return tex;
    }
    const facades = [
      facadeTexture('#173c50', '#70adc2', 4), facadeTexture('#263c4b', '#a8b7b2', 9),
      facadeTexture('#244c58', '#8cc6c6', 13), facadeTexture('#3b3b46', '#d2ad80', 22),
      facadeTexture('#18394c', '#8db8d3', 37)
    ];
    const buildingMats = facades.map(tex => new THREE.MeshStandardMaterial({ map: tex, roughness: .34, metalness: .3 }));
    function glassTowerMaps(seed,baseColor){
      const image=document.createElement('canvas');image.width=256;image.height=512;
      const glow=document.createElement('canvas');glow.width=256;glow.height=512;
      const c=image.getContext('2d'),e=glow.getContext('2d');
      const gradient=c.createLinearGradient(0,0,256,512);gradient.addColorStop(0,baseColor);gradient.addColorStop(1,'#071c2a');
      c.fillStyle=gradient;c.fillRect(0,0,256,512);e.fillStyle='#000000';e.fillRect(0,0,256,512);
      let state=seed>>>0;const r=()=>{state=(state*1664525+1013904223)>>>0;return state/4294967296;};
      for(let y=9;y<500;y+=20){
        for(let x=8;x<250;x+=25){
          const lit=r()>.69;
          c.fillStyle=lit?(r()>.72?'#e7c99d':'#9bc8d4'):(r()>.5?'#17394c':'#102b3c');
          c.fillRect(x,y,17,13);
          c.fillStyle='rgba(255,255,255,.12)';c.fillRect(x,y,17,1.5);
          if(lit){e.fillStyle=r()>.7?'#d8b27b':'#9fc9d7';e.fillRect(x,y,17,13);}
        }
      }
      c.fillStyle='rgba(190,230,245,.13)';
      for(let x=0;x<256;x+=64)c.fillRect(x,0,2,512);
      const map=new THREE.CanvasTexture(image),emissiveMap=new THREE.CanvasTexture(glow);
      for(const tex of [map,emissiveMap]){tex.colorSpace=THREE.SRGBColorSpace;tex.wrapS=THREE.RepeatWrapping;tex.wrapT=THREE.RepeatWrapping;tex.anisotropy=maxAnisotropy;}
      return {map,emissiveMap};
    }
    const glassTowerMats=[
      glassTowerMaps(71,'#24566b'),glassTowerMaps(82,'#294c61'),glassTowerMaps(93,'#315a66')
    ].map(({map,emissiveMap})=>new THREE.MeshPhysicalMaterial({map,emissive:0xffffff,emissiveMap,emissiveIntensity:.08,metalness:.5,roughness:.17,clearcoat:1,clearcoatRoughness:.09,envMapIntensity:1.12}));
    const shopGlassMat = new THREE.MeshPhysicalMaterial({color:0x173849,metalness:.32,roughness:.2,clearcoat:.85,clearcoatRoughness:.16});
    const glassMats = [0x254d60,0x315e70,0x20435b,0x52727b].map(c => new THREE.MeshPhysicalMaterial({ color: c, metalness: .46, roughness: .19, clearcoat: .8, clearcoatRoughness: .15 }));
    const trimMat = new THREE.MeshStandardMaterial({ color: 0x172b37, metalness: .55, roughness: .4 });
    const concrete = new THREE.MeshStandardMaterial({ color: 0xc3b9a5, roughness: .88 });
    const roadMat = new THREE.MeshStandardMaterial({ color: 0x202c33, roughness: .92 });
    const sandMat = new THREE.MeshStandardMaterial({ color: 0xd8c49d, roughness: 1 });
    const grassMat = new THREE.MeshStandardMaterial({ color: 0x436a58, roughness: 1 });

    // Lightweight procedural surface maps add material variation without external texture downloads.
    function makeSurfaceTexture(base, seed, density, palette, gridSize=0){
      const canvas=document.createElement('canvas');canvas.width=256;canvas.height=256;
      const ctx=canvas.getContext('2d');ctx.fillStyle=base;ctx.fillRect(0,0,256,256);
      let state=seed>>>0;const r=()=>{state=(state*1664525+1013904223)>>>0;return state/4294967296;};
      if(gridSize>0){
        ctx.strokeStyle='rgba(12,22,25,.22)';ctx.lineWidth=1;
        for(let x=0;x<=256;x+=gridSize){ctx.beginPath();ctx.moveTo(x,0);ctx.lineTo(x,256);ctx.stroke();}
        for(let y=0;y<=256;y+=gridSize){ctx.beginPath();ctx.moveTo(0,y);ctx.lineTo(256,y);ctx.stroke();}
        ctx.strokeStyle='rgba(255,255,255,.09)';ctx.lineWidth=.7;
        for(let x=2;x<256;x+=gridSize){ctx.beginPath();ctx.moveTo(x,0);ctx.lineTo(x,256);ctx.stroke();}
      }
      for(let i=0;i<density;i++){
        const c=palette[Math.floor(r()*palette.length)];
        const size=.35+r()*1.8;
        ctx.globalAlpha=.12+r()*.28;ctx.fillStyle=c;
        ctx.fillRect(r()*256,r()*256,size,size);
      }
      ctx.globalAlpha=1;
      const texture=new THREE.CanvasTexture(canvas);
      texture.wrapS=THREE.RepeatWrapping;texture.wrapT=THREE.RepeatWrapping;
      texture.anisotropy=maxAnisotropy;
      texture.colorSpace=THREE.SRGBColorSpace;
      return texture;
    }
    const asphaltTexture=makeSurfaceTexture('#252e32',1800,['#131c20','#5a6260','#394448','#78817d']);
    asphaltTexture.repeat.set(9,9);
    roadMat.map=asphaltTexture;roadMat.needsUpdate=true;
    const pavingTexture=makeSurfaceTexture('#92978f',1100,['#697672','#c5c4b8','#aeb0a4'],32);
    pavingTexture.repeat.set(5,5);
    const concreteTexture=makeSurfaceTexture('#bcb7aa',900,['#8f9289','#e2ddd0','#a4a49a']);
    concreteTexture.repeat.set(5,5);
    concrete.map=concreteTexture;concrete.needsUpdate=true;

    // Reuse identical box geometries instead of allocating hundreds of duplicates.
    const boxGeometryCache = new Map();
    function box(parent, x,y,z, w,h,d, mat, cast=false, receive=false) {
      const key = `${w.toFixed(3)}|${h.toFixed(3)}|${d.toFixed(3)}`;
      let geometry = boxGeometryCache.get(key);
      if (!geometry) {
        geometry = new THREE.BoxGeometry(w,h,d);
        boxGeometryCache.set(key, geometry);
      }
      const m = new THREE.Mesh(geometry, mat);
      m.position.set(x,y,z); m.castShadow = cast; m.receiveShadow = receive; parent.add(m); return m;
    }

    // Ground, sand, boulevard and waterfront promenade.
    box(world, 0, -0.8, -18, 230, 1.2, 190, grassMat, false, true);
    box(world, 0, -0.16, -61, 220, .3, 10, sandMat, false, true);
    box(world, 0, -0.06, -52.5, 220, .24, 2.4, concrete, false, true);
    box(world, 0, -0.1, -3, 26, .24, 108, roadMat, false, true);
    box(world, -15.0, .03, -3, 4.4, .34, 108, concrete, false, true);
    box(world, 15.0, .03, -3, 4.4, .34, 108, concrete, false, true);
    box(world, -19.0, .08, -3, 3.2, .42, 108, new THREE.MeshStandardMaterial({color:0x9a9d93,roughness:.95}), false, true);
    box(world, 19.0, .08, -3, 3.2, .42, 108, new THREE.MeshStandardMaterial({color:0x9a9d93,roughness:.95}), false, true);
    const lineMat = new THREE.MeshStandardMaterial({ color: 0xf3d68c, emissive: 0x3a2308, emissiveIntensity: .12 });
    for (let z = -54; z < 48; z += 8) box(world, 0, .035, z, .18, .035, 3.6, lineMat);
    const whiteLine = new THREE.MeshStandardMaterial({color:0xd9e1d7});
    box(world, -12.7, .04, -3, .12, .03, 105, whiteLine);
    box(world, 12.7, .04, -3, .12, .03, 105, whiteLine);

    // Beach and ocean with gentle vertex animation.
    const waterGeo = new THREE.PlaneGeometry(260, 145, isMobile ? (isLowPower ? 28 : 42) : 84, isMobile ? (isLowPower ? 16 : 24) : 48);
    waterGeo.rotateX(-Math.PI / 2);
    const waterMat = new THREE.MeshPhysicalMaterial({
      color: 0x137f98, metalness: .22, roughness: .105,
      clearcoat: 1, clearcoatRoughness: .055,
      envMapIntensity: isMobile ? 1.0 : 1.28,
      vertexColors: true, transparent: false
    });
    const water = new THREE.Mesh(waterGeo, waterMat); water.position.set(0, -.35, -133); water.receiveShadow = true; world.add(water);
    const waterBase = waterGeo.attributes.position.array.slice();
    const waterColorData = new Float32Array(waterGeo.attributes.position.count * 3);
    for(let i=0;i<waterGeo.attributes.position.count;i++){
      const worldZ=water.position.z+waterBase[i*3+2];
      const shoreDepth=clamp((worldZ+205.5)/145,0,1);
      const shoreGlow=clamp((shoreDepth-.72)/.28,0,1);
      const brightness=.70+shoreDepth*.25+shoreGlow*.12;
      waterColorData[i*3]=brightness*.93;
      waterColorData[i*3+1]=brightness*1.035;
      waterColorData[i*3+2]=brightness*1.09;
    }
    waterGeo.setAttribute('color',new THREE.BufferAttribute(waterColorData,3));
    const foamGeo=new THREE.PlaneGeometry(220,2.8,72,4);
    const foamMat=new THREE.ShaderMaterial({
      transparent:true,depthWrite:false,side:THREE.DoubleSide,
      uniforms:{uTime:{value:0},uStrength:{value:1}},
      vertexShader:`uniform float uTime; varying vec2 vUv; void main(){vUv=uv;vec3 p=position;p.z+=sin(p.x*.12+uTime*1.45)*.09+sin(p.x*.29-uTime*1.1)*.045;gl_Position=projectionMatrix*modelViewMatrix*vec4(p,1.0);}`,
      fragmentShader:`uniform float uTime;uniform float uStrength;varying vec2 vUv;void main(){float e1=sin(vUv.x*48.0+uTime*1.2)*.055;float e2=sin(vUv.x*91.0-uTime*1.7)*.032;float filament=sin(vUv.x*166.0+uTime*2.3)*.018;float q=vUv.y+e1+e2+filament;float mainBand=smoothstep(.07,.24,q)*(1.0-smoothstep(.62,.91,q));float lace=smoothstep(.19,.27,q)*(1.0-smoothstep(.34,.48,q));float grain=.72+.28*sin(vUv.x*190.0+uTime*2.0);float alpha=(mainBand*.34+lace*.14)*grain*uStrength;gl_FragColor=vec4(.79,.94,.9,alpha);}`
    });
    const shoreFoam=new THREE.Mesh(foamGeo,foamMat);shoreFoam.rotation.x=-Math.PI/2;shoreFoam.position.set(0,-.19,-66.15);world.add(shoreFoam);
    const shoreFoamOuter=new THREE.Mesh(foamGeo,foamMat);shoreFoamOuter.rotation.x=-Math.PI/2;shoreFoamOuter.scale.set(1,.62,1);shoreFoamOuter.position.set(0,-.205,-69.25);world.add(shoreFoamOuter);

    // Distant green coastal strip and islands on the horizon.
    const distantMat = new THREE.MeshStandardMaterial({ color: 0x3f756e, roughness: 1 });
    for (let i=0;i<9;i++) {
      const island = new THREE.Mesh(new THREE.SphereGeometry(1, 12, 8), distantMat);
      island.scale.set(10+rand()*22, 2+rand()*3, 5+rand()*8);
      island.position.set(-125+i*31, -1.6+rand()*1.2, -195-rand()*12);
      world.add(island);
    }

    // Buildings in the first Downtown / Ocean Drive district.
    const buildings = [];
    const retailSignNames = ['КАФЕ «БРИЗ»','МАРИНА','ВЕРАНДА','ПЕКАРНЯ','МАРКЕТ 24','РИВЬЕРА','ПАНОРАМА','МОРЕ И СОЛЬ'];
    const retailSignAccents = ['#55d8dc','#f3bd79','#e78ab7','#a8c9a0'];
    const roofHardwareMat = new THREE.MeshStandardMaterial({color:0x64747a,metalness:.48,roughness:.56});
    const roofGreenMat = new THREE.MeshStandardMaterial({color:0x477b5d,roughness:.94});
    const solarMat = new THREE.MeshStandardMaterial({color:0x18394d,metalness:.62,roughness:.27,emissive:0x071c2a,emissiveIntensity:.12});
    const doorHandleMat = new THREE.MeshStandardMaterial({color:0xe6c58e,metalness:.78,roughness:.24});
    const cityRoofDetailGeometries=[];
    const cityRoofGreenGeometries=[];
    const citySolarGeometries=[];
    const cityPergolaGeometries=[];

    function retailSignMaterial(label, accent) {
      const canvas=document.createElement('canvas');canvas.width=512;canvas.height=112;
      const ctx=canvas.getContext('2d');
      ctx.fillStyle='#0a202b';ctx.fillRect(0,0,512,112);
      ctx.fillStyle=accent;ctx.fillRect(0,0,9,112);
      ctx.strokeStyle='rgba(225,246,247,.38)';ctx.lineWidth=3;ctx.strokeRect(13,10,486,92);
      ctx.fillStyle='rgba(255,255,255,.07)';ctx.fillRect(18,15,476,10);
      ctx.textAlign='center';ctx.textBaseline='middle';
      ctx.shadowColor=accent;ctx.shadowBlur=14;
      let size=label.length>13?34:(label.length>10?40:48);
      ctx.font=`800 ${size}px system-ui, sans-serif`;
      ctx.fillStyle='#f4fbfa';ctx.fillText(label,260,61,450);
      ctx.shadowBlur=0;ctx.fillStyle=accent;ctx.fillRect(26,94,460,3);
      const texture=new THREE.CanvasTexture(canvas);texture.colorSpace=THREE.SRGBColorSpace;
      texture.anisotropy=maxAnisotropy;
      return new THREE.MeshStandardMaterial({map:texture,emissive:0xffffff,emissiveMap:texture,emissiveIntensity:.34,roughness:.62,metalness:.08});
    }

    function addBuilding(x,z,w,d,h, style='tower') {
      const g = new THREE.Group(); g.position.set(x,0,z); world.add(g);
      const index = Math.floor(rand()*buildingMats.length);
      let bodyMat;
      if (style === 'glass') bodyMat = pick(glassTowerMats);
      else bodyMat = buildingMats[index];
      const bodyGeometry = new THREE.BoxGeometry(w,h,d);
      if(style!=='glass'){
        const uv=bodyGeometry.attributes.uv;
        for(let i=0;i<uv.count;i++) uv.setXY(i,uv.getX(i)*Math.max(1,w/18),uv.getY(i)*Math.max(1,h/22));
        uv.needsUpdate=true;
      }
      const body = new THREE.Mesh(bodyGeometry, bodyMat);
      body.position.y = h/2; body.castShadow = true; body.receiveShadow = true; g.add(body);
      const podiumH = Math.min(5, h*.14);
      const podiumMat = new THREE.MeshStandardMaterial({color: style==='glass'?0x203b49:0x9b9b8b, roughness:.72});
      box(g,0,podiumH/2,0,w+0.5,podiumH,d+0.5,podiumMat,false,true);
      // Roof profile, parapets and a recessed mechanical crown.
      box(g,0,h+.2,0,w*.98,.4,d*.98,trimMat);
      box(g,0,h+.63,0,w*.42,.46,d*.42,trimMat);
      if (h>30) box(g,0,h+1.12,0,w*.24,.55,d*.24,trimMat);

      // Façade articulation is consolidated into a few meshes to preserve mobile performance.
      const detailGeometries=[];
      const frontZ=d/2+.075;
      const ribCount = style==='glass' ? 7 : 4;
      for(let i=0;i<ribCount;i++){
        const xx=-w*.44+i*(w*.88/Math.max(1,ribCount-1));
        const rib=new THREE.BoxGeometry(style==='glass'?.16:.22,h*.94,.18);
        rib.translate(xx,h*.5,frontZ);detailGeometries.push(rib);
      }
      if(h>22){
        const step=h>42?6.6:5.4;
        for(let yy=podiumH+step;yy<h-1;yy+=step){
          const band=new THREE.BoxGeometry(w*.99,.13,.22);
          band.translate(0,yy,frontZ+.025);detailGeometries.push(band);
        }
      }
      // Deep vertical fins and side returns create changing highlights instead of flat box façades.
      for(const side of [-1,1]){
        const fin=new THREE.BoxGeometry(.3,h*.96,.34);
        fin.translate(side*w*.495,h*.49,0);detailGeometries.push(fin);
        const sideRib=new THREE.BoxGeometry(.16,h*.9,.18);
        sideRib.translate(side*(w*.5+.025),h*.48,-d*.28);detailGeometries.push(sideRib);
      }
      // Shopfront mullions, transom and canopy supports give the street a human scale.
      for(let xx=-w*.34;xx<=w*.34;xx+=w*.17){
        const mullion=new THREE.BoxGeometry(.075,2.35,.16);
        mullion.translate(xx,2.2,d/2+.18);detailGeometries.push(mullion);
      }
      const transom=new THREE.BoxGeometry(w*.8,.09,.16);transom.translate(0,3.02,d/2+.18);detailGeometries.push(transom);
      if(style==='glass' && h>38){
        // A stepped crown and a pair of roof fins break the skyline silhouette.
        for(const side of [-1,1]){
          const crownFin=new THREE.BoxGeometry(.34,Math.min(7,h*.14),.28);
          crownFin.translate(side*w*.29,h+2.9,d*.08);detailGeometries.push(crownFin);
        }
      }
      if(detailGeometries.length){
        const detailMesh=new THREE.Mesh(mergeStaticGeometries(detailGeometries),style==='glass'?trimMat:roofHardwareMat);
        detailMesh.castShadow=true;g.add(detailMesh);
      }

      // Ground-floor glazing, recessed entrance, metal door frame and a projecting canopy.
      box(g,0,2.25,d/2+.095,w*.78,2.45,.12,shopGlassMat,false,true);
      box(g,0,3.55,d/2+.2,w*.9,.2,.55,trimMat);
      box(g,0,.24,d/2+.17,w*.92,.42,.3,trimMat);
      const doorX=w*.245, doorZ=d/2+.185;
      const doorFrameParts=[];
      for(const side of [-1,1]){
        const jamb=new THREE.BoxGeometry(.09,2.42,.14);jamb.translate(doorX+side*.78,1.36,doorZ);doorFrameParts.push(jamb);
      }
      const lintel=new THREE.BoxGeometry(1.65,.1,.14);lintel.translate(doorX,2.57,doorZ);doorFrameParts.push(lintel);
      const threshold=new THREE.BoxGeometry(1.7,.1,.38);threshold.translate(doorX,.08,doorZ+.1);doorFrameParts.push(threshold);
      const doorMesh=new THREE.Mesh(mergeStaticGeometries(doorFrameParts),roofHardwareMat);g.add(doorMesh);
      box(g,doorX+.48,1.35,doorZ+.12,.045,.36,.045,doorHandleMat);

      // Distinct Russian retail signs make the commercial ground floors readable at street level.
      if(style==='low' && rand()>.28){
        const label=retailSignNames[Math.floor(rand()*retailSignNames.length)];
        const accent=retailSignAccents[Math.floor(rand()*retailSignAccents.length)];
        box(g,0,4.12,d/2+.22,w*.66,.76,.25,trimMat);
        const face=new THREE.Mesh(new THREE.PlaneGeometry(w*.66-.16,.58),retailSignMaterial(label,accent));
        face.position.set(0,4.12,d/2+.357);g.add(face);
      }
      // Narrow awning blades catch sunlight along selected shopfronts.
      if(style==='low' && rand()>.35){
        const awningMat=new THREE.MeshStandardMaterial({color:pick([0xb87958,0x4f8990,0x9a7caa,0xd4c19b]),roughness:.82});
        box(g,0,3.38,d/2+.55,w*.72,.16,.9,awningMat);
        const awningSupportParts=[];
        for(let xx=-w*.32;xx<=w*.32;xx+=w*.16){const support=new THREE.BoxGeometry(.045,.66,.045);support.translate(xx,3.02,d/2+.93);awningSupportParts.push(support);}
        if(awningSupportParts.length) g.add(new THREE.Mesh(mergeStaticGeometries(awningSupportParts),trimMat));
      }

      // Repeating balconies with glass rails and planter boxes on residential low-rises.
      if(style==='low'){
        const balconyParts=[], balconyGreenParts=[];
        let floorIndex=0;
        for(let yy=6;yy<h-2;yy+=4.2){
          const slab=new THREE.BoxGeometry(w*.88,.12,.58);slab.translate(0,yy,d/2+.28);balconyParts.push(slab);
          const rail=new THREE.BoxGeometry(w*.86,.09,.07);rail.translate(0,yy+.58,d/2+.53);balconyParts.push(rail);
          for(let xx=-w*.4;xx<=w*.4;xx+=w*.2){
            const post=new THREE.BoxGeometry(.045,.58,.055);post.translate(xx,yy+.29,d/2+.53);balconyParts.push(post);
          }
          if(floorIndex%2===0){
            for(const px of [-w*.28,w*.28]){
              const trough=new THREE.BoxGeometry(w*.16,.22,.38);trough.translate(px,yy+.2,d/2+.48);balconyParts.push(trough);
              const leaves=new THREE.BoxGeometry(w*.13,.18,.27);leaves.translate(px,yy+.38,d/2+.47);balconyGreenParts.push(leaves);
            }
          }
          floorIndex++;
        }
        if(balconyParts.length){const balconyMesh=new THREE.Mesh(mergeStaticGeometries(balconyParts),roofHardwareMat);g.add(balconyMesh);}
        if(balconyGreenParts.length){const plants=new THREE.Mesh(mergeStaticGeometries(balconyGreenParts),roofGreenMat);g.add(plants);}
      }

      // Roofline pass: parapets, HVAC, vents and a small typology-specific feature.
      // Geometry is merged district-wide to avoid adding dozens of draw calls on phones.
      const addRoofBox=(target,cx,cy,cz,bw,bh,bd)=>{
        const geo=new THREE.BoxGeometry(bw,bh,bd);geo.translate(x+cx,cy,z+cz);target.push(geo);
      };
      if(style==='low'){
        const roofY=h+.43;
        addRoofBox(cityRoofDetailGeometries,0,roofY,-d/2,w,.22,.28);
        addRoofBox(cityRoofDetailGeometries,0,roofY,d/2,w,.22,.28);
        addRoofBox(cityRoofDetailGeometries,-w/2,roofY,0,.28,.22,d);
        addRoofBox(cityRoofDetailGeometries,w/2,roofY,0,.28,.22,d);
        // Two compact compressor units with louver-like front ribs.
        for(const side of [-1,1]){
          addRoofBox(cityRoofDetailGeometries,side*w*.24,h+.81,-d*.2,w*.2,.82,d*.23);
          for(let l=0;l<3;l++) addRoofBox(cityRoofDetailGeometries,side*w*.24,h+.68+l*.18,-d*.2+d*.117,w*.15,.035,.035);
        }
        // Some roofs become usable terraces: a pergola, planters or photovoltaic panels.
        const roofType=Math.floor(rand()*4);
        if(roofType===0){
          for(const px of [-w*.24,w*.24]) addRoofBox(cityPergolaGeometries,px,h+1.5,d*.2,.14,2.2,.14);
          addRoofBox(cityPergolaGeometries,0,h+2.75,d*.2,w*.58,.14,.18);
          for(let px=-w*.25;px<=w*.25;px+=w*.125) addRoofBox(cityPergolaGeometries,px,h+2.58,d*.2,.07,.12,d*.34);
        }else if(roofType===1){
          const panel=new THREE.BoxGeometry(w*.34,.11,d*.38);panel.rotateX(-.18);panel.translate(x-w*.2,h+.71,z-d*.16);citySolarGeometries.push(panel);
          addRoofBox(cityRoofDetailGeometries,-w*.2,h+.61,-d*.16,w*.36,.08,d*.4);
        }else if(roofType===2){
          addRoofBox(cityRoofGreenGeometries,-w*.22,h+.60,d*.2,w*.30,.18,d*.24);
          addRoofBox(cityRoofGreenGeometries,w*.22,h+.60,d*.2,w*.30,.18,d*.24);
          addRoofBox(cityRoofDetailGeometries,-w*.22,h+.45,d*.2,w*.36,.12,d*.3);
          addRoofBox(cityRoofDetailGeometries,w*.22,h+.45,d*.2,w*.36,.12,d*.3);
        }
      }else{
        addRoofBox(cityRoofDetailGeometries,0,h+.83,-d*.12,w*.34,.86,d*.32);
        addRoofBox(cityRoofDetailGeometries,0,h+1.45,-d*.12,.16,1.2,.16);
      }

      // A restrained upper-floor sign is retained as a building identity marker.
      if(h>24 && rand()>.35){
        const signMat=new THREE.MeshStandardMaterial({color:0x17333f,emissive:0x0d7380,emissiveIntensity:.8,roughness:.3});
        box(g,0,h*.76,d/2+.18,w*.42,1.1,.18,signMat);
      }
      buildings.push(g);
      return g;
    }
    // Signature architecture pass: four landmarks give the first district a readable skyline.
    // The silhouettes use compact custom geometries and merged trim to keep draw calls bounded.
    function profileTowerGeometry(levels) {
      const positions = [], uvs = [], indices = [];
      const maxY = Math.max(1,levels[levels.length-1][0]);
      const point = (level, corner) => {
        const [y, w, d, cx=0, cz=0, rotation=0] = level;
        const corners = [[-w/2,d/2],[w/2,d/2],[w/2,-d/2],[-w/2,-d/2]];
        const [lx,lz] = corners[corner];
        const c = Math.cos(rotation), sn = Math.sin(rotation);
        return [cx + lx*c + lz*sn, y, cz - lx*sn + lz*c];
      };
      for (let levelIndex=0; levelIndex<levels.length-1; levelIndex++) {
        const a=levels[levelIndex], b=levels[levelIndex+1];
        for (let side=0; side<4; side++) {
          const next=(side+1)%4;
          const p0=point(a,side), p1=point(a,next), p2=point(b,next), p3=point(b,side);
          const offset=positions.length/3;
          positions.push(...p0,...p1,...p2,...p3);
          const v0=a[0]/maxY, v1=b[0]/maxY;
          uvs.push(0,v0,1,v0,1,v1,0,v1);
          indices.push(offset,offset+1,offset+2,offset,offset+2,offset+3);
        }
      }
      const top=levels[levels.length-1], base=levels[0];
      const cap=(level, reverse=false)=>{
        const offset=positions.length/3;
        for(let i=0;i<4;i++){positions.push(...point(level,i));uvs.push(i===1||i===2?1:0,i>=2?1:0);}
        if(reverse)indices.push(offset,offset+2,offset+1,offset,offset+3,offset+2);
        else indices.push(offset,offset+1,offset+2,offset,offset+2,offset+3);
      };
      cap(top,false); cap(base,true);
      const geometry=new THREE.BufferGeometry();
      geometry.setAttribute('position',new THREE.Float32BufferAttribute(positions,3));
      geometry.setAttribute('uv',new THREE.Float32BufferAttribute(uvs,2));
      geometry.setIndex(indices); geometry.computeVertexNormals();
      return geometry;
    }

    function twistedTowerGeometry(height, radiusX, radiusZ, segments=32) {
      const rings=Array.from({length:25},(_,i)=>i/24);
      const positions=[],uvs=[],indices=[];
      for(let r=0;r<rings.length;r++){
        const t=rings[r], y=height*t;
        const taper=1-.31*t;
        const twist=.34*t;
        for(let i=0;i<=segments;i++){
          const a=i/segments*Math.PI*2+twist;
          positions.push(Math.cos(a)*radiusX*taper, y, Math.sin(a)*radiusZ*taper);
          uvs.push(i/segments*1.5, y/height);
        }
      }
      const row=segments+1;
      for(let r=0;r<rings.length-1;r++)for(let i=0;i<segments;i++){
        const a=r*row+i,b=a+1,c=b+row,d=a+row;
        indices.push(a,c,b,a,d,c);
      }
      const geometry=new THREE.BufferGeometry();
      geometry.setAttribute('position',new THREE.Float32BufferAttribute(positions,3));
      geometry.setAttribute('uv',new THREE.Float32BufferAttribute(uvs,2));
      geometry.setIndex(indices);geometry.computeVertexNormals();
      return geometry;
    }

    function landmarkNameplate(parent, label, y, z, width, accent='#8ce5e7') {
      const canvas=document.createElement('canvas');canvas.width=512;canvas.height=112;
      const ctx=canvas.getContext('2d');
      ctx.fillStyle='rgba(5,18,27,.88)';ctx.fillRect(0,0,512,112);
      ctx.strokeStyle=accent;ctx.lineWidth=3;ctx.strokeRect(4,4,504,104);
      ctx.fillStyle=accent;ctx.fillRect(22,22,4,68);
      ctx.font='700 48px Inter, Arial, sans-serif';ctx.textBaseline='middle';ctx.fillStyle='#f0fbfc';ctx.fillText(label,44,57,440);
      const texture=new THREE.CanvasTexture(canvas);texture.colorSpace=THREE.SRGBColorSpace;
      texture.anisotropy=maxAnisotropy;
      const material=new THREE.MeshBasicMaterial({map:texture,transparent:true,side:THREE.DoubleSide,depthWrite:false});
      const sign=new THREE.Mesh(new THREE.PlaneGeometry(width,width*.219),material);
      sign.position.set(0,y,z);parent.add(sign);return sign;
    }

    function makeAureliaTower(x,z) {
      const g=new THREE.Group();g.position.set(x,0,z);world.add(g);
      const levels=[
        [0,19.5,15.8,0,0,0],[6,19.5,15.8,0,0,0],[17,18.3,14.8,.15,-.1,0],
        [29,16.3,13.2,.55,-.15,0],[42,14.5,11.8,1.0,-.2,0],
        [54,12.5,10.2,1.45,-.2,0],[64,9.8,8.4,1.8,-.25,0],[69,8.7,7.6,1.8,-.25,0]
      ];
      const body=new THREE.Mesh(profileTowerGeometry(levels),glassTowerMats[0]);
      body.castShadow=true;body.receiveShadow=true;g.add(body);
      box(g,0,2.7,0,22,5.4,18, new THREE.MeshStandardMaterial({color:0x233d49,metalness:.48,roughness:.38}),false,true);
      box(g,0,5.25,9.05,17.4,4.2,.18,shopGlassMat,false,true);
      const trim=[];
      for(let i=0;i<7;i++){
        const ratio=-.43+i*(.86/6);
        const points=levels.map(level=>new THREE.Vector3(level[3]+ratio*level[1]/2,level[0],level[4]+level[2]/2+.16));
        trim.push(new THREE.TubeGeometry(new THREE.CatmullRomCurve3(points),48,.13,5,false));
      }
      for(const level of levels.slice(1,-1)){
        const band=new THREE.BoxGeometry(level[1],.17,.26);
        band.translate(level[3],level[0],level[4]+level[2]/2+.1);trim.push(band);
      }
      for(const side of [-1,1]){
        const blade=new THREE.BoxGeometry(.3,8,.38);blade.rotateZ(side*.13);blade.translate(1.8+side*3.2,68.5,-.1);trim.push(blade);
      }
      const trimMesh=new THREE.Mesh(mergeStaticGeometries(trim),trimMat);trimMesh.castShadow=true;g.add(trimMesh);
      const crown=new THREE.Mesh(new THREE.BoxGeometry(5.8,.42,5.2),new THREE.MeshStandardMaterial({color:0x7d9ca3,metalness:.72,roughness:.26}));
      crown.position.set(1.8,69.45,-.25);g.add(crown);
      const mast=new THREE.Mesh(new THREE.CylinderGeometry(.07,.16,7,8),trimMat);mast.position.set(1.8,73,-.25);g.add(mast);
      landmarkNameplate(g,'AURELIA',7.45,9.22,7.2,'#8de6e7');
      buildings.push(g);return g;
    }

    function makeMeridianTower(x,z) {
      const g=new THREE.Group();g.position.set(x,0,z);world.add(g);
      const height=63;
      const body=new THREE.Mesh(twistedTowerGeometry(height,8.5,6.6,32),glassTowerMats[1]);
      body.castShadow=!isMobile;body.receiveShadow=true;g.add(body);
      box(g,0,2.8,0,19.5,5.6,17.2,new THREE.MeshStandardMaterial({color:0x203b49,metalness:.58,roughness:.32}),false,true);
      box(g,0,5.2,8.72,15.2,4.2,.18,shopGlassMat,false,true);
      const finGeometries=[];
      for(let i=0;i<5;i++){
        const a=i/5*Math.PI*2;
        const points=[];
        for(let k=0;k<=10;k++){
          const t=k/10, taper=1-.31*t, twist=.34*t;
          const angle=a+twist;
          points.push(new THREE.Vector3(Math.cos(angle)*(8.72*taper+.15),height*t,Math.sin(angle)*(6.82*taper+.15)));
        }
        const curve=new THREE.CatmullRomCurve3(points);
        finGeometries.push(new THREE.TubeGeometry(curve,52,.16,6,false));
      }
      const fins=new THREE.Mesh(mergeStaticGeometries(finGeometries),new THREE.MeshStandardMaterial({color:0x9ab8bd,metalness:.82,roughness:.24}));
      fins.castShadow=true;g.add(fins);
      const roofDisc=new THREE.Mesh(new THREE.CircleGeometry(1,32),glassTowerMats[1]);roofDisc.rotation.x=-Math.PI/2;roofDisc.scale.set(5.72,4.48,1);roofDisc.position.y=62.96;g.add(roofDisc);
      const crownRing=new THREE.Mesh(new THREE.TorusGeometry(5.75,.22,7,40),trimMat);crownRing.rotation.x=Math.PI/2;crownRing.position.y=63.3;g.add(crownRing);
      const mast=new THREE.Mesh(new THREE.CylinderGeometry(.09,.18,8,10),trimMat);mast.position.y=67.1;g.add(mast);
      landmarkNameplate(g,'MERIDIAN',7.5,8.88,7.4,'#e7c18d');
      buildings.push(g);return g;
    }

    function makeAtriumTower(x,z) {
      const g=new THREE.Group();g.position.set(x,0,z);world.add(g);
      const wingLevels=(h,w,d,offset)=>[[0,w,d,offset,0,0],[6,w,d,offset,0,0],[h*.52,w*.94,d*.96,offset*.92,-.1,0],[h,w*.82,d*.88,offset*.78,-.2,0]];
      const left=new THREE.Mesh(profileTowerGeometry(wingLevels(37,8.2,13.8,-5.1)),glassTowerMats[2]);
      const right=new THREE.Mesh(profileTowerGeometry(wingLevels(43,8.5,13.8,5.1)),glassTowerMats[0]);
      left.castShadow=right.castShadow=true;left.receiveShadow=right.receiveShadow=true;g.add(left,right);
      box(g,0,2.7,0,21,5.4,17.5,new THREE.MeshStandardMaterial({color:0x273f49,metalness:.42,roughness:.42}),false,true);
      // A recessed illuminated atrium visually separates the two wings.
      const atriumMat=new THREE.MeshPhysicalMaterial({color:0x123748,metalness:.28,roughness:.16,clearcoat:1,emissive:0x123d4c,emissiveIntensity:.28});
      box(g,0,20,7.02,3.8,31,.34,atriumMat,false,true);
      const bridgeParts=[];
      for(const yy of [12,22,32]){
        const bridge=new THREE.BoxGeometry(10.2,.48,1.2);bridge.translate(0,yy,6.7);bridgeParts.push(bridge);
        const rail=new THREE.BoxGeometry(9.8,.1,.08);rail.translate(0,yy+.54,7.22);bridgeParts.push(rail);
      }
      for(const xx of [-9.2,-6.2,6.2,9.2]){
        const fin=new THREE.BoxGeometry(.22,40,.34);fin.translate(xx,22,7.08);bridgeParts.push(fin);
      }
      const bridgeMesh=new THREE.Mesh(mergeStaticGeometries(bridgeParts),trimMat);g.add(bridgeMesh);
      box(g,0,5.2,8.95,17.5,4.1,.16,shopGlassMat,false,true);
      box(g,0,44.1,0,8.2,.42,7.6,trimMat);
      landmarkNameplate(g,'ATRIUM ONE',7.3,9.06,8.4,'#9ccfd5');
      buildings.push(g);return g;
    }

    function makeVelaHotel(x,z) {
      const g=new THREE.Group();g.position.set(x,0,z);world.add(g);
      const stone=new THREE.MeshStandardMaterial({color:0xc2b7a3,roughness:.74});
      const warmGlass=new THREE.MeshPhysicalMaterial({color:0x315b68,metalness:.28,roughness:.19,clearcoat:1,clearcoatRoughness:.14});
      box(g,0,2.8,0,22,5.6,19,stone,false,true);
      box(g,0,3.1,9.58,18,4.7,.18,warmGlass,false,true);
      const tiers=[
        {y:7.8,h:7.2,w:20,d:16,z:-.4},
        {y:14.5,h:6.2,w:18,d:14,z:-1.1},
        {y:20.3,h:5.8,w:15.8,d:12.4,z:-1.8},
        {y:25.7,h:5.0,w:13.6,d:10.8,z:-2.3}
      ];
      const details=[];
      for(const tier of tiers){
        box(g,0,tier.y+tier.h/2,tier.z,tier.w,tier.h,tier.d,warmGlass,false,true);
        // Continuous balcony slabs on the ocean-facing side, with a slim glass balustrade.
        const front=tier.z+tier.d/2+.32;
        const slab=new THREE.BoxGeometry(tier.w+.45,.2,.88);slab.translate(0,tier.y+.2,front);details.push(slab);
        const rail=new THREE.BoxGeometry(tier.w,.12,.08);rail.translate(0,tier.y+.82,front+.34);details.push(rail);
        for(let xx=-tier.w*.46;xx<=tier.w*.46;xx+=tier.w*.23){
          const post=new THREE.BoxGeometry(.055,.62,.07);post.translate(xx,tier.y+.52,front+.34);details.push(post);
        }
        for(const side of [-1,1]){
          const fin=new THREE.BoxGeometry(.16,tier.h*.9,.3);fin.translate(side*(tier.w/2-.55),tier.y+tier.h/2,tier.z+tier.d/2+.12);details.push(fin);
        }
      }
      const detailMesh=new THREE.Mesh(mergeStaticGeometries(details),new THREE.MeshStandardMaterial({color:0xb8c8c3,metalness:.48,roughness:.3}));detailMesh.castShadow=!isMobile;detailMesh.receiveShadow=true;g.add(detailMesh);
      // Rooftop infinity pool and pergola make the hotel read as a resort, not an office block.
      const poolMat=new THREE.MeshPhysicalMaterial({color:0x2ba6b7,metalness:.18,roughness:.12,clearcoat:1,transparent:true,opacity:.9});
      box(g,-2.5,31.0,-3.6,5.2,.16,4.6,poolMat,false,true);
      const pergolaParts=[];
      for(const xx of [-4.6,4.6]){
        const post=new THREE.BoxGeometry(.18,2.3,.18);post.translate(xx,31.9,-2.2);pergolaParts.push(post);
      }
      for(let xx=-4.5;xx<=4.6;xx+=1.3){
        const slat=new THREE.BoxGeometry(.12,.12,5.4);slat.translate(xx,33.05,-2.2);pergolaParts.push(slat);
      }
      const pergola=new THREE.Mesh(mergeStaticGeometries(pergolaParts),trimMat);g.add(pergola);
      landmarkNameplate(g,'VELA RESORT',6.9,10.05,8.2,'#e7c18d');
      buildings.push(g);return g;
    }

    const placements = [
      [-57,-19,20,16,34,'tower'],[-60,-48,19,17,27,'low'],
      [57,-17,18,17,39,'tower'],[60,-48,20,17,29,'low'],
      [-25,15,17,14,26,'low'],[-48,13,18,16,32,'tower'],[25,14,18,14,31,'tower'],[48,13,17,15,24,'low'],
      [-78,-2,18,17,24,'low'],[78,-1,18,17,25,'low'],[-83,-34,17,18,20,'low'],[83,-35,17,18,23,'low'],
      [-20,-68,13,12,13,'low'],[21,-68,14,12,15,'low'],[-40,-70,15,12,18,'low'],[43,-70,15,12,16,'low'],
      [-91,-66,18,14,18,'low'],[92,-66,18,14,18,'low'],[-88,27,19,18,21,'low'],[88,27,19,18,23,'low']
    ];
    for (const p of placements) addBuilding(...p);
    if(cityRoofDetailGeometries.length){const roofs=new THREE.Mesh(mergeStaticGeometries(cityRoofDetailGeometries),roofHardwareMat);roofs.castShadow=!isMobile;roofs.receiveShadow=true;world.add(roofs);}
    if(cityRoofGreenGeometries.length) world.add(new THREE.Mesh(mergeStaticGeometries(cityRoofGreenGeometries),roofGreenMat));
    if(citySolarGeometries.length) world.add(new THREE.Mesh(mergeStaticGeometries(citySolarGeometries),solarMat));
    if(cityPergolaGeometries.length) world.add(new THREE.Mesh(mergeStaticGeometries(cityPergolaGeometries),roofHardwareMat));
    makeAureliaTower(-37,-8);
    makeMeridianTower(36,-7);
    makeAtriumTower(-31,-39);
    makeVelaHotel(31,-38);
    await loadingStep(28, 'Готовим здания и архитектурные ориентиры…');

    // Low-rise shopfront blocks along the boulevard.
    function storefront(x,z,signColor=0x40d8de){
      const g=new THREE.Group();g.position.set(x,0,z);world.add(g);
      box(g,0,3.8,0,12,7.6,9,new THREE.MeshStandardMaterial({color:0xb7b5a8,roughness:.75}),false,true);
      box(g,0,3.0,4.58,8,4.6,.18,new THREE.MeshPhysicalMaterial({color:0x173849,metalness:.3,roughness:.18,clearcoat:1}));
      box(g,0,6.9,4.72,10,.5,.5,new THREE.MeshStandardMaterial({color:0x253d48,metalness:.3}));
      const sign=new THREE.MeshStandardMaterial({color:signColor,emissive:signColor,emissiveIntensity:.85});
      box(g,0,6.3,4.9,5.5,.38,.16,sign);
      box(g,0,.18,4.9,12,.35,.3,trimMat);
    }
    storefront(-21,3,0x1acbd3); storefront(21,3,0xffa65e); storefront(-21,-22,0x8e7bff); storefront(21,-22,0xe56aa7);

    // Street-level details: curb stones, tactile paving, planter islands and bollards.
    const curbMat = new THREE.MeshStandardMaterial({ color: 0xddd4c2, roughness: .88 });
    const pavingMat = new THREE.MeshStandardMaterial({ color: 0xffffff, map:pavingTexture, roughness: .96 });
    const planterMat = new THREE.MeshStandardMaterial({ color: 0x354c43, roughness: .94 });
    for (const side of [-1,1]) {
      box(world,side*13.15,.22,-3,.34,.34,108,curbMat,false,true);
      for(let z=39;z>-51;z-=9){
        box(world,side*15.0,.205,z,1.05,.08,7.8,pavingMat,false,true);
      }
      for(let z=32;z>-46;z-=26){
        const planter=box(world,side*17.65,.42,z,2.1,.8,4.4,planterMat,false,true);
        planter.position.y=.4;
        box(world,side*17.65,.86,z,1.8,.12,4.0,grassMat);
        for(let n=0;n<3;n++){
          const shrub=new THREE.Mesh(new THREE.SphereGeometry(.55,8,6),new THREE.MeshStandardMaterial({color:n%2?0x477d58:0x568b62,roughness:1}));
          shrub.position.set(side*17.65+(n-1)*.52,1.25,z+(n%2)*.35);shrub.scale.set(1,.75,1);world.add(shrub);
        }
      }
    }
    const bollardMat = new THREE.MeshStandardMaterial({color:0x4c5a5d,metalness:.62,roughness:.4});
    for(let z=37;z>-50;z-=7){
      for(const side of [-1,1]){
        const bollard=new THREE.Mesh(new THREE.CylinderGeometry(.13,.16,.8,8),bollardMat);
        bollard.position.set(side*18.55,.43,z);world.add(bollard);
      }
    }

    // Road markings: raised pedestrian crossing, lane arrows and utility covers.
    const crosswalkMat=new THREE.MeshStandardMaterial({color:0xe9e9df,roughness:.82});
    const arrowMat=new THREE.MeshStandardMaterial({color:0xd9ddd5,roughness:.9});
    function roadArrow(x,z,flip=1){
      const g=new THREE.Group();g.position.set(x,.055,z);g.scale.set(1,1,flip);world.add(g);
      box(g,0,0,0,.16,.035,2.8,arrowMat);
      const head1=new THREE.Mesh(new THREE.BoxGeometry(.16,.035,1.2),arrowMat);head1.position.set(-.42,0,-.8);head1.rotation.y=-.58;g.add(head1);
      const head2=head1.clone();head2.position.x=.42;head2.rotation.y=.58;g.add(head2);
    }
    roadArrow(-6.2,24,1);roadArrow(6.2,24,-1);roadArrow(-6.2,-28,1);roadArrow(6.2,-28,-1);
    const utilityMat=new THREE.MeshStandardMaterial({color:0x46545a,metalness:.72,roughness:.48});
    for(const z of [30,-18,-46]){
      const cover=new THREE.Mesh(new THREE.CylinderGeometry(.62,.62,.045,24),utilityMat);
      cover.position.set(10.9,.065,z);world.add(cover);
      for(let k=0;k<5;k++){
        const slot=box(world,10.9,.091,z-.38+k*.19,.68,.018,.035,new THREE.MeshStandardMaterial({color:0x1d292e,roughness:1}));
      }
    }

    // 0.7 STREET GRID: a north collector, two side streets and neighborhood access spurs.
    // Surfaces are grouped by material; repeated markings use InstancedMesh to limit draw calls.
    const streetGrid = new THREE.Group();
    streetGrid.name = 'San Vero · Mobile Optimization 1.0';
    world.add(streetGrid);

    const collectorZ = 47.2;
    const sideStreetX = 106.8;
    const sideStreetWidth = 7.2;
    const collectorWidth = 8.4;
    const serviceStreetWidth = 6.4;
    const serviceStreetZ = [13, -18];
    const gridSidewalkMat = new THREE.MeshStandardMaterial({color:0xb8b8aa,roughness:.92});
    const gridCurbMat = new THREE.MeshStandardMaterial({color:0xd9d0bd,roughness:.86});
    const gridPavingMat = new THREE.MeshStandardMaterial({color:0x89958f,roughness:.95});
    const gridWhiteMat = new THREE.MeshStandardMaterial({color:0xe9ece4,roughness:.84});
    const gridYellowMat = new THREE.MeshStandardMaterial({color:0xe4c56f,roughness:.85,emissive:0x332008,emissiveIntensity:.08});
    const gridPlantMat = new THREE.MeshStandardMaterial({color:0x568b62,roughness:1});

    // East-west collector street: the main boulevard now has a proper urban junction.
    box(streetGrid,0,-.065,collectorZ,218,.20,collectorWidth,roadMat,false,true);
    // Slightly raised asphalt apron prevents coplanar flicker where the two roads meet.
    box(streetGrid,0,-.052,collectorZ,27,.205,collectorWidth+.25,roadMat,false,true);

    // Parallel side streets frame the existing building plots without moving the landmarks.
    for (const side of [-1,1]) {
      box(streetGrid,side*sideStreetX,-.07,-1.8,sideStreetWidth,.20,98,roadMat,false,true);

      // A narrow inner walk and a continuous outer walk establish the public right-of-way.
      box(streetGrid,side*102.35,.045,-1.8,1.55,.18,95,gridSidewalkMat,false,true);
      box(streetGrid,side*112.35,.045,-1.8,2.85,.18,95,gridSidewalkMat,false,true);
      box(streetGrid,side*103.25,.18,-1.8,.20,.30,95,gridCurbMat,false,true);
      box(streetGrid,side*110.55,.18,-1.8,.20,.30,95,gridCurbMat,false,true);

      // Side-street edge lines.
      box(streetGrid,side*103.35,.046,-1.8,.10,.025,96,gridWhiteMat);
      box(streetGrid,side*110.25,.046,-1.8,.10,.025,96,gridWhiteMat);

      // Two short local streets feed the blocks from the side street.
      for (const z of serviceStreetZ) {
        box(streetGrid,side*89.0,-.058,z,36,.20,serviceStreetWidth,roadMat,false,true);
        // Sidewalk strips on both sides of the access street.
        for (const edge of [-1,1]) {
          box(streetGrid,side*89.0,.05,z+edge*4.45,35.6,.18,2.25,gridPavingMat,false,true);
          box(streetGrid,side*89.0,.17,z+edge*3.28,35.6,.28,.18,gridCurbMat,false,true);
        }
        // A small paved turning head makes the service road read as a designed access court.
        const turnHead = new THREE.Mesh(new THREE.CircleGeometry(3.15,20),gridPavingMat);
        turnHead.rotation.x = -Math.PI/2;
        turnHead.position.set(side*71.2,.061,z);
        streetGrid.add(turnHead);
        const island = new THREE.Mesh(new THREE.CylinderGeometry(.76,.88,.42,12),planterMat);
        island.position.set(side*68.9,.26,z);
        streetGrid.add(island);
        const planting = new THREE.Mesh(new THREE.SphereGeometry(.65,10,7),gridPlantMat);
        planting.scale.set(1,.72,1);
        planting.position.set(side*68.9,.64,z);
        streetGrid.add(planting);
      }
    }

    // Collector sidewalks and curbs: one inland promenade edge and a southern urban edge.
    box(streetGrid,0,.045,54.1,218,.18,2.7,gridSidewalkMat,false,true);
    box(streetGrid,0,.045,40.5,218,.18,2.0,gridSidewalkMat,false,true);
    box(streetGrid,0,.18,52.65,218,.30,.20,gridCurbMat,false,true);
    box(streetGrid,0,.18,41.55,218,.30,.20,gridCurbMat,false,true);

    // Lane-edge lines and dashed centre lines are instanced rather than emitted as many meshes.
    box(streetGrid,0,.048,43.08,216,.025,.10,gridWhiteMat);    box(streetGrid,0,.048,51.32,216,.025,.10,gridWhiteMat);
    function addMarkingInstances(parent, geometry, material, placements) {
      if (!placements.length) return null;
      const mesh = new THREE.InstancedMesh(geometry,material,placements.length);
      mesh.name = 'Instanced road markings';
      const dummy = new THREE.Object3D();
      placements.forEach((p,i)=>{
        dummy.position.set(p.x,p.y,p.z);
        dummy.rotation.set(0,p.ry||0,0);
        dummy.scale.set(p.sx||1,1,p.sz||1);
        dummy.updateMatrix();
        mesh.setMatrixAt(i,dummy.matrix);
      });
      mesh.instanceMatrix.needsUpdate = true;
      mesh.frustumCulled = true;
      parent.add(mesh);
      return mesh;
    }

    const centreDashPlacements=[];
    for(let x=-100;x<=100;x+=9){
      if(Math.abs(x)>14) centreDashPlacements.push({x,y:.052,z:collectorZ});
    }
    for(const side of [-1,1]){
      for(let z=-45;z<=39;z+=9) centreDashPlacements.push({x:side*sideStreetX,y:.052,z,ry:Math.PI/2});
      for(const z of serviceStreetZ){
        for(let i=0;i<4;i++){const x=side*(75+i*8);centreDashPlacements.push({x,y:.052,z,ry:0});}
      }
    }
    addMarkingInstances(streetGrid,new THREE.BoxGeometry(3.7,.025,.13),gridYellowMat,centreDashPlacements);

    // Crosswalks: main avenue, collector road and local access-road junctions.
    const zebraMain=[];
    for(let i=0;i<8;i++) zebraMain.push({x:-10.6+i*3.0,y:.061,z:collectorZ});
    addMarkingInstances(streetGrid,new THREE.BoxGeometry(1.65,.04,5.2),crosswalkMat,zebraMain);

    const zebraCollector=[];
    for(const xSide of [-1,1]){
      for(let i=0;i<6;i++) zebraCollector.push({x:xSide*(15.2+i*.9),y:.061,z:collectorZ});
    }
    addMarkingInstances(streetGrid,new THREE.BoxGeometry(.52,.04,collectorWidth-.2),crosswalkMat,zebraCollector);

    const zebraSide=[];
    const zebraService=[];
    for(const side of [-1,1]){
      for(const z of serviceStreetZ){
        for(let i=0;i<6;i++) zebraSide.push({x:side*sideStreetX,y:.061,z:z-2.25+i*.9});
        for(let i=0;i<6;i++) zebraService.push({x:side*(94.5+i*.9),y:.061,z,ry:0});
      }
    }
    addMarkingInstances(streetGrid,new THREE.BoxGeometry(sideStreetWidth-.2,.04,.48),crosswalkMat,zebraSide);
    addMarkingInstances(streetGrid,new THREE.BoxGeometry(.48,.04,serviceStreetWidth-.2),crosswalkMat,zebraService);

    // Rounded curb returns soften the junction corners instead of leaving square asphalt cuts.
    const curbReturnGeometries=[];
    function addCurbReturn(cx,cz,halfX,halfZ,radius,sx,sz){
      const centreX=cx+sx*(halfX+radius);
      const centreZ=cz+sz*(halfZ+radius);
      const start=sx>0?Math.PI:0;
      const sweep=(sx===sz)?Math.PI/2:-Math.PI/2;
      const points=[];
      for(let i=0;i<=10;i++){
        const a=start+sweep*i/10;
        points.push(new THREE.Vector3(centreX+Math.cos(a)*radius,.22,centreZ+Math.sin(a)*radius));
      }
      const curve=new THREE.CatmullRomCurve3(points);
      curbReturnGeometries.push(new THREE.TubeGeometry(curve,12,.13,6,false));
    }
    // Four corners at the boulevard / collector intersection.
    for(const sx of [-1,1]) for(const sz of [-1,1]) addCurbReturn(0,collectorZ,13,collectorWidth/2,2.8,sx,sz);
    // Side-street intersections and service-street T-junctions.
    for(const side of [-1,1]){
      for(const z of [collectorZ,...serviceStreetZ]){
        const halfZ=z===collectorZ?collectorWidth/2:serviceStreetWidth/2;
        for(const sx of [-1,1]) for(const sz of [-1,1]) addCurbReturn(side*sideStreetX,z,sideStreetWidth/2,halfZ,2.25,sx,sz);
      }
    }
    streetGrid.add(new THREE.Mesh(mergeStaticGeometries(curbReturnGeometries),gridCurbMat));

    // Tactile paving pads and lowered curb ramps mark pedestrian desire lines.
    const tactileMat=new THREE.MeshStandardMaterial({color:0xd4b982,roughness:.9});
    for(const side of [-1,1]){
      for(const z of [collectorZ,...serviceStreetZ]){
        for(const offset of [-1,1]){
          const pad=box(streetGrid,side*(sideStreetX+offset*4.7),.155,z,1.15,.035,1.25,tactileMat);
          pad.rotation.y=0;
        }
      }
    }

    // Subtle lane arrows make the junctions legible from the overview camera.
    const gridArrowMat=new THREE.MeshStandardMaterial({color:0xdfe4dc,roughness:.9});
    const gridArrowParts=[];
    function addHorizontalArrow(x,z,dir){
      const shaft=new THREE.BoxGeometry(2.4,.035,.15);shaft.translate(x+dir*.2,.04,z);gridArrowParts.push(shaft);
      const wingA=new THREE.BoxGeometry(.95,.035,.15);wingA.rotateY(dir>0?-.62:.62);wingA.translate(x+dir*1.35,.04,z-.42);gridArrowParts.push(wingA);
      const wingB=new THREE.BoxGeometry(.95,.035,.15);wingB.rotateY(dir>0?.62:-.62);wingB.translate(x+dir*1.35,.04,z+.42);gridArrowParts.push(wingB);
    }
    for(const x of [-30,30]) addHorizontalArrow(x,collectorZ,x<0?1:-1);
    streetGrid.add(new THREE.Mesh(mergeStaticGeometries(gridArrowParts),gridArrowMat));

    // Coastal promenade furniture and a low seafront railing.
    const railMat=new THREE.MeshStandardMaterial({color:0x607a7d,metalness:.74,roughness:.32});
    const railParts=[];
    for(let x=-108;x<=108;x+=6){
      const post=new THREE.BoxGeometry(.12,1.0,.12);post.translate(x,.56,-54.1);railParts.push(post);
    }
    for(const y of [.35,1.02]){
      const bar=new THREE.BoxGeometry(218,.1,.1);bar.translate(0,y,-54.1);railParts.push(bar);
    }
    const rail=new THREE.Mesh(mergeStaticGeometries(railParts),railMat);world.add(rail);
    const benchWood=new THREE.MeshStandardMaterial({color:0x80664c,roughness:.86});
    const benchMetal=new THREE.MeshStandardMaterial({color:0x3c5056,metalness:.62,roughness:.4});
    function makeBench(x,z){
      const g=new THREE.Group();g.position.set(x,.18,z);world.add(g);
      box(g,0,.48,0,2.5,.16,.62,benchWood);
      box(g,0,.94,-.22,2.5,.62,.13,benchWood);
      for(const side of [-.9,.9]){
        box(g,side,.24,0,.12,.48,.48,benchMetal);
        box(g,side,.56,-.22,.12,.72,.12,benchMetal);
      }
    }
    for(let x=-90;x<=90;x+=30)makeBench(x,-51.8);
    const binMat=new THREE.MeshStandardMaterial({color:0x344c50,metalness:.45,roughness:.68});
    for(const x of [-75,-25,25,75]){
      const bin=new THREE.Mesh(new THREE.CylinderGeometry(.32,.38,.9,10),binMat);bin.position.set(x,.48,-51.7);world.add(bin);
      const lid=new THREE.Mesh(new THREE.CylinderGeometry(.34,.34,.08,10),trimMat);lid.position.set(x,.96,-51.7);world.add(lid);
    }

    // 1.7 ГОРОДСКАЯ СРЕДА: остановки, парковки и светофоры.
    // Повторяющиеся элементы используют общие геометрии и материалы.

    const parkingLineMat = new THREE.MeshStandardMaterial({color:0xe9ece4,roughness:.88});
    const parkingPlacements=[];
    for(const side of [-1,1]){
      for(const z of [-39,-7,30]){
        // Parallel parking bays along the outer edges of the side streets.
        const xInner=side*103.75;
        const xOuter=side*105.95;
        parkingPlacements.push(
          {x:xInner,y:.057,z,sx:1,sz:5.2},
          {x:xOuter,y:.057,z,sx:1,sz:5.2},
          {x:side*104.85,y:.057,z:z-2.55,sx:2.2,sz:1},
          {x:side*104.85,y:.057,z:z+2.55,sx:2.2,sz:1}
        );
      }
    }
    addMarkingInstances(streetGrid,new THREE.BoxGeometry(1,.025,1),parkingLineMat,parkingPlacements);

    const stopFrameMat = new THREE.MeshStandardMaterial({color:0x344b55,metalness:.72,roughness:.34});
    const stopRoofMat = new THREE.MeshStandardMaterial({color:0xc7d1ca,metalness:.22,roughness:.58});
    const stopGlassMat = new THREE.MeshPhysicalMaterial({color:0x8db7bd,metalness:.16,roughness:.12,transparent:true,opacity:.34,clearcoat:1,side:THREE.DoubleSide,depthWrite:false});
    const stopBenchMat = new THREE.MeshStandardMaterial({color:0x765d46,roughness:.83});
    const stopSignMat = new THREE.MeshStandardMaterial({color:0x123e52,metalness:.15,roughness:.48,emissive:0x061d2a,emissiveIntensity:.3});
    function makeBusStop(x,z,routeLabel){
      const g=new THREE.Group();g.position.set(x,0,z);streetGrid.add(g);
      // Roof and frame.
      const roof=new THREE.Mesh(new THREE.BoxGeometry(8.2,.22,2.15),stopRoofMat);
      roof.position.set(0,2.78,0);roof.castShadow=true;roof.receiveShadow=true;g.add(roof);
      const frameParts=[];
      for(const px of [-3.85,3.85]){
        const post=new THREE.BoxGeometry(.14,2.65,.14);post.translate(px,1.35,0);frameParts.push(post);
      }
      const rearHeader=new THREE.BoxGeometry(7.7,.12,.12);rearHeader.translate(0,2.63,-.88);frameParts.push(rearHeader);
      const frontHeader=new THREE.BoxGeometry(7.7,.12,.12);frontHeader.translate(0,2.63,.88);frameParts.push(frontHeader);
      const frame=new THREE.Mesh(mergeStaticGeometries(frameParts),stopFrameMat);frame.castShadow=true;g.add(frame);
      // Transparent wind screens.
      const rearGlass=new THREE.Mesh(new THREE.BoxGeometry(7.55,2.15,.035),stopGlassMat);
      rearGlass.position.set(0,1.38,-.88);g.add(rearGlass);
      for(const px of [-3.82,3.82]){
        const sideGlass=new THREE.Mesh(new THREE.BoxGeometry(.035,2.05,1.72),stopGlassMat);
        sideGlass.position.set(px,1.33,0);g.add(sideGlass);
      }
      // Public bench and a small information board.
      const benchBase=new THREE.Mesh(new THREE.BoxGeometry(3.35,.16,.54),stopBenchMat);
      benchBase.position.set(0,.64,-.28);g.add(benchBase);
      const benchBack=new THREE.Mesh(new THREE.BoxGeometry(3.35,.62,.12),stopBenchMat);
      benchBack.position.set(0,1.0,-.55);g.add(benchBack);
      const signCanvas=document.createElement('canvas');signCanvas.width=384;signCanvas.height=192;
      const ctx=signCanvas.getContext('2d');
      ctx.fillStyle='#0b2633';ctx.fillRect(0,0,384,192);
      ctx.fillStyle='#54d8df';ctx.fillRect(0,0,384,10);
      ctx.fillStyle='#f0f7f5';ctx.textAlign='center';ctx.textBaseline='middle';
      ctx.font='800 44px system-ui, sans-serif';ctx.fillText('АВТОБУС',192,66);
      ctx.font='700 54px system-ui, sans-serif';ctx.fillStyle='#80e5df';ctx.fillText(routeLabel,192,132);
      const signTexture=new THREE.CanvasTexture(signCanvas);signTexture.colorSpace=THREE.SRGBColorSpace;
      const signFace=new THREE.Mesh(new THREE.PlaneGeometry(1.65,.82),new THREE.MeshBasicMaterial({map:signTexture,side:THREE.DoubleSide}));
      signFace.position.set(4.35,2.25,.04);signFace.rotation.y=-Math.PI/2;g.add(signFace);
      const signBack=new THREE.Mesh(new THREE.BoxGeometry(1.78,.96,.12),stopSignMat);
      signBack.position.set(4.35,2.25,.04);signBack.rotation.y=-Math.PI/2;g.add(signBack);
      return g;
    }
    makeBusStop(-58,54.0,'07');
    makeBusStop(58,54.0,'12');

    // Traffic signals at the main boulevard / collector intersection.
    const signalPoleMat=new THREE.MeshStandardMaterial({color:0x35434a,metalness:.7,roughness:.38});
    const signalHousingMat=new THREE.MeshStandardMaterial({color:0x111a20,metalness:.32,roughness:.52});
    const signalRedOnMat=new THREE.MeshStandardMaterial({color:0x811a24,emissive:0xff1828,emissiveIntensity:1.35});
    const signalRedOffMat=new THREE.MeshStandardMaterial({color:0x351419,emissive:0x5b0d16,emissiveIntensity:.08});
    const signalAmberMat=new THREE.MeshStandardMaterial({color:0x493616,emissive:0x8c5a16,emissiveIntensity:.12});
    const signalGreenOnMat=new THREE.MeshStandardMaterial({color:0x167347,emissive:0x35ff9b,emissiveIntensity:1.25});
    const signalGreenOffMat=new THREE.MeshStandardMaterial({color:0x102c22,emissive:0x073a24,emissiveIntensity:.06});
    const signalPoleGeometry=new THREE.CylinderGeometry(.10,.14,5.9,8);
    const signalHousingGeometry=new THREE.BoxGeometry(.56,1.5,.48);
    const signalLensGeometry=new THREE.SphereGeometry(.15,10,8);
    function makeTrafficSignal(x,z,faceRotation,greenActive){
      const g=new THREE.Group();g.position.set(x,0,z);g.rotation.y=faceRotation;streetGrid.add(g);
      const pole=new THREE.Mesh(signalPoleGeometry,signalPoleMat);pole.position.y=2.95;pole.castShadow=true;g.add(pole);
      const arm=new THREE.Mesh(new THREE.BoxGeometry(.95,.12,.12),signalPoleMat);
      arm.position.set(.4,5.65,0);g.add(arm);
      const housing=new THREE.Mesh(signalHousingGeometry,signalHousingMat);
      housing.position.set(.4,5.0,.02);g.add(housing);
      const lenses=[
        {y:5.48,mat:greenActive?signalRedOffMat:signalRedOnMat},
        {y:5.0,mat:signalAmberMat},
        {y:4.52,mat:greenActive?signalGreenOnMat:signalGreenOffMat}
      ];
      for(const lens of lenses){
        const bulb=new THREE.Mesh(signalLensGeometry,lens.mat);
        bulb.scale.set(.78,.78,.42);bulb.position.set(.4,lens.y,.275);g.add(bulb);
      }
      const visor=new THREE.Mesh(new THREE.BoxGeometry(.76,.12,.66),signalHousingMat);
      visor.position.set(.4,5.78,.02);g.add(visor);
      return g;
    }
    // Four corners share geometry and material; active aspects are intentionally static in this visual stage.
    makeTrafficSignal(-14.35,40.55,-Math.PI/2,true);
    makeTrafficSignal(14.35,53.85,Math.PI/2,true);
    makeTrafficSignal(-14.35,53.85,-Math.PI/2,false);
    makeTrafficSignal(14.35,40.55,Math.PI/2,false);

    // 1.8 ГОРОДСКАЯ НАВИГАЦИЯ: названия улиц, дорожные знаки и велопарковки.
    // Надписи рисуются на локальных CanvasTexture; сетевые ресурсы не требуются.
    const streetSignPoleMat=new THREE.MeshStandardMaterial({color:0x46575a,metalness:.72,roughness:.36});
    const streetSignBodyMat=new THREE.MeshStandardMaterial({color:0x102f3d,metalness:.36,roughness:.42});
    const streetSignAccentMat=new THREE.MeshStandardMaterial({color:0x45cbd0,metalness:.25,roughness:.48,emissive:0x073b42,emissiveIntensity:.24});
    function makeStreetSign(x,z,yaw,title,subtitle,accent='#65d9dc'){
      const g=new THREE.Group();g.position.set(x,0,z);g.rotation.y=yaw;streetGrid.add(g);
      const pole=new THREE.Mesh(new THREE.CylinderGeometry(.065,.085,3.15,8),streetSignPoleMat);
      pole.position.y=1.575;pole.castShadow=true;g.add(pole);
      const board=new THREE.Mesh(new THREE.BoxGeometry(2.6,.88,.15),streetSignBodyMat);
      board.position.set(0,2.7,0);board.castShadow=true;g.add(board);
      const canvas=document.createElement('canvas');canvas.width=512;canvas.height=176;
      const ctx=canvas.getContext('2d');
      ctx.fillStyle='#0b2633';ctx.fillRect(0,0,512,176);
      ctx.fillStyle=accent;ctx.fillRect(0,0,10,176);
      ctx.strokeStyle='rgba(225,246,247,.35)';ctx.lineWidth=3;ctx.strokeRect(16,12,480,152);
      ctx.textAlign='center';ctx.textBaseline='middle';
      ctx.font='800 44px system-ui,sans-serif';ctx.fillStyle='#f4fbfa';ctx.fillText(title,264,66,454);
      ctx.font='600 25px system-ui,sans-serif';ctx.fillStyle=accent;ctx.fillText(subtitle,264,121,454);
      const texture=new THREE.CanvasTexture(canvas);texture.colorSpace=THREE.SRGBColorSpace;
      const face=new THREE.Mesh(new THREE.PlaneGeometry(2.42,.74),new THREE.MeshBasicMaterial({map:texture,side:THREE.DoubleSide}));
      face.position.set(0,2.7,.079);g.add(face);
      return g;
    }
    makeStreetSign(-18.2,43.0,0,'ОКЕАН-ДРАЙВ','НАБЕРЕЖНАЯ');
    makeStreetSign(18.2,51.4,Math.PI,'ПР. САН-ВЕРО','ЦЕНТР');
    makeStreetSign(-111.9,33.8,-Math.PI/2,'УЛ. МАРИНЫ','ПРИБРЕЖНЫЙ РАЙОН','#edc58e');
    makeStreetSign(111.9,-41.8,Math.PI/2,'УЛ. ПАЛЬМОВАЯ','ОКЕАН-ДРАЙВ','#edc58e');

    // Дополнительные указатели парковки возле боковых улиц.
    const parkingSignMat=new THREE.MeshStandardMaterial({color:0x155f91,metalness:.18,roughness:.48});
    function makeParkingSign(x,z,yaw){
      const g=new THREE.Group();g.position.set(x,0,z);g.rotation.y=yaw;streetGrid.add(g);
      const pole=new THREE.Mesh(new THREE.CylinderGeometry(.055,.075,2.6,8),streetSignPoleMat);
      pole.position.y=1.3;g.add(pole);
      const plate=new THREE.Mesh(new THREE.BoxGeometry(.78,.92,.13),parkingSignMat);
      plate.position.set(0,2.25,0);g.add(plate);
      const canvas=document.createElement('canvas');canvas.width=160;canvas.height=192;
      const ctx=canvas.getContext('2d');ctx.fillStyle='#176a9b';ctx.fillRect(0,0,160,192);
      ctx.strokeStyle='#e7f5fa';ctx.lineWidth=7;ctx.strokeRect(8,8,144,176);
      ctx.fillStyle='#ffffff';ctx.font='800 128px system-ui,sans-serif';ctx.textAlign='center';ctx.textBaseline='middle';ctx.fillText('P',80,98);
      const texture=new THREE.CanvasTexture(canvas);texture.colorSpace=THREE.SRGBColorSpace;
      const face=new THREE.Mesh(new THREE.PlaneGeometry(.68,.82),new THREE.MeshBasicMaterial({map:texture,side:THREE.DoubleSide}));
      face.position.set(0,2.25,.071);g.add(face);
    }
    makeParkingSign(-112.1,-31.0,-Math.PI/2);
    makeParkingSign(112.1,23.0,Math.PI/2);

    // Bicycle racks: repeated steel hoops grouped into four compact sidewalk objects.
    const bikeRackMat=new THREE.MeshStandardMaterial({color:0x82979a,metalness:.84,roughness:.24});
    function makeBikeRack(x,z,yaw=0){
      const g=new THREE.Group();g.position.set(x,.04,z);g.rotation.y=yaw;streetGrid.add(g);
      const hoops=[];
      for(let i=0;i<3;i++){
        const cx=(i-1)*1.05;
        const curve=new THREE.CatmullRomCurve3([
          new THREE.Vector3(cx-.32,.05,0),
          new THREE.Vector3(cx-.32,.56,0),
          new THREE.Vector3(cx-.23,.88,0),
          new THREE.Vector3(cx+.23,.88,0),
          new THREE.Vector3(cx+.32,.56,0),
          new THREE.Vector3(cx+.32,.05,0)
        ]);
        hoops.push(new THREE.TubeGeometry(curve,14,.045,7,false));
      }
      const rack=new THREE.Mesh(mergeStaticGeometries(hoops),bikeRackMat);
      rack.castShadow=true;g.add(rack);
      const foot=new THREE.Mesh(new THREE.BoxGeometry(3.35,.055,.34),streetSignPoleMat);
      foot.position.y=.045;g.add(foot);
      return g;
    }
    makeBikeRack(-21,9.2,0);
    makeBikeRack(21,9.2,0);
    makeBikeRack(-21,-16.2,0);
    makeBikeRack(21,-16.2,0);

    // Невысокие зелёные островки связывают остановки, магазины и пешеходные маршруты.
    const urbanPlanterMat=new THREE.MeshStandardMaterial({color:0x435b4c,roughness:.94});
    const urbanSoilMat=new THREE.MeshStandardMaterial({color:0x4b3b2b,roughness:1});
    const urbanPlantMats=[
      new THREE.MeshStandardMaterial({color:0x3e8059,roughness:1}),
      new THREE.MeshStandardMaterial({color:0x62966b,roughness:1}),
      new THREE.MeshStandardMaterial({color:0x2d684b,roughness:1})
    ];
    function makeUrbanPlanter(x,z,rotation=0){
      const g=new THREE.Group();g.position.set(x,0,z);g.rotation.y=rotation;streetGrid.add(g);
      const body=new THREE.Mesh(new THREE.BoxGeometry(3.8,.58,1.35),urbanPlanterMat);
      body.position.y=.35;body.castShadow=true;body.receiveShadow=true;g.add(body);
      const soil=new THREE.Mesh(new THREE.BoxGeometry(3.48,.08,1.05),urbanSoilMat);
      soil.position.y=.66;g.add(soil);
      const plants=[];
      for(let i=0;i<5;i++){
        const shrub=new THREE.Mesh(new THREE.SphereGeometry(.42,9,7),urbanPlantMats[i%urbanPlantMats.length]);
        shrub.position.set(-1.35+i*.68,.98+(i%2)*.08,(i%2?-.12:.12));
        shrub.scale.set(1,.82,.86);plants.push(shrub);
      }
      for(const plant of plants){plant.castShadow=true;g.add(plant);}
      return g;
    }
    makeUrbanPlanter(-31,8.0);
    makeUrbanPlanter(31,8.0);
    makeUrbanPlanter(-31,-17.5);
    makeUrbanPlanter(31,-17.5);
    // Shallow reflective patches are only enabled in wet-weather presets.
    const puddleMat=new THREE.MeshPhysicalMaterial({color:0x264854,metalness:.58,roughness:.13,clearcoat:1,transparent:true,opacity:.78,depthWrite:false});
    const puddles=[];
    for(let i=0;i<14;i++){
      const patch=new THREE.Mesh(new THREE.CircleGeometry(1,18),puddleMat);
      patch.rotation.x=-Math.PI/2;
      patch.scale.set(1.4+rand()*2.2,.35+rand()*.65,1);
      const onRoad=i<10;
      patch.position.set(onRoad?-10+rand()*20:-18+rand()*36,onRoad?.034:.071,onRoad?-48+rand()*88:-53+rand()*2);
      patch.visible=false;world.add(patch);puddles.push(patch);
    }

    await loadingStep(50, 'Формируем улицы, тротуары и набережную…');

    // Palm trees: curved segmented trunks, fronds and leaflets.
    const trunkMat = new THREE.MeshStandardMaterial({color:0x8b6846,roughness:.95});
    const leafMats = [0x287a58,0x39885f,0x1e654b,0x569366].map(c=>new THREE.MeshStandardMaterial({color:c,roughness:.9,side:THREE.DoubleSide}));
    function mergeStaticGeometries(geometries){
      const sources = geometries.filter(Boolean);
      let vertexCount = 0;
      let indexCount = 0;
      for (const geometry of sources) {
        const positions = geometry.attributes.position;
        if (!positions) continue;
        vertexCount += positions.count;
        indexCount += geometry.index ? geometry.index.count : positions.count;
      }
      const mergedPositions = new Float32Array(vertexCount * 3);
      const mergedIndices = new Uint32Array(indexCount);
      let vertexOffset = 0;
      let indexOffset = 0;
      for (const geometry of sources) {
        const positions = geometry.attributes.position;
        if (!positions) { geometry.dispose(); continue; }
        const raw = positions.array;
        if (positions.itemSize === 3 && raw.length === positions.count * 3) {
          mergedPositions.set(raw, vertexOffset * 3);
        } else {
          for (let i = 0; i < positions.count; i++) {
            const dst = (vertexOffset + i) * 3;
            mergedPositions[dst] = positions.getX(i);
            mergedPositions[dst + 1] = positions.getY(i);
            mergedPositions[dst + 2] = positions.getZ(i);
          }
        }
        if (geometry.index) {
          const srcIndex = geometry.index.array;
          for (let i = 0; i < geometry.index.count; i++) mergedIndices[indexOffset + i] = vertexOffset + srcIndex[i];
          indexOffset += geometry.index.count;
        } else {
          for (let i = 0; i < positions.count; i++) mergedIndices[indexOffset + i] = vertexOffset + i;
          indexOffset += positions.count;
        }
        vertexOffset += positions.count;
        geometry.dispose();
      }
      const merged = new THREE.BufferGeometry();
      merged.setAttribute('position', new THREE.BufferAttribute(mergedPositions, 3));
      merged.setIndex(new THREE.BufferAttribute(mergedIndices, 1));
      merged.computeVertexNormals();
      return merged;
    }
    const windPalms=[];
    function makePalm(x,z,scale=1){
      const group=new THREE.Group();group.position.set(x,0,z);group.scale.setScalar(scale);world.add(group);
      const height=7.6;
      const curve=new THREE.CatmullRomCurve3([new THREE.Vector3(0,0,0),new THREE.Vector3(.12,2.1,0),new THREE.Vector3(.35,4.5,.04),new THREE.Vector3(.58,height,0)]);
      const ribGeometries=[new THREE.TubeGeometry(curve,10,.19,7,false)];
      const leafPositions=[];const leafIndices=[];
      const top=new THREE.Vector3(.58,height,0);
      for(let f=0;f<8;f++){
        const a=f*Math.PI*2/8+rand()*.16;
        const len=4.1+rand()*1.3;
        const end=new THREE.Vector3(top.x+Math.cos(a)*len, top.y-1.6-rand()*.55, top.z+Math.sin(a)*len);
        const mid=new THREE.Vector3((top.x+end.x)/2,top.y+.45,(top.z+end.z)/2);
        const ribCurve=new THREE.CatmullRomCurve3([top.clone(),mid,end]);
        ribGeometries.push(new THREE.TubeGeometry(ribCurve,10,.045,4,false));
        // Paired leaflets are merged into one mesh to keep mobile draw calls low.
        for(let j=1;j<=9;j++){
          const t=j/10;const point=ribCurve.getPoint(t);const tangent=ribCurve.getTangent(t);
          const side=new THREE.Vector3(-Math.sin(a),0,Math.cos(a));
          for(const sign of [-1,1]){
            const q=point.clone().addScaledVector(side,sign*(.42*(1-t)+.13));
            q.y-=.28+Math.sin(t*Math.PI)*.35;
            const tip=q.clone().addScaledVector(tangent,.9+rand()*.35);tip.y-=.25;
            const n=leafPositions.length/3;
            leafPositions.push(point.x,point.y,point.z,q.x,q.y,q.z,tip.x,tip.y,tip.z);
            leafIndices.push(n,n+1,n+2);
          }
        }
      }
      group.add(new THREE.Mesh(mergeStaticGeometries(ribGeometries),trunkMat));
      const leaves=new THREE.BufferGeometry();
      leaves.setAttribute('position',new THREE.Float32BufferAttribute(leafPositions,3));
      leaves.setIndex(leafIndices);leaves.computeVertexNormals();
      group.add(new THREE.Mesh(leaves,leafMats[1]));
      windPalms.push({group,phase:rand()*Math.PI*2});
      return group;
    }
    const palmPositions=[];
    for(let z=27;z>=-49;z-=13){palmPositions.push([-15.9,z, .9+rand()*.17],[15.9,z,.9+rand()*.17]);}
    for(let x=-92;x<=92;x+=17){palmPositions.push([x,-54.4,.95+rand()*.2]);}
    for(const p of palmPositions) makePalm(...p);

    // Street lamps with glowing lanterns.
    const lampPoleMat=new THREE.MeshStandardMaterial({color:0x35444a,metalness:.72,roughness:.35});
    const lampGlow=new THREE.MeshStandardMaterial({color:0xffe2b0,emissive:0xffbd70,emissiveIntensity:1.6});
    function makeLamp(x,z){
      const g=new THREE.Group();g.position.set(x,0,z);world.add(g);
      const pole=new THREE.Mesh(new THREE.CylinderGeometry(.075,.12,6,8),lampPoleMat);pole.position.y=3;g.add(pole);
      const arm=new THREE.Mesh(new THREE.CylinderGeometry(.055,.055,1.3,7),lampPoleMat);arm.rotation.z=Math.PI/2;arm.position.set(x>0?-.55:.55,5.7,0);g.add(arm);
      const bulb=new THREE.Mesh(new THREE.BoxGeometry(.62,.16,.35),lampGlow);bulb.position.set(x>0?-1.12:1.12,5.6,0);g.add(bulb);
      if(!isMobile){const light=new THREE.PointLight(0xffc98d,.45,13,2);light.position.copy(bulb.position);g.add(light);}
    }
    for(let z=34;z>-53;z-=22){makeLamp(-13.1,z);makeLamp(13.1,z);}
    // Additional lamps define the collector and side-street rhythm at night.
    for(const side of [-1,1]){
      for(const z of [31,-4,-39]) makeLamp(side*112.35,z);
      for(const z of serviceStreetZ) makeLamp(side*87,z-4.45);
    }
    for(const x of [-70,-24,24,70]) makeLamp(x,54.1);

    // Parked cars, deliberately static in this first visual build.
    const carColors=[0x101b23,0xe7e6df,0x8c252c,0x263e65,0x8d8e8b,0xc3a56e,0x175e5a];
    const carBodyMats=carColors.map(c=>new THREE.MeshPhysicalMaterial({color:c,metalness:.72,roughness:.22,clearcoat:1,clearcoatRoughness:.12}));
    const glassCar=new THREE.MeshPhysicalMaterial({color:0x142a37,metalness:.5,roughness:.14,clearcoat:1});
    const rubber=new THREE.MeshStandardMaterial({color:0x111518,roughness:.94});
    const rim=new THREE.MeshStandardMaterial({color:0x9daeb4,metalness:.9,roughness:.22});
    const headMat=new THREE.MeshStandardMaterial({color:0xe9f7ff,emissive:0xc9eaff,emissiveIntensity:.9});
    const tailMat=new THREE.MeshStandardMaterial({color:0x7d1118,emissive:0xff1827,emissiveIntensity:.7});
    const grilleDark=new THREE.MeshStandardMaterial({color:0x10191e,metalness:.62,roughness:.48});
    const chromeDetail=new THREE.MeshStandardMaterial({color:0xaebbc0,metalness:.86,roughness:.24});
    const plateMat=new THREE.MeshStandardMaterial({color:0xd9e0db,roughness:.62});
    const plateInk=new THREE.MeshStandardMaterial({color:0x19262c,roughness:.8});
    const carCabinShape=new THREE.Shape();
    carCabinShape.moveTo(-.84,.77);carCabinShape.lineTo(.84,.77);carCabinShape.lineTo(.66,1.5);carCabinShape.lineTo(-.66,1.5);carCabinShape.closePath();
    const carCabinGeometry=new THREE.ExtrudeGeometry(carCabinShape,{depth:2.05,steps:1,bevelEnabled:true,bevelSegments:1,bevelThickness:.018,bevelSize:.018});
    carCabinGeometry.translate(0,0,-1.275);
    function makeCar(x,z,rot=0,scale=1,colorIndex=0){
      const g=new THREE.Group();g.position.set(x,.22,z);g.rotation.y=rot;g.scale.setScalar(scale);world.add(g);
      const bodyMat=carBodyMats[colorIndex%carBodyMats.length];
      const lower=new THREE.Mesh(new THREE.BoxGeometry(2.15,.52,4.35),bodyMat);lower.position.y=.53;lower.castShadow=true;g.add(lower);
      const hood=new THREE.Mesh(new THREE.BoxGeometry(2.08,.24,1.2),bodyMat);hood.position.set(0,.82,1.43);g.add(hood);
      const rearDeck=new THREE.Mesh(new THREE.BoxGeometry(2.06,.18,.72),bodyMat);rearDeck.position.set(0,.82,-1.72);g.add(rearDeck);
      const cabin=new THREE.Mesh(carCabinGeometry,glassCar);cabin.castShadow=true;cabin.receiveShadow=true;g.add(cabin);
      // Detailed trim is reserved for desktops. Mobile keeps the main silhouette and wheels.
      if(!isMobile){
        for(const side of [-1,1]){
          for(const zP of [-1.04,-.18,.58]){
            const pillar=new THREE.Mesh(new THREE.BoxGeometry(.055,.65,.075),trimMat);
            pillar.position.set(side*.75,1.13,zP);pillar.rotation.z=side*.24;g.add(pillar);
          }
          const sill=new THREE.Mesh(new THREE.BoxGeometry(.055,.09,1.65),chromeDetail);
          sill.position.set(side*.91,.72,-.22);g.add(sill);
          const handle=new THREE.Mesh(new THREE.BoxGeometry(.045,.055,.22),chromeDetail);
          handle.position.set(side*.88,.96,-.24);g.add(handle);
        }
        const roof=new THREE.Mesh(new THREE.BoxGeometry(1.62,.12,1.48),bodyMat);roof.position.set(0,1.56,-.27);g.add(roof);
        const grille=new THREE.Mesh(new THREE.BoxGeometry(.88,.22,.07),grilleDark);grille.position.set(0,.61,2.19);g.add(grille);
        for(let slat=0;slat<3;slat++){
          const bar=new THREE.Mesh(new THREE.BoxGeometry(.72,.022,.035),chromeDetail);bar.position.set(0,.54+slat*.07,2.235);g.add(bar);
        }
        const bumper=new THREE.Mesh(new THREE.BoxGeometry(2.12,.14,.18),trimMat);bumper.position.set(0,.32,2.18);g.add(bumper);
        const frontPlate=new THREE.Mesh(new THREE.BoxGeometry(.54,.14,.035),plateMat);frontPlate.position.set(0,.45,2.275);g.add(frontPlate);
        const frontPlateLine=new THREE.Mesh(new THREE.BoxGeometry(.36,.025,.012),plateInk);frontPlateLine.position.set(0,.45,2.296);g.add(frontPlateLine);
        const rearBumper=new THREE.Mesh(new THREE.BoxGeometry(2.1,.13,.17),trimMat);rearBumper.position.set(0,.31,-2.18);g.add(rearBumper);
        const rearPlate=new THREE.Mesh(new THREE.BoxGeometry(.54,.14,.035),plateMat);rearPlate.position.set(0,.47,-2.27);g.add(rearPlate);
        const rearPlateLine=new THREE.Mesh(new THREE.BoxGeometry(.36,.025,.012),plateInk);rearPlateLine.position.set(0,.47,-2.292);g.add(rearPlateLine);
        for(const mx of [-.98,.98]){
          const mirror=new THREE.Mesh(new THREE.BoxGeometry(.28,.2,.34),bodyMat);mirror.position.set(mx,1.02,.52);g.add(mirror);
        }
      }
      for(const wx of [-1.12,1.12])for(const wz of [-1.43,1.43]){
        const wheel=new THREE.Mesh(new THREE.CylinderGeometry(.42,.42,.25,isMobile?10:16),rubber);wheel.rotation.z=Math.PI/2;wheel.position.set(wx,.42,wz);g.add(wheel);
        if(!isMobile){
          const hub=new THREE.Mesh(new THREE.CylinderGeometry(.2,.2,.27,12),rim);hub.rotation.z=Math.PI/2;hub.position.copy(wheel.position);g.add(hub);
        }
      }
      if(!isMobile){
        for(const doorX of [-.865,.865]){
          const seam=new THREE.Mesh(new THREE.BoxGeometry(.025,.55,1.42),trimMat);seam.position.set(doorX,.78,-.2);g.add(seam);
        }
        for(const xh of [-.68,.68]){
          const light=new THREE.Mesh(new THREE.BoxGeometry(.47,.13,.06),headMat);light.position.set(xh,.72,2.18);g.add(light);
          const tail=new THREE.Mesh(new THREE.BoxGeometry(.48,.14,.06),tailMat);tail.position.set(xh,.72,-2.18);g.add(tail);
        }
      }
      return g;
    }
    const carPlaces=[[-9.9,34,.02,.91,0],[9.9,25,Math.PI,.96,2],[-9.9,3,0,.9,1],[9.9,-8,Math.PI,.92,3],[-9.9,-30,0,.94,4],[9.9,-39,Math.PI,.98,5],[-31,4,Math.PI/2,1.02,6],[31,-25,-Math.PI/2,.98,2]];
    for(const p of carPlaces)makeCar(...p);
    await loadingStep(68, 'Расставляем транспорт и детали побережья…');

    // Beach details: umbrellas, loungers and promenade lights.
    const umbrellaColors=[0xf1dfc2,0x2d98a2,0xe5a25e,0xf0f0e7];
    for(let i=0;i<12;i++){
      const x=-62+i*11.2,z=-60.8-(rand()*2.2);
      const pole=new THREE.Mesh(new THREE.CylinderGeometry(.045,.045,1.45,7),trimMat);pole.position.set(x,.72,z);world.add(pole);
      const canopy=new THREE.Mesh(new THREE.ConeGeometry(1.55,.55,10),new THREE.MeshStandardMaterial({color:pick(umbrellaColors),roughness:.7,side:THREE.DoubleSide}));canopy.position.set(x,1.65,z);world.add(canopy);
      for(let j=-1;j<=1;j++){
        const chair=box(world,x+j*.9,.2,z+2.5,.65,.2,1.35,new THREE.MeshStandardMaterial({color:0xe4ded0,roughness:.8}));chair.rotation.y=(j*.1);
      }
    }


    // 1.2 OCEAN DRIVE: деревянный пирс, прибрежный павильон и пришвартованные яхты.
    // Новая прибрежная доминанта дополняет район, не меняя существующую планировку.
    function makePierDeckTexture(){
      const canvas=document.createElement('canvas');canvas.width=512;canvas.height=512;
      const ctx=canvas.getContext('2d');ctx.fillStyle='#806247';ctx.fillRect(0,0,512,512);
      let state=43127;const r=()=>{state=(state*1664525+1013904223)>>>0;return state/4294967296;};
      const plank=64;
      for(let x=0;x<512;x+=plank){
        ctx.fillStyle=r()>.5?'#927454':'#76583f';ctx.fillRect(x+1,0,plank-2,512);
        ctx.fillStyle='rgba(25,18,12,.28)';ctx.fillRect(x,0,2,512);
        for(let y=0;y<512;y+=128){
          ctx.fillStyle='rgba(28,20,14,.36)';ctx.fillRect(x+3,y+(Math.floor(x/plank)%2)*36,plank-6,2);
        }
        for(let k=0;k<110;k++){
          ctx.fillStyle=`rgba(235,205,160,${.025+r()*.07})`;
          ctx.fillRect(x+4+r()*(plank-8),r()*512,1+r()*10,1);
        }
      }
      const tex=new THREE.CanvasTexture(canvas);tex.colorSpace=THREE.SRGBColorSpace;
      tex.wrapS=THREE.RepeatWrapping;tex.wrapT=THREE.RepeatWrapping;
      tex.repeat.set(1,1.6);tex.anisotropy=maxAnisotropy;
      return tex;
    }
    const pierWoodMat=new THREE.MeshStandardMaterial({map:makePierDeckTexture(),roughness:.86});
    const pierBeamMat=new THREE.MeshStandardMaterial({color:0x473b30,roughness:.92});
    const pierMetalMat=new THREE.MeshStandardMaterial({color:0x52676a,metalness:.72,roughness:.34});
    const pierDeck=box(world,77,.31,-85.5,9.2,.48,45,pierWoodMat,false,true);
    // A broad end deck opens into an outdoor viewing pavilion.
    box(world,77,.31,-108,16,.48,10,pierWoodMat,false,true);
    const pierSupportParts=[];
    for(const z of [-64,-72,-80,-88,-96,-104,-111]){
      for(const x of [72.9,81.1]){
        const pile=new THREE.CylinderGeometry(.19,.25,2.7,8);pile.translate(x,-.78,z);pierSupportParts.push(pile);
      }
    }
    for(const x of [72.6,81.4]){
      const beam=new THREE.BoxGeometry(.34,.42,45.4);beam.translate(x,.02,-85.5);pierSupportParts.push(beam);
    }
    world.add(new THREE.Mesh(mergeStaticGeometries(pierSupportParts),pierBeamMat));

    // Ограждения объединены в общую геометрию, чтобы не увеличивать число вызовов отрисовки.
    const pierRailParts=[];
    for(const x of [72.65,81.35]){
      for(let z=-65;z>=-106;z-=3.5){
        const post=new THREE.BoxGeometry(.11,.98,.11);post.translate(x,1.03,z);pierRailParts.push(post);
      }
      const topRail=new THREE.BoxGeometry(.12,.12,42);topRail.translate(x,1.52,-85.5);pierRailParts.push(topRail);
      const midRail=new THREE.BoxGeometry(.08,.08,42);midRail.translate(x,1.02,-85.5);pierRailParts.push(midRail);
    }
    const pierRail=new THREE.Mesh(mergeStaticGeometries(pierRailParts),pierMetalMat);world.add(pierRail);

    // Павильон: светлый навес, тонкие опоры и открытая затенённая терраса.
    const marinaPavilion=new THREE.Group();marinaPavilion.position.set(77,0,-107.5);world.add(marinaPavilion);
    const pavilionFrameParts=[];
    for(const x of [-5.3,5.3])for(const z of [-3.1,3.1]){
      const col=new THREE.BoxGeometry(.24,3.65,.24);col.translate(x,2.15,z);pavilionFrameParts.push(col);
    }
    const roof=new THREE.BoxGeometry(12.4,.42,8.2);roof.translate(0,4.08,0);pavilionFrameParts.push(roof);
    const fascia=new THREE.BoxGeometry(12.8,.2,.22);fascia.translate(0,3.82,4.0);pavilionFrameParts.push(fascia);
    for(let x=-5.0;x<=5.01;x+=1.25){
      const slat=new THREE.BoxGeometry(.10,.12,7.6);slat.translate(x,4.38,0);pavilionFrameParts.push(slat);
    }
    const pavilionFrame=new THREE.Mesh(mergeStaticGeometries(pavilionFrameParts),new THREE.MeshStandardMaterial({color:0xe1e0d5,roughness:.72}));
    pavilionFrame.castShadow=true;pavilionFrame.receiveShadow=true;marinaPavilion.add(pavilionFrame);
    const pavilionFloor=new THREE.Mesh(new THREE.BoxGeometry(11.6,.12,7.3),new THREE.MeshStandardMaterial({color:0x9d927d,roughness:.9}));
    pavilionFloor.position.set(0,.62,0);marinaPavilion.add(pavilionFloor);
    const pavilionCounter=new THREE.Mesh(new THREE.BoxGeometry(4.2,1.0,.72),new THREE.MeshStandardMaterial({color:0x43575a,roughness:.46,metalness:.32}));
    pavilionCounter.position.set(0,1.18,-1.7);marinaPavilion.add(pavilionCounter);
    const counterTop=new THREE.Mesh(new THREE.BoxGeometry(4.35,.12,.82),new THREE.MeshStandardMaterial({color:0xe2d6c1,roughness:.38}));
    counterTop.position.set(0,1.75,-1.7);marinaPavilion.add(counterTop);
    landmarkNameplate(marinaPavilion,'ПРИЧАЛ САН-ВЕРО',3.35,4.13,6.5,'#e7c18d');

    // Невысокие тёплые фонари идут вдоль пирса; реальные точечные источники включены только на компьютерах.
    const pierLampHousing=new THREE.InstancedMesh(new THREE.CylinderGeometry(.10,.13,.72,8),pierMetalMat,8);
    const pierLampGlass=new THREE.InstancedMesh(new THREE.SphereGeometry(.14,8,6),new THREE.MeshBasicMaterial({color:0xffd49a}),8);
    const lampDummy=new THREE.Object3D();let pierLampIndex=0;
    for(const x of [73.4,80.6])for(const z of [-70,-82,-94,-105]){
      lampDummy.position.set(x,.95,z);lampDummy.updateMatrix();pierLampHousing.setMatrixAt(pierLampIndex,lampDummy.matrix);
      lampDummy.position.set(x,1.34,z);lampDummy.updateMatrix();pierLampGlass.setMatrixAt(pierLampIndex,lampDummy.matrix);
      pierLampIndex++;
      if(!isMobile){const light=new THREE.PointLight(0xffc98d,.22,7,2);light.position.set(x,1.5,z);world.add(light);}
    }
    pierLampHousing.instanceMatrix.needsUpdate=true;pierLampGlass.instanceMatrix.needsUpdate=true;
    world.add(pierLampHousing,pierLampGlass);

    // Компактные яхты используют общие материалы и легко читаемые силуэты.
    const yachtHullMat=new THREE.MeshPhysicalMaterial({color:0xe7e9e2,metalness:.16,roughness:.27,clearcoat:1,clearcoatRoughness:.13});
    const yachtDeckMat=new THREE.MeshStandardMaterial({color:0xc2b39a,roughness:.78});
    const yachtGlassMat=new THREE.MeshPhysicalMaterial({color:0x183c4d,metalness:.28,roughness:.12,clearcoat:1,clearcoatRoughness:.08});
    const yachtStripeMat=new THREE.MeshStandardMaterial({color:0x1d5266,metalness:.48,roughness:.28});
    const yachtMetalMat=new THREE.MeshStandardMaterial({color:0x9caeb0,metalness:.86,roughness:.24});
    function makeYacht(x,z,rotation=0,scale=1){
      const g=new THREE.Group();g.position.set(x,-.43,z);g.rotation.y=rotation;g.scale.setScalar(scale);world.add(g);
      const hullShape=new THREE.Shape();
      hullShape.moveTo(-1.8,-3.8);hullShape.lineTo(-2.05,-2.2);hullShape.lineTo(-1.82,2.7);hullShape.lineTo(-1.25,4.05);hullShape.lineTo(1.25,4.05);hullShape.lineTo(1.82,2.7);hullShape.lineTo(2.05,-2.2);hullShape.lineTo(1.8,-3.8);hullShape.closePath();
      const hullGeometry=new THREE.ExtrudeGeometry(hullShape,{depth:.72,steps:1,bevelEnabled:true,bevelSegments:1,bevelThickness:.07,bevelSize:.07});
      hullGeometry.rotateX(-Math.PI/2);hullGeometry.translate(0,-.22,0);
      const hull=new THREE.Mesh(hullGeometry,yachtHullMat);hull.castShadow=!isMobile;g.add(hull);
      const deckGeometry=new THREE.ShapeGeometry(hullShape);deckGeometry.rotateX(-Math.PI/2);deckGeometry.translate(0,.44,0);
      g.add(new THREE.Mesh(deckGeometry,yachtDeckMat));
      const stripe=new THREE.Mesh(new THREE.BoxGeometry(3.72,.09,6.0),yachtStripeMat);stripe.position.set(0,.15,.05);g.add(stripe);
      const cabin=new THREE.Mesh(new THREE.BoxGeometry(2.72,.92,2.7),yachtHullMat);cabin.position.set(0,.92,-.1);cabin.castShadow=!isMobile;g.add(cabin);
      const windscreen=new THREE.Mesh(new THREE.BoxGeometry(2.46,.52,.08),yachtGlassMat);windscreen.position.set(0,1.06,1.27);g.add(windscreen);
      for(const side of [-1,1]){
        const sideGlass=new THREE.Mesh(new THREE.BoxGeometry(.055,.48,1.8),yachtGlassMat);sideGlass.position.set(side*1.38,1.02,-.25);g.add(sideGlass);
        const rail=new THREE.Mesh(new THREE.BoxGeometry(.055,.22,6.4),yachtMetalMat);rail.position.set(side*1.72,.54,.25);g.add(rail);
      }
      const roof=new THREE.Mesh(new THREE.BoxGeometry(2.9,.16,2.95),yachtHullMat);roof.position.set(0,1.46,-.08);g.add(roof);
      const flybridge=new THREE.Mesh(new THREE.BoxGeometry(1.9,.34,1.38),yachtHullMat);flybridge.position.set(0,1.72,-.12);g.add(flybridge);
      const mast=new THREE.Mesh(new THREE.CylinderGeometry(.035,.055,1.25,7),yachtMetalMat);mast.position.set(0,2.48,-.42);g.add(mast);
      const radar=new THREE.Mesh(new THREE.BoxGeometry(.7,.055,.12),yachtMetalMat);radar.position.set(0,3.1,-.42);g.add(radar);
      const sternDeck=new THREE.Mesh(new THREE.BoxGeometry(2.65,.12,1.0),yachtDeckMat);sternDeck.position.set(0,.49,-3.05);g.add(sternDeck);
      return g;
    }
    makeYacht(92,-116,-.16,.94);
    makeYacht(58,-128,.34,.78);
    await loadingStep(82, 'Завершаем прибрежную марину…');
    const buoyRedMat=new THREE.MeshStandardMaterial({color:0xd7654d,roughness:.58,emissive:0x45130c,emissiveIntensity:.12});
    const buoyWhiteMat=new THREE.MeshStandardMaterial({color:0xe7e2d4,roughness:.62});
    for(const [x,z,mat] of [[85,-120,buoyRedMat],[99,-124,buoyWhiteMat],[52,-134,buoyRedMat],[65,-138,buoyWhiteMat]]){
      const buoy=new THREE.Mesh(new THREE.SphereGeometry(.36,10,7),mat);buoy.scale.set(.82,1.25,.82);buoy.position.set(x,-.45,z);world.add(buoy);
    }

    // Distant skyline behind the main district adds scale.
    for(let i=0;i<25;i++){
      const x=-125+i*10.2;
      const h=12+rand()*26,w=7+rand()*7,d=7+rand()*6;
      const b=new THREE.Mesh(new THREE.BoxGeometry(w,h,d),pick(glassMats));
      b.position.set(x,h/2,-90-rand()*10);world.add(b);
    }

    // A few clouds made from soft overlapping forms.
    const cloudMat=new THREE.MeshStandardMaterial({color:0xf7fbf7,roughness:1,transparent:true,opacity:.82});
    const clouds=[];
    for(let i=0;i<(isMobile?7:12);i++){
      const g=new THREE.Group();
      const x=-120+rand()*240,z=-125-rand()*65,y=45+rand()*32;
      for(let j=0;j<(isMobile?3:4);j++){
        const puff=new THREE.Mesh(new THREE.SphereGeometry(1,isMobile?8:12,isMobile?6:8),cloudMat);
        puff.scale.set(5+rand()*7,2.0+rand()*2.5,3+rand()*4);
        puff.position.set((j-1.5)*5,rand()*1.2,rand()*2);g.add(puff);
      }
      g.position.set(x,y,z);scene.add(g);clouds.push({g,speed:.12+rand()*.18});
    }

    // Small neon accents are present even in daylight, becoming prominent after sunset.
    const neonMaterials=[];
    function addNeon(x,y,z,w,h,color){
      const material=new THREE.MeshStandardMaterial({color:color,emissive:color,emissiveIntensity:.35,roughness:.25});
      const sign=new THREE.Mesh(new THREE.BoxGeometry(w,h,.12),material);sign.position.set(x,y,z);world.add(sign);neonMaterials.push(material);return sign;
    }
    addNeon(-21,6.4,7.8,4.9,.35,0x25dce0);addNeon(21,6.4,7.8,4.9,.35,0xffa35e);addNeon(-21,6.4,-17.2,4.9,.35,0x9b7aff);addNeon(21,6.4,-17.2,4.9,.35,0xf26aa5);

    // A simple sun disc sits near the horizon and shifts with the chosen time preset.
    const sunDisc=new THREE.Mesh(new THREE.SphereGeometry(5.2,20,16),new THREE.MeshBasicMaterial({color:0xffd49a}));
    sunDisc.position.set(-105,52,-190);scene.add(sunDisc);
    const starPositions=[];
    for(let i=0;i<460;i++){
      const a=rand()*Math.PI*2, y=.12+rand()*.88, r=420;
      const ring=Math.sqrt(1-y*y);
      starPositions.push(Math.cos(a)*ring*r,y*r,Math.sin(a)*ring*r);
    }
    const starGeo=new THREE.BufferGeometry();starGeo.setAttribute('position',new THREE.Float32BufferAttribute(starPositions,3));
    const stars=new THREE.Points(starGeo,new THREE.PointsMaterial({color:0xd9eaff,size:1.5,sizeAttenuation:false,transparent:true,opacity:0,depthWrite:false}));
    scene.add(stars);

    // Lightweight rain particles; no per-drop meshes, keeping the effect suitable for mobile.
    const rainCount=isMobile?280:620;
    const rainPositions=new Float32Array(rainCount*3);
    for(let i=0;i<rainCount;i++){
      rainPositions[i*3]=-96+rand()*192;
      rainPositions[i*3+1]=1+rand()*34;
      rainPositions[i*3+2]=-112+rand()*150;
    }
    const rainGeo=new THREE.BufferGeometry();
    rainGeo.setAttribute('position',new THREE.BufferAttribute(rainPositions,3));
    const rainPoints=new THREE.Points(rainGeo,new THREE.PointsMaterial({color:0xb8e6f4,size:isMobile?1.1:1.5,sizeAttenuation:true,transparent:true,opacity:.48,depthWrite:false}));
    rainPoints.visible=false;world.add(rainPoints);
    await loadingStep(91, 'Настраиваем камеру, освещение и погоду…');

    // Lightweight contact shadows: soft baked-style ground shadows rendered in two instanced batches.
    // They add grounding under parked cars and palms without another real-time shadow pass.
    function makeContactShadowTexture(){
      const canvas=document.createElement('canvas');canvas.width=128;canvas.height=128;
      const ctx=canvas.getContext('2d');
      const gradient=ctx.createRadialGradient(64,64,3,64,64,62);
      gradient.addColorStop(0,'rgba(4,12,18,.42)');
      gradient.addColorStop(.28,'rgba(4,12,18,.29)');
      gradient.addColorStop(.62,'rgba(4,12,18,.11)');
      gradient.addColorStop(1,'rgba(4,12,18,0)');
      ctx.fillStyle=gradient;ctx.fillRect(0,0,128,128);
      const texture=new THREE.CanvasTexture(canvas);texture.colorSpace=THREE.SRGBColorSpace;
      return texture;
    }
    const contactShadowGeometry=new THREE.PlaneGeometry(1,1);
    contactShadowGeometry.rotateX(-Math.PI/2);
    const contactShadowTexture=makeContactShadowTexture();
    function addContactShadowBatch(items,opacity){
      const material=new THREE.MeshBasicMaterial({
        map:contactShadowTexture,color:0x17232b,transparent:true,opacity,
        depthWrite:false,side:THREE.DoubleSide,toneMapped:false,
        polygonOffset:true,polygonOffsetFactor:-2
      });
      const batch=new THREE.InstancedMesh(contactShadowGeometry,material,items.length);
      const dummy=new THREE.Object3D();
      for(let i=0;i<items.length;i++){
        const item=items[i];
        dummy.position.set(item.x,item.y,item.z);
        dummy.rotation.set(0,item.rotation||0,0);
        dummy.scale.set(item.width,item.depth,1);
        dummy.updateMatrix();batch.setMatrixAt(i,dummy.matrix);
      }
      batch.instanceMatrix.needsUpdate=true;
      batch.frustumCulled=false;
      batch.renderOrder=1;
      world.add(batch);
      return batch;
    }
    addContactShadowBatch(carPlaces.map(([x,z,rotation,scale])=>({
      x,z,rotation,y:.038,width:3.6*scale,depth:6.0*scale
    })),.78);
    addContactShadowBatch(palmPositions.map(([x,z,scale])=>({
      x,z,rotation:.22,y:.026,width:5.2*scale,depth:7.8*scale
    })),.46);

    // Free-look camera orbit, with touch drag + pinch and mouse wheel.
    const target=new THREE.Vector3(0,8,-31);
    let yaw=0, pitch=.12, radius=82;
    const defaultCamera={yaw:0,pitch:.12,radius:82};
    const zoomRange=document.getElementById('zoomRange');
    function updateCamera(){
      const cp=Math.cos(pitch);
      camera.position.set(target.x+Math.sin(yaw)*cp*radius,target.y+Math.sin(pitch)*radius,target.z+Math.cos(yaw)*cp*radius);
      camera.lookAt(target);
      if(zoomRange) zoomRange.value=String(Math.round(radius));
    }
    updateCamera();
    const pointers=new Map();let lastPinch=0;
    renderer.domElement.addEventListener('pointerdown',e=>{renderer.domElement.setPointerCapture(e.pointerId);pointers.set(e.pointerId,{x:e.clientX,y:e.clientY});if(pointers.size===2){const a=[...pointers.values()];lastPinch=Math.hypot(a[0].x-a[1].x,a[0].y-a[1].y);}});
    renderer.domElement.addEventListener('pointermove',e=>{
      if(!pointers.has(e.pointerId))return;
      const prev=pointers.get(e.pointerId);pointers.set(e.pointerId,{x:e.clientX,y:e.clientY});
      if(pointers.size===1){const dx=e.clientX-prev.x,dy=e.clientY-prev.y;yaw-=dx*.0045;pitch=clamp(pitch+dy*.0035,-.05,.68);updateCamera();}
      else if(pointers.size===2){const a=[...pointers.values()];const dist=Math.hypot(a[0].x-a[1].x,a[0].y-a[1].y);if(lastPinch>0){radius=clamp(radius-(dist-lastPinch)*.12,24,118);updateCamera();}lastPinch=dist;}
    });
    const endPointer=e=>{pointers.delete(e.pointerId);if(pointers.size<2)lastPinch=0;};
    renderer.domElement.addEventListener('pointerup',endPointer);renderer.domElement.addEventListener('pointercancel',endPointer);renderer.domElement.addEventListener('lostpointercapture',endPointer);
    renderer.domElement.addEventListener('wheel',e=>{radius=clamp(radius+e.deltaY*.045,24,118);updateCamera();},{passive:true});

    // Time presets: lighting, sky, fog, emissive windows and water tint.
    // Small procedural equirectangular environments give glass and car paint something to reflect.
    function makeEnvironment(top,mid,bottom,sunColor,night=false){
      const c=document.createElement("canvas");c.width=isMobile?768:1024;c.height=isMobile?384:512;const ctx=c.getContext("2d");
      const sx=c.width/512,sy=c.height/256;
      const grad=ctx.createLinearGradient(0,0,0,c.height);grad.addColorStop(0,top);grad.addColorStop(.58,mid);grad.addColorStop(1,bottom);
      ctx.fillStyle=grad;ctx.fillRect(0,0,c.width,c.height);
      ctx.save();ctx.filter="blur("+(16*sx)+"px)";ctx.fillStyle=sunColor;ctx.globalAlpha=night?.22:.78;ctx.beginPath();
      ctx.arc((night?380:104)*sx,(night?115:142)*sy,(night?26:38)*sx,0,Math.PI*2);ctx.fill();ctx.restore();
      ctx.globalAlpha=night?.23:.16;ctx.fillStyle=night?"#8aa9dc":"#ffffff";
      for(let i=0;i<34;i++){const x=(i*17+(i%3)*5)*sx,y=(82+(i%7)*8)*sy;ctx.fillRect(x,y,(4+(i%4)*3)*sx,(1+(i%3))*sy);}
      let skylineState=night?731:419;const skylineRand=()=>{skylineState=(skylineState*1664525+1013904223)>>>0;return skylineState/4294967296;};
      const step=c.width/42;
      for(let i=0;i<42;i++){
        const x=i*step-2*sx,w=(5+skylineRand()*7)*sx,h=(7+skylineRand()*(night?27:18))*sy,base=(149+skylineRand()*4)*sy;
        ctx.globalAlpha=night?.82:.22;ctx.fillStyle=night?"#101e32":"#476879";ctx.fillRect(x,base-h,w,h);
        if(night){ctx.globalAlpha=.42;ctx.fillStyle=skylineRand()>.5?"#f0bd83":"#8fc5d6";
          for(let wy=base-h+4*sy;wy<base-2*sy;wy+=5*sy)for(let wx=x+1*sx;wx<x+w-1*sx;wx+=3.2*sx)if(skylineRand()>.48)ctx.fillRect(wx,wy,1.2*sx,1.8*sy);}
      }
      if(night){ctx.globalAlpha=.3;ctx.fillStyle="#ffb66c";for(let i=0;i<80;i++)ctx.fillRect((i*37*sx)%c.width,(185+(i%5)*7)*sy,2*sx,2*sy);}
      ctx.globalAlpha=1;
      const tex=new THREE.CanvasTexture(c);tex.mapping=THREE.EquirectangularReflectionMapping;tex.colorSpace=THREE.SRGBColorSpace;return tex;
    }
    let weatherMode='clear';
    const presets={
      day:{top:'#3184b4',mid:'#a9d8e8',bottom:'#e8d8c3',fog:'#9bc7d7',hemi:1.55,sun:3.0,sunColor:'#ffedcf',sunPos:[-80,115,60],fillPos:[80,35,-80],fillColor:'#73cbe5',hemiSky:'#dff5ff',hemiGround:'#52645d',exposure:1.12,water:0x137f98,neon:.35,window:.18,disc:'#ffdfaa',discPos:[-105,52,-190]},
      sunset:{top:'#5a527e',mid:'#e89c79',bottom:'#f4c18e',fog:'#d9a98c',hemi:1.05,sun:2.55,sunColor:'#ffb06e',sunPos:[-118,43,-30],fillPos:[70,24,-65],fillColor:'#e7a0a1',hemiSky:'#f3b3a5',hemiGround:'#5d4b5c',exposure:1.2,water:0x246e83,neon:.85,window:.38,disc:'#ff9a57',discPos:[-58,23,-190]},
      dusk:{top:'#192f50',mid:'#657b9b',bottom:'#d18e79',fog:'#71879b',hemi:.72,sun:.9,sunColor:'#e7a58d',sunPos:[25,30,-80],fillPos:[-55,18,-50],fillColor:'#7994c8',hemiSky:'#9ebce3',hemiGround:'#28344c',exposure:1.16,water:0x16465e,neon:1.7,window:1.4,disc:'#e8a08b',discPos:[35,8,-190]},
      night:{top:'#050d22',mid:'#172b49',bottom:'#344c67',fog:'#22384b',hemi:.36,sun:.14,sunColor:'#8ba9ce',sunPos:[30,18,-80],fillPos:[-75,25,-30],fillColor:'#517caf',hemiSky:'#7993c9',hemiGround:'#142238',exposure:1.25,water:0x092e46,neon:2.5,window:2.4,disc:'#b8cce1',discPos:[100,38,-190]}
    };
    const environmentMaps={
      day:makeEnvironment('#3184b4','#a9d8e8','#e8d8c3','#fff1d3'),
      sunset:makeEnvironment('#5a527e','#e89c79','#f4c18e','#ffad72'),
      dusk:makeEnvironment('#192f50','#657b9b','#d18e79','#e7a58d'),
      night:makeEnvironment('#050d22','#172b49','#344c67','#9ab6ef',true)
    };
    let currentPreset='day';
    function applyWeatherVisuals(){
      const wet=weatherMode==='rain'||weatherMode==='afterrain';
      rainPoints.visible=weatherMode==='rain';
      puddles.forEach(p=>p.visible=wet);
      roadMat.roughness=wet?.24:.92;roadMat.metalness=wet?.38:0;
      roadMat.color.setHex(wet?0x182b33:0x202c33);
      concrete.roughness=wet?.52:.88;
      pavingMat.roughness=wet?.48:.96;
      sandMat.roughness=wet?.68:1;
      sandMat.color.setHex(wet?0xb9a889:0xd8c49d);
      waterMat.roughness=weatherMode==='overcast'?.27:(wet?.24:.18);
      waterMat.clearcoatRoughness=wet?.2:.11;
      foamMat.uniforms.uStrength.value=weatherMode==='rain'?.82:(weatherMode==='overcast'?.9:1);
      cloudMat.opacity=weatherMode==='clear'?.82:(weatherMode==='afterrain'?.88:.97);
      const p=presets[currentPreset];
      const sunScale=weatherMode==='overcast'?.72:(weatherMode==='rain'?.52:1);
      sun.intensity=p.sun*sunScale;
      hemi.intensity=p.hemi*(weatherMode==='overcast'?.86:(weatherMode==='rain'?.72:1));
      scene.fog.density=weatherMode==='rain'?.0028:(weatherMode==='overcast'?.0022:(weatherMode==='afterrain'?.0018:.00155));
      fill.intensity=(currentPreset==='night'||currentPreset==='dusk')?.28:(weatherMode==='overcast'?.48:.65);
    }
    function setPreset(name){
      const p=presets[name];if(!p)return;currentPreset=name;
      skyUniforms.topColor.value.set(p.top);skyUniforms.midColor.value.set(p.mid);skyUniforms.bottomColor.value.set(p.bottom);
      scene.fog.color.set(p.fog);hemi.intensity=p.hemi;hemi.color.set(p.hemiSky);hemi.groundColor.set(p.hemiGround);
      sun.color.set(p.sunColor);sun.position.set(...p.sunPos);fill.position.set(...p.fillPos);fill.color.set(p.fillColor);
      renderer.toneMappingExposure=p.exposure;
      scene.environment=environmentMaps[name];scene.environmentIntensity=name==='night'?1.08:(name==='dusk'?.98:.92);
      waterMat.color.setHex(p.water);sunDisc.material.color.set(p.disc);sunDisc.position.set(...p.discPos);
      neonMaterials.forEach(m=>m.emissiveIntensity=p.neon);
      buildingMats.forEach(m=>{m.emissive=new THREE.Color(p.window>.5?0x31475a:0x000000);m.emissiveIntensity=p.window*.18;});
      glassTowerMats.forEach(m=>{m.emissive.set(0xffffff);m.emissiveIntensity=p.window*.55;});
      document.querySelectorAll('[data-time]').forEach(b=>b.classList.toggle('active',b.dataset.time===name));
      const night=name==='night'||name==='dusk';
      sunDisc.visible=name!=='night';
      stars.material.opacity=name==='night'?.92:(name==='dusk'?.24:0);
      applyWeatherVisuals();
    }
    document.querySelectorAll('[data-time]').forEach(b=>b.addEventListener('click',()=>setPreset(b.dataset.time)));
    const weatherSelect=document.getElementById('weatherSelect');
    weatherSelect.addEventListener('change',()=>{weatherMode=weatherSelect.value;applyWeatherVisuals();});
    setPreset('day');

    // UI controls.
    const panel=document.getElementById('settingsPanel');
    document.getElementById('settingsBtn').addEventListener('click',()=>panel.classList.toggle('open'));
    document.getElementById('resetBtn').addEventListener('click',()=>{yaw=defaultCamera.yaw;pitch=defaultCamera.pitch;radius=defaultCamera.radius;updateCamera();showToast('Камера сброшена');});
    zoomRange.addEventListener('input',e=>{radius=Number(e.target.value);updateCamera();});
    const qualitySelect=document.getElementById('qualitySelect');
    const autoQualityMax=isMobile?(isLowPower?1.25:1.65):1.65;
    const autoQualityMin=isMobile?(isLowPower?1.0:1.12):1.0;
    let autoQualityCap=autoQualityMax;
    let autoFrameAverage=1000/60;
    let autoFrameSamples=0;

    // Physical-pixel budgets keep HiDPI rendering predictable. At 1920x1080 and DPR 1,
    // desktop output is native Full HD; larger/HiDPI displays are scaled to a safe budget.
    const renderPixelProfiles={
      desktop:{auto:{pixels:5200000,maxRatio:1.65},balanced:{pixels:4200000,maxRatio:1.45},high:{pixels:7400000,maxRatio:1.85}},
      mobile:{auto:{pixels:1600000,maxRatio:2.0},balanced:{pixels:1400000,maxRatio:1.8},high:{pixels:2000000,maxRatio:2.0}},
      mobileLow:{auto:{pixels:1050000,maxRatio:1.35},balanced:{pixels:950000,maxRatio:1.25},high:{pixels:1300000,maxRatio:1.45}}
    };
    const maxRenderbufferSize=gl.getParameter(gl.MAX_RENDERBUFFER_SIZE)||4096;

    function setRenderScale(cap,mode=qualitySelect.value){
      const width=Math.max(1,root.clientWidth||innerWidth),height=Math.max(1,root.clientHeight||innerHeight);
      const dpr=Math.max(.5,Number(devicePixelRatio)||1);
      const profile=isMobile?(isLowPower?renderPixelProfiles.mobileLow:renderPixelProfiles.mobile):renderPixelProfiles.desktop;
      const preset=profile[mode]||profile.auto;
      const viewportPixels=width*height;
      // setPixelRatio expects the final CSS-to-buffer scale, so DPR is an upper bound only.
      const pixelBudgetRatio=Math.sqrt(preset.pixels/Math.max(1,viewportPixels));
      const dimensionRatio=maxRenderbufferSize/Math.max(width,height);
      const pixelRatio=Math.min(dpr,cap,preset.maxRatio,pixelBudgetRatio,dimensionRatio);
      renderer.setPixelRatio(pixelRatio);
      renderer.setSize(width,height,false);
      return pixelRatio;
    }

    function applyQuality(){
      const mode=qualitySelect.value;
      const cap=mode==="high"?(isMobile?(isLowPower?1.45:2.0):1.85):(mode==="balanced"?(isMobile?(isLowPower?1.25:1.8):1.45):autoQualityMax);
      autoQualityCap=autoQualityMax;autoFrameAverage=1000/60;autoFrameSamples=0;
      const actualRatio=setRenderScale(cap,mode);
      const enableShadows=mode==="high";
      renderer.shadowMap.enabled=enableShadows;sun.castShadow=enableShadows;
      sun.shadow.mapSize.set(isMobile?1024:2048,isMobile?1024:2048);
      sun.shadow.radius=isMobile?3:4;sun.shadow.needsUpdate=true;
      qualitySelect.dataset.active=mode;
      const deviceName=browserDevice;
      document.getElementById("deviceLabel").textContent=mode==="auto"?deviceName+" · авто · "+actualRatio.toFixed(2)+"x":(enableShadows?deviceName+" · тени · "+actualRatio.toFixed(2)+"x":deviceName+" · "+actualRatio.toFixed(2)+"x");
    }
    function updateAutoQuality(frameDeltaMs){
      if(qualitySelect.value!=='auto')return;
      autoFrameAverage=autoFrameAverage*.9+Math.min(frameDeltaMs,80)*.1;
      if(++autoFrameSamples<120)return;
      let nextCap=autoQualityCap;
      if(autoFrameAverage>26)nextCap=Math.max(autoQualityMin,autoQualityCap-.06);
      else if(autoFrameAverage<18.5)nextCap=Math.min(autoQualityMax,autoQualityCap+.04);
      nextCap=Math.round(nextCap*100)/100;
      if(Math.abs(nextCap-autoQualityCap)>.001){
        autoQualityCap=nextCap;
        setRenderScale(autoQualityCap,"auto");
      }
      autoFrameSamples=0;autoFrameAverage=1000/60;
    }
    qualitySelect.addEventListener('change',applyQuality);
    applyQuality();
    function showToast(message){const t=document.getElementById('toast');t.textContent=message;t.classList.add('show');clearTimeout(showToast.timer);showToast.timer=setTimeout(()=>t.classList.remove('show'),1700);}

    const perfPanel = document.getElementById('perfPanel');
    const perfFields = {
      fps: document.getElementById('perfFps'), frame: document.getElementById('perfFrame'),
      calls: document.getElementById('perfCalls'), triangles: document.getElementById('perfTriangles'),
      memory: document.getElementById('perfMemory'), ratio: document.getElementById('perfRatio'),
      buffer: document.getElementById('perfBuffer'), api: document.getElementById('perfApi'),
      details: document.getElementById('perfDetails')
    };
    function getPerfSnapshot(now) {
      const cutoff = now - 5000;
      while (perfSamples.length && perfSamples[0].time < cutoff) perfSamples.shift();
      const valid = perfSamples.filter(sample => sample.delta > 0 && sample.delta < 1000);
      const elapsed = valid.length > 1 ? valid[valid.length - 1].time - valid[0].time : 0;
      const fps = elapsed >= 4500 ? (valid.length - 1) * 1000 / elapsed : 0;
      const avgFrame = valid.length ? valid.reduce((sum, sample) => sum + sample.delta, 0) / valid.length : 0;
      const bufferSize = renderer.getDrawingBufferSize(new THREE.Vector2());
      const bufferMegapixels = bufferSize.x * bufferSize.y / 1000000;
      const mobileMemory = navigator.deviceMemory ? `${navigator.deviceMemory} GB RAM reported` : 'RAM data unavailable';
      return {
        timestamp: new Date().toISOString(), fps, avgFrame,
        calls: renderer.info.render.calls, triangles: renderer.info.render.triangles,
        geometries: renderer.info.memory.geometries, textures: renderer.info.memory.textures,
        pixelRatio: renderer.getPixelRatio(), buffer: `${Math.round(bufferSize.x)} × ${Math.round(bufferSize.y)}`,
        bufferMegapixels, devicePixelRatio: Number(devicePixelRatio) || 1, maxTextureSize: renderer.capabilities.maxTextureSize,
        api: webglVersion, renderer: webglRenderer, gpu: gpuName, vendor: gpuVendor,
        device: browserDevice, userAgent: ua, webgpuAvailable,
        hardwareConcurrency: navigator.hardwareConcurrency || 'unavailable', memory: mobileMemory,
        viewport: `${innerWidth} × ${innerHeight} CSS px`, quality: qualitySelect.value,
        weather: weatherMode, timeOfDay: currentPreset
      };
    }
    function updatePerfPanel(now) {
      if (!perfPanel.classList.contains('open') || now - lastPerfUiUpdate < 450) return;
      lastPerfUiUpdate = now;
      latestPerfSnapshot = getPerfSnapshot(now);
      const p = latestPerfSnapshot;
      perfFields.fps.textContent = p.fps ? `${p.fps.toFixed(1)} fps` : 'Сбор…';
      perfFields.frame.textContent = p.avgFrame ? `${p.avgFrame.toFixed(1)} ms` : '—';
      perfFields.calls.textContent = String(p.calls);
      perfFields.triangles.textContent = p.triangles.toLocaleString('ru-RU');
      perfFields.memory.textContent = `${p.geometries} / ${p.textures}`;
      perfFields.ratio.textContent = p.pixelRatio.toFixed(2);
      perfFields.buffer.textContent = p.buffer;
      perfFields.api.textContent = p.api.includes('WebGL 2') ? 'WebGL 2' : p.api.replace('WebGL', 'WebGL');
      const qualityLabel = ({auto:'АВТО',balanced:'СРЕДНЕЕ',high:'ВЫСОКОЕ'})[p.quality] || p.quality.toUpperCase();
      perfFields.details.textContent = `${p.device} · ${qualityLabel} · DPR ${p.devicePixelRatio.toFixed(2)} · буфер ${p.bufferMegapixels.toFixed(2)} МП · max texture ${p.maxTextureSize}px · ${String(p.gpu).slice(0,30)} · WebGPU: ${p.webgpuAvailable ? 'доступен' : 'недоступен'} · CPU: ${p.hardwareConcurrency}`;
    }
    document.getElementById('diagnosticsToggle').addEventListener('click', () => {
      const open = !perfPanel.classList.contains('open');
      perfPanel.classList.toggle('open', open);
      perfPanel.setAttribute('aria-hidden', String(!open));
      document.getElementById('diagnosticsToggle').textContent = open ? 'СКРЫТЬ ДИАГНОСТИКУ' : 'ОТКРЫТЬ ДИАГНОСТИКУ';
      if (open) updatePerfPanel(performance.now());
    });
    document.getElementById('perfClose').addEventListener('click', () => {
      perfPanel.classList.remove('open');
      perfPanel.setAttribute('aria-hidden', 'true');
      document.getElementById('diagnosticsToggle').textContent = 'ОТКРЫТЬ ДИАГНОСТИКУ';
    });
    document.getElementById('perfCopy').addEventListener('click', async () => {
      const report = latestPerfSnapshot || getPerfSnapshot(performance.now());
      const payload = JSON.stringify(report, null, 2);
      try {
        if (navigator.clipboard && window.isSecureContext) {
          await navigator.clipboard.writeText(payload);
        } else {
          const field = document.createElement('textarea');
          field.value = payload; field.setAttribute('readonly', '');
          field.style.position = 'fixed'; field.style.opacity = '0';
          document.body.appendChild(field); field.select();
          const copied = document.execCommand('copy'); field.remove();
          if (!copied) throw new Error('Clipboard unavailable');
        }
        showToast('Отчёт скопирован');
      } catch (error) {
        showToast('Не удалось скопировать отчёт');
      }
    });

    // The loading layer stays up until the first complete frame is actually rendered.
    let firstFrameRendered=false;
    let needsRestoredFrame=false;
    let previousFrameTime=0;
    let waterNormalCounter=0;
    let lastRenderTimestamp=0;
    const frameInterval=1000/60;
    const posAttr=waterGeo.attributes.position;
    function animate(frameTimestamp=performance.now()){
      if(frameTimestamp-lastRenderTimestamp<frameInterval) return;
      const frameDeltaMs=lastRenderTimestamp?frameTimestamp-lastRenderTimestamp:frameInterval;
      lastRenderTimestamp=frameTimestamp;
      const t=clock.getElapsedTime();
      foamMat.uniforms.uTime.value=t;
      const dt=Math.min(Math.max(t-previousFrameTime,0),.05);previousFrameTime=t;
      for(let i=0;i<posAttr.count;i++){
        const x=waterBase[i*3], z=waterBase[i*3+2];
        posAttr.array[i*3+1]=waterBase[i*3+1]
          +Math.sin(x*.065+t*.75)*.12
          +Math.cos(z*.095+t*.6)*.078
          +Math.sin((x+z)*.12-t*1.08)*.032
          +Math.cos(x*.27-z*.18+t*1.55)*.014;
      }
      posAttr.needsUpdate=true;
      if(++waterNormalCounter%(isMobile?(isLowPower?12:8):3)===0)waterGeo.computeVertexNormals();
      clouds.forEach(({g,speed})=>{g.position.x+=speed*dt*(weatherMode==='rain'?1.35:1);if(g.position.x>145)g.position.x=-145;});
      const wind=weatherMode==='rain'?.042:(weatherMode==='overcast'?.026:.012);
      windPalms.forEach(({group,phase})=>{group.rotation.z=Math.sin(t*.72+phase)*wind;group.rotation.x=Math.cos(t*.61+phase)*wind*.48;});
      if(rainPoints.visible){
        const rain=rainGeo.attributes.position;
        for(let i=0;i<rain.count;i++){
          let y=rain.getY(i)-30*dt;
          let x=rain.getX(i)+2.4*dt;
          if(y<.2){y=24+rand()*14;x=-96+rand()*192;rain.setZ(i,-112+rand()*150);}
          if(x>98)x=-98;
          rain.setXYZ(i,x,y,rain.getZ(i));
        }
        rain.needsUpdate=true;
      }
      renderer.render(scene,camera);
      perfSamples.push({time:frameTimestamp,delta:frameDeltaMs});
      if(perfSamples.length>360)perfSamples.shift();
      updatePerfPanel(frameTimestamp);
      updateAutoQuality(frameDeltaMs);
      if(needsRestoredFrame){document.getElementById('worldStatus').textContent='СЦЕНА АКТИВНА';needsRestoredFrame=false;}
      if(!firstFrameRendered){
        firstFrameRendered=true;
        bootComplete=true;
        clearTimeout(startupWatchdog);
        loadProgress.style.width='100%';
        document.getElementById('worldStatus').textContent='СЦЕНА АКТИВНА';
        loading.classList.add('ready');
        requestAnimationFrame(()=>loading.classList.add('hidden'));
      }
    }
    renderer.setAnimationLoop(animate);

    renderer.domElement.addEventListener('webglcontextlost',event=>{
      event.preventDefault();
      renderer.setAnimationLoop(null);
      document.getElementById('worldStatus').textContent='ГРАФИКА ПРИОСТАНОВЛЕНА';
      showToast('Графический контекст приостановлен');
    },false);
    renderer.domElement.addEventListener('webglcontextrestored',()=>{
      applyQuality();
      setPreset(currentPreset);
      lastRenderTimestamp=0;
      previousFrameTime=clock.getElapsedTime();
      needsRestoredFrame=true;
      document.getElementById('worldStatus').textContent='ВОССТАНОВЛЕНИЕ СЦЕНЫ';
      renderer.setAnimationLoop(animate);
    },false);

    function resizeViewport(){
      const width=Math.max(1,root.clientWidth||innerWidth),height=Math.max(1,root.clientHeight||innerHeight);
      camera.aspect=width/height;camera.updateProjectionMatrix();applyQuality();
    }
    let viewportObserver=null;
    if(typeof ResizeObserver!=="undefined"){viewportObserver=new ResizeObserver(resizeViewport);viewportObserver.observe(root);}
    addEventListener('resize',resizeViewport,{passive:true});
    addEventListener('orientationchange',resizeViewport,{passive:true});
    document.addEventListener('visibilitychange',()=>{
      if(document.hidden){renderer.setAnimationLoop(null);}
      else{lastRenderTimestamp=0;previousFrameTime=clock.getElapsedTime();renderer.setAnimationLoop(animate);}
    });
    addEventListener('pagehide',()=>renderer.setAnimationLoop(null));
    addEventListener('pageshow',()=>{if(!document.hidden){lastRenderTimestamp=0;previousFrameTime=clock.getElapsedTime();renderer.setAnimationLoop(animate);}});
