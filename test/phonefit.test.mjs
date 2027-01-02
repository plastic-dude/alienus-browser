// v109 Mini App phone-fit + files helpers.
import test from 'node:test'; import assert from 'node:assert/strict';
import { fmtBytes, isPhoneClient, myScreenOf, needsRefit, newReady } from '../docs/screen/phonefit.js';
const win = (w, h, dpr = 3, coarse = true) => ({ innerWidth: w, innerHeight: h, devicePixelRatio: dpr, matchMedia: () => ({ matches: coarse }) });
test('phone detection: phones yes, tablets and laptops no', () => {
  assert.equal(isPhoneClient('ios', win(375, 700)), true);
  assert.equal(isPhoneClient('android', win(412, 800)), true);
  assert.equal(isPhoneClient('ios', win(700, 375)), true); // landscape phone
  assert.equal(isPhoneClient('ios', win(820, 1100)), false); // iPad
  assert.equal(isPhoneClient('tdesktop', win(1280, 800, 1, false)), false);
  assert.equal(isPhoneClient('weba', win(390, 760, 3, true)), true); // web Telegram on a phone
});
test('my screen: CSS px, tallest height (keyboard open), 2x cap', () => {
  assert.deepEqual(myScreenOf(win(375, 400), 702), { w: 375, h: 702, dpr: 2 });
  assert.deepEqual(myScreenOf(win(1280, 800, 1)), { w: 1280, h: 800, dpr: 1 });
});
test('re-fit once: auto desktop on a phone, or a phone size made for another screen', () => {
  const mine = { w: 375, h: 700, dpr: 2 };
  assert.equal(needsRefit({ size: 'desktop', auto: true }, true, mine), true);
  assert.equal(needsRefit({ size: 'desktop', auto: false }, true, mine), false); // he picked Desktop: keep it
  assert.equal(needsRefit({ size: 'desktop', auto: true }, false, mine), false); // laptop
  assert.equal(needsRefit({ size: 'phone', screen: { w: 375, h: 690, dpr: 2 } }, true, mine), false);
  assert.equal(needsRefit({ size: 'phone', screen: { w: 390, h: 700, dpr: 2 } }, true, { w: 430, h: 860, dpr: 2 }), true);
});
test('downloads pop up once, when they become ready, never on first look', () => {
  const seen = new Set();
  assert.deepEqual(newReady([{ id: 'a', dir: 'down', state: 'ready' }], seen, false), []);
  seen.add('a:ready'); seen.add('b:uploading');
  const r = newReady([{ id: 'a', dir: 'down', state: 'ready' }, { id: 'b', dir: 'down', state: 'ready' }, { id: 'c', dir: 'up', state: 'uploaded' }], seen, true);
  assert.deepEqual(r.map((f) => f.id), ['b']);
  assert.equal(fmtBytes(2_500_000), '2.4 MB'); assert.equal(fmtBytes(900), '900 B');
});
