import test from 'node:test'; import assert from 'node:assert/strict';
import { bootRows, stallLine, fmtDur } from '../docs/screen/stages.js';
const T = (s) => new Date(Date.parse('2027-01-01T10:00:00Z') + s * 1000).toISOString();
test('rows come only from real stamps; current stage counts up; exit shows its IP', () => {
  const st = { dispatched: T(0), run_url: 'https://github.com/x', machine: T(4), exit: T(40), exit_ip: '20.1.2.3' };
  const r = bootRows(st, Date.parse(T(52)));
  assert.deepEqual(r.map((x) => x.state), ['done', 'done', 'current', 'pending', 'pending', 'pending', 'pending']);
  assert.equal(r[0].ms, 4000); assert.equal(r[1].ms, 36000); assert.equal(r[2].ms, 12000); assert.equal(r[2].note, '20.1.2.3'); assert.equal(r[0].note, 'run');
});
test('stall line only past the measured p90, never without history', () => {
  const st = { dispatched: T(0) };
  assert.equal(stallLine(st, Date.parse(T(130)), {}), null);
  assert.equal(stallLine(st, Date.parse(T(20)), { queued: { p50: 5000, p90: 30000 } }), null);
  assert.equal(stallLine(st, Date.parse(T(130)), { queued: { p50: 5000, p90: 30000 } }), 'Still waiting for GitHub to assign a machine, 2m 10s; usual is under 30s.');
  assert.equal(fmtDur(45000), '45s');
});
