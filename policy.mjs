// Challenge policy (pure, tested in test/policy.test.mjs). One ledger per challenge (site + captcha family) for the whole
// task, resumed runs included, so a challenge never gets a fresh budget just because the loop came round again.
// Caps (David, 2027-01-01): at most 5 minutes or 12 attempts per challenge, and no strategy is tried again after it failed
// twice on the same challenge. Then Alienus stops and tells David once, with a Take over button. Never a blind loop.
export const CAP = { seconds: 300, attempts: 12, strategyFails: 2 };

export const family = (kind) => /^recaptcha/.test(kind ?? '') ? 'recaptcha' : kind === 'hcaptcha' ? 'hcaptcha' : kind === 'arkose' ? 'arkose' : 'cf';
export const challengeKey = (site, kind) => `${String(site || '?').toLowerCase()}|${family(kind)}`;

// Cheapest and most likely first. Cloudflare scores the network and the browser, so "wait" (auto-pass) and one real
// checkbox click matter most; vision rarely helps there, so it comes last.
const ORDER = {
  cf: ['wait', 'checkbox', 'reload', 'fresh-profile', 'vision'],
  recaptcha: ['wait', 'checkbox', 'audio', 'vision', 'reload', 'fresh-profile'],
  hcaptcha: ['wait', 'checkbox', 'vision', 'reload', 'fresh-profile'],
  arkose: ['wait', 'vision', 'reload'],
};
export const strategiesFor = (kind) => ORDER[family(kind)];

export function newLedger(seed = []) {
  const led = {};
  for (const r of seed) record(led, r.key, r.strategy, !!r.ok, r.at ?? Date.now());
  return led;
}
function entry(led, key, now) { return (led[key] ??= { start: now, attempts: 0, fails: {}, solved: false, walled: false }); }
export function record(led, key, strategy, ok, now = Date.now()) {
  const e = entry(led, key, now);
  if (strategy === 'human') { e.humanTried = true; if (ok) e.solved = true; return e; } // David's turn on the live screen: remembered, not a budget attempt
  e.attempts++;
  if (ok) e.solved = true; else e.fails[strategy] = (e.fails[strategy] ?? 0) + 1;
  return e;
}
export function spent(led, key, now = Date.now()) {
  const e = led[key];
  if (!e) return { attempts: 0, seconds: 0 };
  return { attempts: e.attempts, seconds: Math.round((now - e.start) / 1000) };
}
/** True when this challenge is out of budget (time, attempts, or every strategy used up / skipped). */
export function exhausted(led, key, kind, skip = [], now = Date.now()) {
  const e = led[key];
  if (e?.walled) return true;
  if (!e) return false;
  if (e.attempts >= CAP.attempts || now - e.start >= CAP.seconds * 1000) return true;
  return !nextStrategy(led, key, kind, skip, now);
}
/** The next strategy worth trying, or null. skip = strategies the brain learned are dead on this site. */
export function nextStrategy(led, key, kind, skip = [], now = Date.now()) {
  const e = led[key];
  if (e && (e.walled || e.attempts >= CAP.attempts || now - e.start >= CAP.seconds * 1000)) return null;
  const order = strategiesFor(kind).filter((s) => !skip.includes(s));
  // least-tried first among those still allowed, in the preferred order
  const allowed = order.filter((s) => (e?.fails[s] ?? 0) < CAP.strategyFails);
  if (!allowed.length) return null;
  const min = Math.min(...allowed.map((s) => e?.fails[s] ?? 0));
  return allowed.find((s) => (e?.fails[s] ?? 0) === min) ?? null;
}
export function markWalled(led, key, now = Date.now()) { entry(led, key, now).walled = true; }

/** What the page shows right now, from cheap signals (title, text, frame urls, markers). */
export function classify({ title = '', text = '', frames = [], markers = {} } = {}) {
  const t = `${title} ${String(text).slice(0, 600)}`;
  const cfFrame = frames.some((u) => /challenges\.cloudflare\.com/.test(u));
  const managed = /just a moment|checking your browser|attention required|verify(ing)? you are human|performing security verification/i.test(t) || !!markers.cfChallenge;
  if (managed) return { kind: cfFrame || markers.turnstile ? 'turnstile' : 'interstitial', managed: true };
  if (markers.turnstileEmpty) return { kind: 'turnstile', managed: false };
  if (markers.recaptchaEmpty) return { kind: frames.some((u) => /recaptcha.*bframe/.test(u)) ? 'recaptcha-challenge' : 'recaptcha', managed: false };
  if (markers.hcaptchaEmpty) return { kind: 'hcaptcha', managed: false };
  if (frames.some((u) => /arkoselabs|funcaptcha/.test(u))) return { kind: 'arkose', managed: false };
  return null;
}
