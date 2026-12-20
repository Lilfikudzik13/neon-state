/**
 * Physical-pixel budgets for the current Three.js prototype.
 * These are starting limits; measured frame time remains authoritative.
 */
function finitePositive(value, fallback) {
  const number = Number(value);
  return Number.isFinite(number) && number > 0 ? number : fallback;
}

function freezeProfile(profile) {
  for (const preset of Object.values(profile)) Object.freeze(preset);
  return Object.freeze(profile);
}

export const RENDER_PIXEL_PROFILES = Object.freeze({
  desktop: freezeProfile({
    auto: { pixels: 5200000, maxRatio: 1.65 },
    balanced: { pixels: 4200000, maxRatio: 1.45 },
    high: { pixels: 7400000, maxRatio: 1.85 }
  }),
  mobile: freezeProfile({
    auto: { pixels: 1600000, maxRatio: 2.0 },
    balanced: { pixels: 1400000, maxRatio: 1.8 },
    high: { pixels: 2000000, maxRatio: 2.0 }
  }),
  mobileLow: freezeProfile({
    auto: { pixels: 1050000, maxRatio: 1.35 },
    balanced: { pixels: 950000, maxRatio: 1.25 },
    high: { pixels: 1300000, maxRatio: 1.45 }
  })
});

export function calculateRenderPixelRatio({
  width = 1, height = 1, devicePixelRatio = 1, cap = 1,
  mode = "auto", isMobile = false, isLowPower = false, maxRenderbufferSize = 4096
} = {}) {
  const viewportWidth = finitePositive(width, 1);
  const viewportHeight = finitePositive(height, 1);
  const dpr = Math.max(0.5, finitePositive(devicePixelRatio, 1));
  const qualityCap = finitePositive(cap, 1);
  const maxDimension = finitePositive(maxRenderbufferSize, 4096);
  const profile = isMobile
    ? (isLowPower ? RENDER_PIXEL_PROFILES.mobileLow : RENDER_PIXEL_PROFILES.mobile)
    : RENDER_PIXEL_PROFILES.desktop;
  const preset = profile[mode] || profile.auto;
  const viewportPixels = viewportWidth * viewportHeight;
  const pixelBudgetRatio = Math.sqrt(preset.pixels / Math.max(1, viewportPixels));
  const dimensionRatio = maxDimension / Math.max(viewportWidth, viewportHeight);
  return Math.min(dpr, qualityCap, preset.maxRatio, pixelBudgetRatio, dimensionRatio);
}
