// v109 phone-fit desktop + files between the desktop and David's phone. Pure helpers (test/phone.test.mjs); the glue is
// in agent.mjs (display, browser start, resize) and takeover.mjs (the screen server follows the display).
//
// Measured on the runner (probe-v109, 2027-01-02): Chrome won't make a window narrower than 500 DIP, so a phone desktop
// runs Chrome in kiosk mode (no browser bars: the Mini App has its own address bar and tabs) on an X screen of exactly
// the phone's area at 2x, and each page gets device metrics of that area (a real 375-wide layout, mouse clicks land
// 1:1, new tabs too). WebKit and Firefox scale with GDK_SCALE=2 and keep their own toolbar (38 / 85 CSS px on top),
// so their page area is the phone's area minus that bar. Desktop stays 1440x900 at 1x.
export const DESKTOP = { w: 1440, h: 900 };
export const BAR = { webkit: 38, firefox: 85 }; // CSS px of the engine's own toolbar above the page (measured)

/** Clean a phone screen from the server: 320-1024 x 320-1400 CSS px, dpr 1 or 2. null = not a phone screen. */
export function cleanScreen(s) {
  const w = Math.round(Number(s?.w)), h = Math.round(Number(s?.h));
  if (!Number.isFinite(w) || !Number.isFinite(h) || w < 240 || h < 240) return null;
  return { w: Math.min(1024, Math.max(320, w)), h: Math.min(1400, Math.max(320, h)), dpr: Number(s?.dpr) >= 1.5 ? 2 : 1 };
}
/** The X screen (device pixels) for a size. */
export function physSize(size, screen) {
  const s = size === 'phone' ? cleanScreen(screen) : null;
  return s ? { w: s.w * s.dpr, h: s.h * s.dpr, dpr: s.dpr, css: { w: s.w, h: s.h } } : { ...DESKTOP, dpr: 1, css: { ...DESKTOP } };
}
/** Chrome/Chromium launch args for a phone desktop. */
export function chromePhoneArgs(screen, ua) {
  const s = cleanScreen(screen);
  return [`--window-size=${s.w},${s.h}`, '--window-position=0,0', `--force-device-scale-factor=${s.dpr}`, '--kiosk', '--lang=en-US', '--disable-dev-shm-usage', ...(ua ? [`--user-agent=${ua}`] : [])];
}
/** The major version from "Google Chrome 159.0.8154.112" / "Chromium 141.0.7390.37". */
export const chromeMajor = (versionLine) => (String(versionLine ?? '').match(/(\d{2,4})\.\d+\.\d+\.\d+/) ?? [])[1] ?? null;
/** A phone Chrome: Android UA (reduced form, like real Chrome sends) + matching client hints metadata. */
export function androidChrome(major, full) {
  const m = String(major || '140');
  return {
    ua: `Mozilla/5.0 (Linux; Android 10; K) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/${m}.0.0.0 Mobile Safari/537.36`,
    platform: 'Linux armv81',
    metadata: { brands: [{ brand: 'Chromium', version: m }, { brand: 'Google Chrome', version: m }, { brand: 'Not_A Brand', version: '24' }], fullVersionList: [{ brand: 'Chromium', version: full || `${m}.0.0.0` }, { brand: 'Google Chrome', version: full || `${m}.0.0.0` }, { brand: 'Not_A Brand', version: '24.0.0.0' }], fullVersion: full || `${m}.0.0.0`, platform: 'Android', platformVersion: '14.0.0', architecture: '', model: 'Pixel 8', mobile: true, bitness: '', wow64: false },
  };
}
/** Firefox for Android UA from the desktop Firefox UA's version ("rv:162.0"). */
export function androidFirefox(desktopUa) {
  const v = (String(desktopUa ?? '').match(/rv:(\d+\.\d+)/) ?? [])[1] ?? '140.0';
  return `Mozilla/5.0 (Android 14; Mobile; rv:${v}) Gecko/${v} Firefox/${v}`;
}
/** Playwright launch options for Firefox/WebKit on a phone desktop (page area = phone area minus the engine's bar). */
export function ffwkPhoneOpts(engine, screen, o = {}) {
  const s = cleanScreen(screen);
  return { viewport: { width: s.w, height: Math.max(240, s.h - (BAR[engine] ?? 0)) }, deviceScaleFactor: s.dpr, hasTouch: !!o.mobile, ...(engine === 'webkit' && o.mobile ? { isMobile: true } : {}), ...(o.ua ? { userAgent: o.ua } : {}), env: { ...(o.env ?? {}), GDK_SCALE: String(s.dpr) } };
}
/** Emulation for one Chrome page of a phone desktop (CDP Emulation.setDeviceMetricsOverride). */
export function pageMetrics(screen, mobile) {
  const s = cleanScreen(screen);
  return { width: s.w, height: s.h, deviceScaleFactor: s.dpr, mobile: !!mobile, screenWidth: s.w, screenHeight: s.h };
}

// ---------- files ----------
const MIME = { pdf: 'application/pdf', png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', gif: 'image/gif', webp: 'image/webp', svg: 'image/svg+xml', heic: 'image/heic', mp4: 'video/mp4', mov: 'video/quicktime', webm: 'video/webm', mp3: 'audio/mpeg', m4a: 'audio/mp4', wav: 'audio/wav', ogg: 'audio/ogg', zip: 'application/zip', txt: 'text/plain', csv: 'text/csv', json: 'application/json', html: 'text/html', doc: 'application/msword', docx: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document', xls: 'application/vnd.ms-excel', xlsx: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', ppt: 'application/vnd.ms-powerpoint', pptx: 'application/vnd.openxmlformats-officedocument.presentationml.presentation', apk: 'application/vnd.android.package-archive', glb: 'model/gltf-binary' };
export const mimeOf = (name) => MIME[String(name ?? '').toLowerCase().split('.').pop()] ?? 'application/octet-stream';
/** A file name that is safe on disk (no paths, no control characters). */
export function safeName(n) {
  const s = String(n ?? '').normalize('NFKC').replace(/[\u0000-\u001f\u007f/\\:*?"<>|]+/g, '_').replace(/^\.+/, '').trim().slice(-120);
  return s || 'file';
}
export const FILE_MAX = 50 * 1024 * 1024;
export const CHOOSER_FRESH_MS = 10 * 60_000; // a page's file request (or a phone file waiting for one) counts for 10 min
/** Where phone files go: the page's open file request, else the page's only file field, else staged for the next request. */
export function uploadTarget({ chooserAt, now = Date.now(), fileInputs = 0 }) {
  if (chooserAt && now - chooserAt < CHOOSER_FRESH_MS) return 'chooser';
  if (fileInputs === 1) return 'input';
  return 'stage';
}

/** v109: a real IANA zone name, or null. */
export const validTz = (z) => { try { return typeof z === 'string' && /^[A-Za-z_]+(\/[A-Za-z0-9_+-]+){0,2}$/.test(z) && !!new Intl.DateTimeFormat('en', { timeZone: z }) ? z : null; } catch { return null; } };
