# NEON STATE — San Vero | Performance Lab 1.1

Browser-based 3D visual prototype of San Vero, a tropical coastal metropolis.

## Run

Open the published GitHub Pages URL in a modern browser. Three.js 0.170.0 is loaded from jsDelivr with an unpkg fallback, so an internet connection is required.

For local testing:

```bash
python -m http.server 8000
```

Then open http://localhost:8000.

## Current prototype

- First coastal district combining Downtown and Ocean Drive.
- Four architectural landmarks: Aurelia Tower, Meridian Tower, Atrium One, and Vela Resort.
- Procedural buildings, parked static vehicles, palm trees, ocean, and generated road/sidewalk textures.
- Time-of-day and weather presets.
- Mobile-aware rendering quality and automatic render-scale adjustment.
- WebGL context-loss handling.
- Optional local performance diagnostics: FPS, frame time, draw calls, triangles, geometry/texture counts, render scale, drawing-buffer size, WebGL/GPU information when exposed by the browser, and device capability hints.
- Diagnostics are local; reports are copied manually and are not transmitted.

## Controls

- Drag with one finger or mouse to orbit the camera.
- Use two fingers or the mouse wheel to zoom.
- Open graphics settings to change rendering quality, time of day, and weather.
- Open diagnostics from the settings panel.

## Scope and limitations

This is a visual prototype, not a complete open-world game. It currently has no playable character, walking system, drivable vehicles, vehicle physics, traffic, mission system, NPC simulation, interiors, or complete city map. Vehicles are static procedural models.

WebGPU is only feature-detected; rendering currently uses WebGL. Browser APIs may not expose exact device model, GPU identity, or RAM, so diagnostic values can be unavailable or approximate.

## Performance

The project is designed to scale rendering quality across devices. The iPhone 18 Pro is an early reference device, not the only target. Actual performance, thermal behavior, and compatibility must still be tested on physical iOS, Android, and desktop devices.

## Project

NEON STATE is an original fictional setting. San Vero combines a tropical coastal city atmosphere with a contrasting neon nightlife aesthetic.
