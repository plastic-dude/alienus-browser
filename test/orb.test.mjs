import test from 'node:test';
import assert from 'node:assert/strict';
import { snapOrb, orbDodge, menuPlacement } from '../docs/screen/orb.js';
test('orb snaps to the nearest side edge and stays on screen', () => {
  assert.deepEqual(snapOrb({ x: 20, y: 900 }, 390, 664), { x: 8, y: 616, side: 'left' });
  assert.equal(snapOrb({ x: 300, y: -40 }, 390, 664, { top: 22 }).y, 30);
});
test('a tap on or next to the orb moves it away; a far tap does not', () => {
  const o = { x: 342, y: 400 };
  assert.equal(orbDodge(o, { x: 100, y: 100 }, 390, 664), null);
  const d = orbDodge(o, { x: 350, y: 430 }, 390, 664);
  assert.ok(d && Math.abs(d.y - 400) >= 90);
});
test('the icon row opens toward the centre; a column when it will not fit', () => {
  const r = menuPlacement({ x: 342, y: 400 }, 390, 664, 8); assert.equal(r.vert, false); assert.ok(r.x >= 8 && r.x + 326 <= 350);
  assert.equal(menuPlacement({ x: 8, y: 100 }, 320, 664, 8).vert, true);
});
