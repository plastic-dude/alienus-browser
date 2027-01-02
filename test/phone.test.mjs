// v109: phone-fit desktop sizes, phone user agents, file helpers.
import test from 'node:test'; import assert from 'node:assert/strict';
import { androidChrome, androidFirefox, chromeMajor, chromePhoneArgs, cleanScreen, ffwkPhoneOpts, mimeOf, pageMetrics, physSize, safeName, uploadTarget, validTz } from '../phone.mjs';
test('phone screen is clamped and the X screen is 2x', () => {
  assert.deepEqual(cleanScreen({ w: 375.4, h: 701, dpr: 3 }), { w: 375, h: 701, dpr: 2 });
  assert.equal(cleanScreen({ w: 10, h: 700 }), null);
  assert.deepEqual(cleanScreen({ w: 5000, h: 5000, dpr: 1 }), { w: 1024, h: 1400, dpr: 1 });
  assert.deepEqual(physSize('phone', { w: 375, h: 700, dpr: 2 }), { w: 750, h: 1400, dpr: 2, css: { w: 375, h: 700 } });
  assert.deepEqual(physSize('desktop', { w: 375, h: 700 }), { w: 1440, h: 900, dpr: 1, css: { w: 1440, h: 900 } });
  assert.deepEqual(physSize('phone', null), { w: 1440, h: 900, dpr: 1, css: { w: 1440, h: 900 } });
});
test('chrome phone args: kiosk at the phone size, 2x, optional UA', () => {
  const a = chromePhoneArgs({ w: 390, h: 720, dpr: 2 }, 'UA');
  assert.ok(a.includes('--kiosk') && a.includes('--window-size=390,720') && a.includes('--force-device-scale-factor=2') && a.includes('--user-agent=UA'));
  assert.ok(!chromePhoneArgs({ w: 390, h: 720, dpr: 2 }, null).some((x) => x.startsWith('--user-agent')));
  assert.deepEqual(pageMetrics({ w: 390, h: 720, dpr: 2 }, true), { width: 390, height: 720, deviceScaleFactor: 2, mobile: true, screenWidth: 390, screenHeight: 720 });
});
test('phone user agents match the engine version and say mobile everywhere', () => {
  assert.equal(chromeMajor('Google Chrome 159.0.8154.112 '), '159');
  assert.equal(chromeMajor('nothing'), null);
  const c = androidChrome('159', '159.0.8154.112');
  assert.match(c.ua, /Android .*Chrome\/159\.0\.0\.0 Mobile Safari/);
  assert.equal(c.metadata.mobile, true); assert.equal(c.metadata.platform, 'Android');
  assert.equal(androidFirefox('Mozilla/5.0 (X11; Linux x86_64; rv:162.0) Gecko/20100101 Firefox/162.0'), 'Mozilla/5.0 (Android 14; Mobile; rv:162.0) Gecko/162.0 Firefox/162.0');
});
test('firefox/webkit page area leaves room for their own bar; GDK_SCALE follows dpr', () => {
  const w = ffwkPhoneOpts('webkit', { w: 375, h: 700, dpr: 2 }, { mobile: true, ua: 'iPhone' });
  assert.deepEqual(w.viewport, { width: 375, height: 662 }); assert.equal(w.isMobile, true); assert.equal(w.env.GDK_SCALE, '2'); assert.equal(w.userAgent, 'iPhone');
  const f = ffwkPhoneOpts('firefox', { w: 375, h: 700, dpr: 2 }, { mobile: false });
  assert.deepEqual(f.viewport, { width: 375, height: 615 }); assert.equal(f.isMobile, undefined); assert.equal(f.hasTouch, false);
});
test('file helpers', () => {
  assert.equal(mimeOf('Report.PDF'), 'application/pdf'); assert.equal(mimeOf('x.unknown'), 'application/octet-stream');
  assert.ok(!safeName('../../etc/passwd').includes('/') && !safeName('../x').startsWith('.')); assert.equal(safeName(''), 'file'); assert.equal(safeName('a\u0000b.txt'), 'a_b.txt');
  assert.equal(uploadTarget({ chooserAt: Date.now() - 1000 }), 'chooser');
  assert.equal(uploadTarget({ chooserAt: Date.now() - 11 * 60_000, fileInputs: 1 }), 'input');
  assert.equal(uploadTarget({ fileInputs: 2 }), 'stage');
});
test('desktop timezone: only real IANA zones pass', () => {
  assert.equal(validTz('Africa/Lagos'), 'Africa/Lagos');
  assert.equal(validTz('America/Argentina/Buenos_Aires'), 'America/Argentina/Buenos_Aires');
  assert.equal(validTz('UTC'), 'UTC');
  for (const bad of ['Mars/Olympus', '', null, undefined, 'Africa/Lagos; rm -rf /', '../etc', 42]) assert.equal(validTz(bad), null);
});
