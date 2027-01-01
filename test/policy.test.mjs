import test from 'node:test';
import assert from 'node:assert/strict';
import { CAP, challengeKey, classify, exhausted, family, newLedger, nextStrategy, record, spent, markWalled, strategiesFor } from '../policy.mjs';

test('caps are 5 minutes, 12 attempts, 2 fails per strategy', () => {
  assert.equal(CAP.seconds, 300); assert.equal(CAP.attempts, 12); assert.equal(CAP.strategyFails, 2);
});
test('the 2027-01-01 itch.io loop cannot happen: a challenge stops within 12 attempts and never repeats a twice-failed strategy', () => {
  const led = newLedger(); const k = challengeKey('itch.io', 'interstitial'); let now = 0; const used = [];
  for (let i = 0; i < 200; i++) { const s = nextStrategy(led, k, 'interstitial', [], now); if (!s) break; used.push(s); record(led, k, s, false, now); now += 10_000; }
  assert.ok(used.length <= CAP.attempts, `tried ${used.length}`);
  const counts = used.reduce((m, s) => ({ ...m, [s]: (m[s] ?? 0) + 1 }), {});
  for (const n of Object.values(counts)) assert.ok(n <= 2);
  assert.ok(exhausted(led, k, 'interstitial', [], now));
});
test('the time cap ends a challenge even with strategies left', () => {
  const led = newLedger(); const k = challengeKey('x.com', 'turnstile');
  record(led, k, 'wait', false, 0);
  assert.ok(!exhausted(led, k, 'turnstile', [], 60_000));
  assert.ok(exhausted(led, k, 'turnstile', [], 301_000));
  assert.equal(nextStrategy(led, k, 'turnstile', [], 301_000), null);
});
test('the ledger survives a resume (seeded from earlier attempts) and turnstile/interstitial share one budget', () => {
  assert.equal(challengeKey('itch.io', 'turnstile'), challengeKey('itch.io', 'interstitial'));
  const seed = Array.from({ length: 12 }, (_, i) => ({ key: challengeKey('itch.io', 'turnstile'), strategy: 'checkbox', ok: false, at: 1000 + i }));
  const led = newLedger(seed);
  assert.ok(exhausted(led, challengeKey('itch.io', 'interstitial'), 'interstitial', [], 2000));
});
test('skipped (brain-dead) strategies are never chosen; walled means exhausted', () => {
  const led = newLedger(); const k = challengeKey('a.io', 'turnstile');
  const skip = ['checkbox', 'reload', 'fresh-profile', 'vision'];
  assert.equal(nextStrategy(led, k, 'turnstile', skip, 0), 'wait');
  record(led, k, 'wait', false, 0); record(led, k, 'wait', false, 1);
  assert.equal(nextStrategy(led, k, 'turnstile', skip, 2), null);
  const l2 = newLedger(); markWalled(l2, k, 0); assert.ok(exhausted(l2, k, 'turnstile', [], 0));
  assert.deepEqual(spent(led, k, 30_000), { attempts: 2, seconds: 30 });
});
test('order: wait first; vision last for Cloudflare; audio for reCAPTCHA', () => {
  assert.equal(strategiesFor('turnstile')[0], 'wait'); assert.equal(strategiesFor('interstitial').at(-1), 'vision');
  assert.ok(strategiesFor('recaptcha-challenge').includes('audio')); assert.equal(family('recaptcha-challenge'), 'recaptcha');
});
test('classify: managed Cloudflare page, Turnstile widget, solved widget, normal page', () => {
  assert.deepEqual(classify({ title: 'Just a moment...', frames: ['https://challenges.cloudflare.com/cdn-cgi/challenge-platform/x'] }), { kind: 'turnstile', managed: true });
  assert.deepEqual(classify({ title: 'itch.io', text: 'Performing security verification' }), { kind: 'interstitial', managed: true });
  assert.deepEqual(classify({ title: 'Log in', markers: { turnstileEmpty: true } }), { kind: 'turnstile', managed: false });
  assert.equal(classify({ title: 'Log in', markers: { turnstileEmpty: false } }), null);
  assert.equal(classify({ title: 'Game jams - itch.io', text: 'Browse jams' }), null);
});
test('a human turn is remembered across a resume and is not a budget attempt', () => {
  const k = challengeKey('itch.io', 'turnstile');
  const led = newLedger([{ key: k, strategy: 'human', ok: false, at: 1 }]);
  assert.equal(led[k].humanTried, true); assert.equal(led[k].attempts, 0);
});
