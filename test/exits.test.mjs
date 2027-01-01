import test from 'node:test';
import assert from 'node:assert/strict';
process.env.BW_NO_EXITS = '1';
const { KNOWN, proxyFor, untried, ensureExit } = await import('../exits.mjs');

test('proxy per exit: direct none, WARP and Tor local socks5', () => {
  assert.equal(proxyFor('actions-direct'), undefined);
  assert.deepEqual(proxyFor('actions-warp'), { server: 'socks5://127.0.0.1:40000' });
  assert.deepEqual(proxyFor('actions-tor'), { server: 'socks5://127.0.0.1:9050' });
});
test('untried: only allowed, known, not yet tried, in the order Alienus ranked them', () => {
  assert.deepEqual(untried(['actions-warp', 'actions-direct', 'actions-tor'], ['actions-direct']), ['actions-warp', 'actions-tor']);
  assert.deepEqual(untried(['actions-direct', 'actions-warp'], ['actions-direct', 'actions-warp']), []);
  assert.deepEqual(untried(['vercel-fra1', 'actions-warp'], []), ['actions-warp'], 'fetch exits are never a browser exit');
  assert.deepEqual(untried(undefined, []), []);
  assert.deepEqual(KNOWN, ['actions-direct', 'actions-warp', 'actions-tor']);
});
test('tor is never offered unless Alienus lists it (reads without login only)', () => {
  assert.deepEqual(untried(['actions-direct', 'actions-warp'], []), ['actions-direct', 'actions-warp']);
});
test('ensureExit: direct is always up; proxied exits are off in local tests', async () => {
  assert.equal(await ensureExit('actions-direct'), true);
  assert.equal(await ensureExit('actions-warp'), false);
});
