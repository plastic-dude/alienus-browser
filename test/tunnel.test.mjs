// v103: the tunnel failure reason is explained and never carries the tunnel address.
import test from 'node:test'; import assert from 'node:assert/strict';
import { tunnelReason, waitTunnel } from '../takeover.mjs';
test('keeps the error line, strips hosts and URLs', () => {
  const r = tunnelReason('2027-01-01T09:15Z INF Requesting new quick Tunnel on trycloudflare.com...\n2027-01-01T09:15Z ERR failed to request quick Tunnel: 429 Too Many Requests https://api.trycloudflare.com/tunnel\nabc-def.trycloudflare.com');
  assert.match(r, /429 Too Many Requests/); assert.doesNotMatch(r, /trycloudflare\.com\/|abc-def/);
});
test('no output and exit code', () => { assert.equal(tunnelReason(''), 'no output'); assert.match(tunnelReason('\nexit 1'), /exit 1/); });

// v116: the check must not depend on the runner's resolver (a cached "no such host" cost 45 s).
test('ready via public DNS even when the system path keeps failing', async () => {
  let sys = 0;
  const r = await waitTunnel('x.trycloudflare.com', { resolve: async () => '1.2.3.4', probe: async () => 404, system: async () => { sys++; throw new Error('ENOTFOUND'); }, sleep: async () => {} });
  assert.equal(r.ok, true); assert.equal(r.how, 'public'); assert.equal(sys, 0);
});
test('falls back to the system path when public DNS is blocked', async () => {
  const r = await waitTunnel('x.trycloudflare.com', { resolve: async () => { throw new Error('blocked'); }, probe: async () => 0, system: async () => 404, sleep: async () => {} });
  assert.equal(r.ok, true); assert.equal(r.how, 'system');
});
test('two answers in a row are needed (a fresh tunnel flaps) and it gives up at the cap', async () => {
  const seq = [404, 502, 404, 404]; let k = 0;
  const r = await waitTunnel('x', { resolve: async () => '1.2.3.4', probe: async () => seq[k++] ?? 0, system: async () => 0, sleep: async () => {} });
  assert.equal(r.ok, true); assert.equal(r.tries, 4);
  const t = await waitTunnel('x', { capMs: 30, resolve: async () => null, probe: async () => 0, system: async () => 0, sleep: (ms) => new Promise((z) => setTimeout(z, 5)) });
  assert.equal(t.ok, false); assert.match(t.how, /^timeout/);
});
test('a failing public path never resets a working system path (staging 2027-01-02: every check timed out)', async () => {
  const r = await waitTunnel('x', { resolve: async () => '1.2.3.4', probe: async () => 0, system: async () => 404, sleep: async () => {} });
  assert.equal(r.ok, true); assert.equal(r.how, 'system'); assert.equal(r.tries, 2);
});
