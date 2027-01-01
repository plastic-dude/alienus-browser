import test from 'node:test';
import assert from 'node:assert/strict';
import { Gestures, baseSize, clampPan, T } from '../docs/screen/touch.js';

function rig(mode) {
  let now = 0; const timers = [];
  const out = []; let cur = { x: 100, y: 100 };
  const g = new Gestures({ mode, emit: (a) => { out.push(a); if (a.type === 'cursor') cur = { x: cur.x + a.dx, y: cur.y + a.dy }; }, at: () => cur, canPan: () => rig.pan, now: () => now,
    timer: (f, ms) => { const h = { f, at: now + ms }; timers.push(h); return h; }, clear: (h) => { h.dead = true; } });
  const tick = (ms) => { now += ms; for (const h of timers) if (!h.dead && !h.done && h.at <= now) { h.done = true; h.f(); } };
  return { g, out, tick, types: () => out.map((a) => a.type === 'button' ? `${a.down ? 'down' : 'up'}${a.mask}` : a.type) };
}
const P = (id, x, y) => ({ id, x, y });

test('touch: tap = left click at the finger', () => {
  const r = rig('touch'); r.g.start([P(1, 50, 60)]); r.tick(80); r.g.end([P(1, 50, 60)]);
  assert.deepEqual(r.types(), ['move', 'down1', 'up1']); assert.equal(r.out[1].x, 50);
});
test('touch (v107): long-press = right click; one-finger drag scrolls (never selects); long-press then drag = left-drag', () => {
  const r = rig('touch'); r.g.start([P(1, 50, 60)]); r.tick(T.longMs + 10); r.g.end([P(1, 50, 60)]);
  assert.deepEqual(r.types(), ['move', 'down4', 'up4']);
  const s = rig('touch'); s.g.start([P(1, 100, 400)]); s.g.move([P(1, 100, 380)]); s.g.move([P(1, 100, 300)]); s.g.move([P(1, 100, 250)]); s.g.end([P(1, 100, 250)]);
  assert.ok(!s.types().some((x) => x.startsWith('down')), s.types().join(','));
  const wheels = s.out.filter((a) => a.type === 'wheel'); assert.ok(wheels.length >= 4 && wheels.every((a) => a.dy === 1), 'finger up = page down (natural)');
  const h = rig('touch'); h.g.start([P(1, 100, 100)]); h.g.move([P(1, 160, 102)]); h.g.end([P(1, 160, 102)]);
  assert.ok(h.out.some((a) => a.type === 'wheel' && a.dx === -1), 'finger right = page left');
  const d = rig('touch'); d.g.start([P(1, 10, 10)]); d.tick(T.longMs + 10); d.g.move([P(1, 40, 10)]); d.g.move([P(1, 80, 10)]); d.g.end([P(1, 80, 10)]);
  assert.deepEqual(d.types(), ['move', 'down1', 'move', 'move', 'up1']);
});
test('touch: two-finger drag scrolls the page when not zoomed, pans the view when zoomed; pinch zooms', () => {
  const r = rig('touch'); rig.pan = false;
  r.g.start([P(1, 100, 300), P(2, 160, 300)]); r.g.move([P(1, 100, 200), P(2, 160, 200)]); r.g.end([P(1, 100, 200), P(2, 160, 200)]);
  assert.ok(r.out.filter((a) => a.type === 'wheel').length >= 3); assert.ok(r.out.every((a) => a.type !== 'wheel' || a.dy === 1), 'finger up = page down (natural)');
  const z = rig('touch'); rig.pan = true;
  z.g.start([P(1, 100, 300), P(2, 160, 300)]); z.g.move([P(1, 100, 250), P(2, 160, 250)]); z.g.end([P(1, 100, 250), P(2, 160, 250)]);
  assert.ok(z.types().includes('pan') && !z.types().includes('wheel'));
  const p = rig('touch'); rig.pan = false;
  p.g.start([P(1, 100, 300), P(2, 140, 300)]); p.g.move([P(1, 60, 300), P(2, 200, 300)]); p.g.end([P(1, 60, 300), P(2, 200, 300)]);
  assert.ok(p.out.some((a) => a.type === 'zoom' && a.factor > 1)); assert.ok(!p.types().includes('down1'));
});
test('cursor: finger moves the cursor relatively; tap clicks at the cursor, not the finger', () => {
  const r = rig('cursor'); r.g.start([P(1, 300, 300)]); r.g.move([P(1, 320, 310)]); r.g.end([P(1, 320, 310)]);
  assert.ok(r.types().includes('cursor') && !r.types().includes('down1'));
  const c = rig('cursor'); c.g.start([P(1, 300, 300)]); c.tick(60); c.g.end([P(1, 300, 300)]);
  assert.deepEqual(c.types(), ['move', 'down1', 'up1']); assert.equal(c.out[1].x, 100, 'clicked at the cursor');
});
test('cursor: two-finger tap = right click; two-finger drag = scroll', () => {
  const r = rig('cursor'); r.g.start([P(1, 100, 300), P(2, 160, 300)]); r.tick(80); r.g.end([P(1, 100, 300), P(2, 160, 300)]);
  assert.deepEqual(r.types(), ['move', 'down4', 'up4']);
  const s = rig('cursor'); rig.pan = true; // trackpad scroll even when zoomed
  s.g.start([P(1, 100, 300), P(2, 160, 300)]); s.g.move([P(1, 100, 380), P(2, 160, 380)]); s.g.end([P(1, 100, 380), P(2, 160, 380)]);
  assert.ok(s.out.filter((a) => a.type === 'wheel').length >= 2 && s.out.every((a) => a.type !== 'wheel' || a.dy === -1));
});
test('cursor: double-tap-and-drag holds the button (drag/select), release lets go', () => {
  const r = rig('cursor');
  r.g.start([P(1, 300, 300)]); r.tick(50); r.g.end([P(1, 300, 300)]); r.tick(120);
  r.g.start([P(1, 300, 300)]); r.g.move([P(1, 330, 300)]); r.g.move([P(1, 360, 300)]); r.g.end([P(1, 360, 300)]);
  const t = r.types();
  assert.deepEqual(t.slice(0, 3), ['move', 'down1', 'up1']);
  assert.ok(t.indexOf('down1', 3) > 0 && t.lastIndexOf('up1') === t.length - 1, t.join(','));
});
test('view maths: fit shows the whole width, fill fills the height, pan is clamped', () => {
  assert.deepEqual(baseSize(1440, 900, 390, 600, 'fit'), { w: 390, h: 243.75 });
  assert.deepEqual(baseSize(1440, 900, 390, 600, 'fill'), { w: 960, h: 600 });
  assert.deepEqual(clampPan(50, 50, 300, 200, 390, 600), { x: 45, y: 200 });
  assert.deepEqual(clampPan(50, -900, 960, 600, 390, 600), { x: 0, y: 0 });
  assert.deepEqual(clampPan(-900, 0, 960, 600, 390, 600), { x: -570, y: 0 });
});
