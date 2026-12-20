/**
 * Coarse device classification for initial rendering defaults.
 * Reported memory/core counts are advisory hints, not performance measurements.
 */
function finiteNumber(value) {
  const number = Number(value);
  return Number.isFinite(number) ? number : 0;
}

export function detectDeviceProfile({
  userAgent = "",
  viewportWidth = 0,
  deviceMemory = 0,
  hardwareConcurrency = 0
} = {}) {
  const ua = String(userAgent || "");
  const width = Math.max(0, finiteNumber(viewportWidth));
  const reportedMemory = Math.max(0, finiteNumber(deviceMemory));
  const reportedCores = Math.max(0, finiteNumber(hardwareConcurrency));

  const isMobile = (width > 0 && width <= 800) || /iPhone|iPad|Android/i.test(ua);
  const isLowPower = isMobile && (
    (reportedMemory > 0 && reportedMemory <= 4) ||
    (reportedCores > 0 && reportedCores <= 4)
  );

  const browserDevice = /iPhone/i.test(ua)
    ? "iPhone · Safari"
    : (/iPad/i.test(ua)
      ? "iPad · Safari"
      : (/Android/i.test(ua)
        ? "Android · браузер"
        : (isMobile ? "Мобильный браузер" : "Компьютер · браузер")));

  return Object.freeze({ isMobile, isLowPower, reportedMemory, reportedCores, browserDevice });
}
