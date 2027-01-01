// v103: the tunnel failure reason is explained and never carries the tunnel address.
import test from 'node:test'; import assert from 'node:assert/strict';
import { tunnelReason } from '../takeover.mjs';
test('keeps the error line, strips hosts and URLs', () => {
  const r = tunnelReason('2027-01-01T09:15Z INF Requesting new quick Tunnel on trycloudflare.com...\n2027-01-01T09:15Z ERR failed to request quick Tunnel: 429 Too Many Requests https://api.trycloudflare.com/tunnel\nabc-def.trycloudflare.com');
  assert.match(r, /429 Too Many Requests/); assert.doesNotMatch(r, /trycloudflare\.com\/|abc-def/);
});
test('no output and exit code', () => { assert.equal(tunnelReason(''), 'no output'); assert.match(tunnelReason('\nexit 1'), /exit 1/); });
