// Alienus browser agent: one isolated browser per GitHub Actions run (own VM, own profile, own cookies).
// The brain stays on Alienus's server: every step this worker sends what it sees (page elements, text, a screenshot) to
// ?route=bw&op=think, signed with the task's one-time HMAC token, and does exactly the one action it gets back.
// Nothing private is in this public repo or its logs: the job input is AES-256-GCM ciphertext holding only the task id,
// its token and the callback URL; logins, cookies and files are fetched over TLS from Alienus at start and never printed.
import crypto from 'node:crypto';
import fs from 'node:fs';
import { spawnSync } from 'node:child_process';
import { chromium } from 'patchright';
import { CAP, challengeKey, classify, exhausted, markWalled, newLedger, nextStrategy, record, spent } from './policy.mjs';
import { startTakeover } from './takeover.mjs';
import { ensureExit, healthReport, ipOf, proxyFor, tzOf, untried } from './exits.mjs';
import { androidChrome, androidFirefox, chromeMajor, chromePhoneArgs, cleanScreen, ffwkPhoneOpts, FILE_MAX, mimeOf, pageMetrics, physSize, safeName, uploadTarget, validTz } from './phone.mjs';

// v99: when this machine's job started (setup before node — npm, Chrome, apt — counted generously), for GitHub's 6 h limit
const JOB_T0 = Date.now() - 6 * 60_000;
const NODE_T0 = Date.now(); // v107: boot timings
let EARLY_TK = null; // v107: a desktop's screen server + quick tunnel start while the browser starts
/** v107: the workflow's BOOT marks (seconds since its run step began) from /tmp/boot.txt, plus the worker's own. */
function bootMarks() {
  const out = {};
  try { for (const l of fs.readFileSync('/tmp/boot.txt', 'utf8').split('\n')) { const [k, v] = l.trim().split(/\s+/); if (/^[a-z_]{1,16}$/.test(k ?? '') && /^\d+$/.test(v ?? '')) out[k === 't0' ? 't0' : `${k}_s`] = k === 't0' ? v : Number(v); } } catch { /* not on a runner */ }
  return { ...out, ...(cfg.t_exit_ms != null ? { exit_ms: cfg.t_exit_ms } : {}), ...(cfg.t_browser_ms != null ? { browser_ms: cfg.t_browser_ms } : {}), ...(cfg.t_page_ms != null ? { page_ms: cfg.t_page_ms } : {}), node_to_ready_ms: Date.now() - NODE_T0 };
}
const log = (...a) => { if (process.env.BW_DEBUG) console.log(...a); }; // public logs: silent unless debugging locally
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const rnd = (a, b) => a + Math.random() * (b - a);

// ---------- job + signed calls ----------
function decryptJob() {
  if (process.env.BW_JOB_JSON) return JSON.parse(process.env.BW_JOB_JSON); // local tests
  const key = Buffer.from(process.env.BROWSER_KEY, 'hex');
  const buf = Buffer.from(process.env.PAYLOAD, 'base64');
  const d = crypto.createDecipheriv('aes-256-gcm', key, buf.subarray(0, 12));
  d.setAuthTag(buf.subarray(buf.length - 16));
  return JSON.parse(Buffer.concat([d.update(buf.subarray(12, buf.length - 16)), d.final()]).toString());
}
const JOB = decryptJob();
console.log(`::add-mask::${JOB.token}`);
const TASK = JOB.task_id;
export async function call(op, body = {}, timeoutMs = 120_000) {
  const raw = JSON.stringify(body);
  const ts = String(Math.floor(Date.now() / 1000));
  const sig = crypto.createHmac('sha256', JOB.token).update(`${ts}.${TASK}.${op}.${raw}`).digest('hex');
  for (let i = 0; i < 4; i++) {
    try {
      const r = await fetch(`${JOB.cb}?route=bw&op=${op}`, { method: 'POST', body: raw, signal: AbortSignal.timeout(timeoutMs),
        headers: { 'content-type': 'application/json', 'x-bw-task': TASK, 'x-bw-ts': ts, 'x-bw-sig': sig } });
      if (r.status === 410) return { stop: true };
      if (r.ok) return await r.json();
      if (r.status === 401) throw new Error('unauthorized');
    } catch (e) { if (String(e).includes('unauthorized')) throw e; }
    await sleep(2000 * (i + 1));
  }
  return { error: `call ${op} failed` };
}
/** v102: report a launch stage once, never blocking or retrying (an older server without the op just ignores it). */
function stage(name, extra = {}) {
  const raw = JSON.stringify({ stage: name, ...extra }), ts = String(Math.floor(Date.now() / 1000));
  const sig = crypto.createHmac('sha256', JOB.token).update(`${ts}.${TASK}.stage.${raw}`).digest('hex');
  return fetch(`${JOB.cb}?route=bw&op=stage`, { method: 'POST', body: raw, signal: AbortSignal.timeout(8000), headers: { 'content-type': 'application/json', 'x-bw-task': TASK, 'x-bw-ts': ts, 'x-bw-sig': sig } }).catch(() => null);
}

// ---------- browser with a realistic, persistent profile ----------
let ctx, page, tabs = [], cfg;
async function geo() {
  try { const j = await (await fetch('http://ip-api.com/json/?fields=timezone,countryCode', { signal: AbortSignal.timeout(5000) })).json(); return j.timezone || 'America/New_York'; }
  catch { return 'America/New_York'; }
}
// v107: Chrome and Chromium run as the image's unprivileged user (pwuser) with Chrome's real sandbox ON. Running as root
// forced Playwright's --no-sandbox, which made Chrome show "You are using an unsupported command-line flag: --no-sandbox.
// Stability and security will suffer." on every desktop (David, 2027-01-01) and left every page unsandboxed. The workflow
// gives the container CAP_SYS_ADMIN so Chrome's namespace sandbox can start; a managed policy
// (CommandLineFlagSecurityWarningsEnabled=false, written by the workflow) stops the same bar for Patchright's
// --disable-blink-features=AutomationControlled, which must stay (without it navigator.webdriver is true).
// If the sandboxed start fails for any reason, the old root start is used and the Exit/engine note says so.
export const SANDBOX_USER = process.env.BW_SANDBOX_USER || 'pwuser';
const sh = (cmd) => spawnSync('sh', ['-c', cmd], { stdio: 'ignore', timeout: 15_000 }).status === 0;
export function sandboxWrapper(exe, user = SANDBOX_USER) {
  if (process.env.BW_NO_SANDBOX === '1' || process.getuid?.() !== 0 || !exe || !fs.existsSync(exe) || !sh(`id -u ${user}`)) return null;
  const w = `/tmp/bw-as-${user}-${crypto.createHash('sha1').update(exe).digest('hex').slice(0, 8)}.sh`;
  fs.writeFileSync(w, `#!/bin/sh\nexport HOME=/home/${user}\n` +
    `if [ -n "$XAUTHORITY" ] && [ -r "$XAUTHORITY" ]; then cp "$XAUTHORITY" /tmp/.xauth-${user} && chown ${user} /tmp/.xauth-${user} && chmod 600 /tmp/.xauth-${user}; export XAUTHORITY=/tmp/.xauth-${user}; fi\n` +
    `exec setpriv --reuid=${user} --regid=${user} --init-groups "${exe}" "$@"\n`, { mode: 0o755 });
  fs.mkdirSync('/tmp/bw-dl', { recursive: true }); fs.chmodSync('/tmp/bw-dl', 0o1777);
  return w;
}
// ---------- v109 phone-fit screen, downloads to the phone, uploads from the phone ----------
const ORIG_X = { display: process.env.DISPLAY, xauth: process.env.XAUTHORITY }; // xvfb-run's 1440x900 screen
let OWN_X = null, TK = null, PHONE_FIT = null, SIZE_SEQ = 0, SIZE_NOTE = null;
const FIT_SESS = new WeakMap();
/** Chrome's version -> a phone Chrome profile (UA + client hints). null = not a phone or mobile look off. */
function phoneChromeProfile(exe) {
  if (cfg.mobile === false) return null;
  let line = '';
  try { line = spawnSync(exe, ['--version'], { encoding: 'utf8', timeout: 8000 }).stdout ?? ''; } catch { /* no exe */ }
  const full = (String(line).match(/(\d+\.\d+\.\d+\.\d+)/) ?? [])[1];
  return androidChrome(chromeMajor(line) ?? '140', full);
}
/** Each page of a desktop: downloads go to the phone, a file request asks the phone (desktop only), phone metrics (Chrome). */
async function hookPage(p) {
  if (!cfg?.desktop || p.__bwHooked) return; p.__bwHooked = true;
  p.on('download', (d) => saveDownload(d).catch((e) => log('download', e?.message)));
  p.on('filechooser', (fc) => onChooser(p, fc).catch((e) => log('chooser', e?.message)));
  if (PHONE_FIT) await fitPage(p).catch((e) => log('fit', e?.message));
}
async function fitPage(p) {
  const f = PHONE_FIT; if (!f) return;
  const s = await ctx.newCDPSession(p);
  FIT_SESS.set(p, s); // the overrides last while this session is attached
  await s.send('Emulation.setDeviceMetricsOverride', pageMetrics(f.screen, f.mobile));
  if (f.mobile && f.ua) {
    await s.send('Emulation.setUserAgentOverride', { userAgent: f.ua.ua, platform: f.ua.platform, userAgentMetadata: f.ua.metadata, acceptLanguage: 'en-US,en;q=0.9' });
    await s.send('Emulation.setTouchEmulationEnabled', { enabled: true, maxTouchPoints: 5 });
  }
}
/** v109: re-apply the phone metrics on a page (clear + set: Chrome ignores a set with the same values as before). */
async function refit(p) {
  const s = PHONE_FIT ? FIT_SESS.get(p) : null; if (!s) return;
  try { await s.send('Emulation.clearDeviceMetricsOverride'); await s.send('Emulation.setDeviceMetricsOverride', pageMetrics(PHONE_FIT.screen, PHONE_FIT.mobile)); } catch (e) { log('refit', e?.message); }
}
/** A JPEG of the page. v109: Playwright's page.screenshot on Chrome captures through its own CDP session with a clip, and
 * Chrome then re-applies THAT session's (empty) device emulation, so a phone page lost its metrics at the first 30 s
 * thumbnail (measured 2027-01-02: clientWidth 375 -> 360 with a classic scrollbar, devicePixelRatio 2 -> 1; the ~45 s
 * scrollbar David's screen showed). A phone-fit page is captured through our own session (which re-applies our metrics);
 * any other screenshot of it re-applies them afterwards. */
async function snap(p, { quality = 55, timeout = 15000 } = {}) {
  const s = PHONE_FIT ? FIT_SESS.get(p) : null;
  if (s) {
    const r = await Promise.race([s.send('Page.captureScreenshot', { format: 'jpeg', quality }).catch(() => null), sleep(timeout).then(() => null)]);
    if (r?.data) return Buffer.from(r.data, 'base64');
  }
  const b = await p.screenshot({ type: 'jpeg', quality, timeout }).catch(() => null);
  if (s) await refit(p);
  return b;
}
/** Our own X screen of w x h device pixels (the screen server follows it). */
async function useDisplay(w, h) {
  for (let n = 91; n < 120; n++) {
    if (fs.existsSync(`/tmp/.X11-unix/X${n}`) || fs.existsSync(`/tmp/.X${n}-lock`)) continue;
    const { spawn } = await import('node:child_process');
    const x = spawn('Xvfb', [`:${n}`, '-screen', '0', `${w}x${h}x24`, '-ac', '-nolisten', 'tcp'], { stdio: 'ignore' });
    for (let i = 0; i < 60 && !fs.existsSync(`/tmp/.X11-unix/X${n}`); i++) await sleep(100);
    if (!fs.existsSync(`/tmp/.X11-unix/X${n}`)) { try { x.kill('SIGTERM'); } catch { /* gone */ } continue; }
    await sleep(150);
    const prev = OWN_X; OWN_X = { proc: x, n };
    process.env.DISPLAY = `:${n}`; delete process.env.XAUTHORITY;
    return prev;
  }
  throw new Error('no free X display');
}
function origDisplay() { const prev = OWN_X; OWN_X = null; process.env.DISPLAY = ORIG_X.display; if (ORIG_X.xauth) process.env.XAUTHORITY = ORIG_X.xauth; return prev; }
const killX = (x) => { if (x?.proc) try { x.proc.kill('SIGTERM'); } catch { /* gone */ } };
/** The screen for the size asked (before the browser starts). */
async function sizeDisplay() {
  const ph = cfg.size === 'phone' ? physSize('phone', cfg.screen) : null;
  if (ph && ph.w !== 1440) return useDisplay(ph.w, ph.h);
  return OWN_X ? origDisplay() : null;
}
/** v109 live re-fit: the same browser profile reopens at the new size with its sign-ins and tabs; the screen server moves. */
async function resizeDesktop(c) {
  if (!cfg.desktop) return;
  const st = await ctx.storageState().catch(() => null);
  const tl = await tabList().catch(() => []);
  cfg.size = c.size === 'phone' ? 'phone' : 'desktop'; cfg.screen = c.size === 'phone' ? cleanScreen(c.screen) : null;
  const t0 = Date.now();
  await ctx.close().catch(() => {}); ctx = null;
  const old = await sizeDisplay();
  let rb = null;
  if (TK) rb = await TK.rebind(process.env.DISPLAY).catch((e) => ({ error: String(e?.message ?? e).slice(0, 120) }));
  killX(old);
  if (st) cfg.storage = JSON.stringify({ cookies: st.cookies, origins: (st.origins ?? []).slice(0, 10) });
  await openBrowser();
  await restoreTabsNow({ urls: tl.map((t) => t.url || 'about:blank'), active: Math.max(0, tl.findIndex((t) => t.active)) });
  SIZE_SEQ = Number(c.seq) || SIZE_SEQ;
  SIZE_NOTE = { size: cfg.size, ms: Date.now() - t0, display: process.env.DISPLAY, own: OWN_X?.n ?? null, tk: !!TK, rebind: rb, tabs: tl.length, at: new Date().toISOString() }; // v109: what the re-fit did (Alienus keeps it for diagnosis)
}
// v109 sign-up help: a registration / verification page on the machine's own IP gets a one-tap "Use WARP" in the Mini App
let SIGNUP = null, signupAt = 0;
const SIGNUP_JS = () => {
  const t = (document.body?.innerText || '').slice(0, 5000).toLowerCase();
  const pw = document.querySelectorAll('input[type=password]').length;
  const code = document.querySelector('input[autocomplete="one-time-code"], input[name*="otp" i], input[name*="code" i], input[id*="otp" i]');
  if (code && /verif|code|otp|confirm/.test(t)) return 'code';
  if (pw && /sign ?up|create (an |your )?account|register|join (now|free)|confirm password|repeat password/.test(t)) return 'signup';
  return null;
};
async function signupCheck() {
  if (!cfg.desktop || Date.now() - signupAt < 8000) return; signupAt = Date.now();
  if (cfg.exit !== 'actions-direct') { SIGNUP = null; return; }
  const k = await Promise.race([page.evaluate(SIGNUP_JS).catch(() => null), sleep(1500).then(() => null)]);
  SIGNUP = k ? { site: siteOfUrl(page.url()), kind: k, at: SIGNUP?.site === siteOfUrl(page.url()) ? SIGNUP.at : new Date().toISOString() } : null;
}
/** v109: move a running desktop to another exit (same profile, sign-ins and tabs; the browser reopens on it). */
async function switchExitLive(c) {
  if (!cfg.desktop || !c.exit || c.exit === cfg.exit) return;
  const st = await ctx.storageState().catch(() => null);
  const tl = await tabList().catch(() => []);
  const prev = cfg.exit;
  if (!(await useExit(c.exit))) { UPLOAD_NOTES.push({ id: 'exit', state: 'failed', note: `${c.exit === 'actions-warp' ? 'WARP' : c.exit} didn't come up; still on ${prev === 'actions-direct' ? "the machine's own IP" : prev}`, at: new Date().toISOString() }); return; }
  await ctx.close().catch(() => {}); ctx = null;
  if (st) cfg.storage = JSON.stringify({ cookies: st.cookies, origins: (st.origins ?? []).slice(0, 10) });
  await openBrowser();
  await restoreTabsNow({ urls: tl.map((t) => t.url || 'about:blank'), active: Math.max(0, tl.findIndex((t) => t.active)) });
  SIGNUP = null;
  UPLOAD_NOTES.push({ id: 'exit', state: 'set', note: `Now on ${c.exit === 'actions-warp' ? 'WARP' : c.exit}${cfg.ip ? ` (${cfg.ip})` : ''}. Tip: many sites refuse throwaway inboxes; a Gmail address gets codes through.`, at: new Date().toISOString() });
}
// downloads: the machine puts the file straight into private storage (one-time URL); the phone gets Save / Open / To chat
async function saveDownload(d) {
  fs.mkdirSync('/tmp/bw-dl-out', { recursive: true });
  const name = safeName(d.suggestedFilename());
  const path = `/tmp/bw-dl-out/${Date.now()}-${name}`;
  await d.saveAs(path);
  const size = fs.statSync(path).size;
  if (size > FILE_MAX) { UPLOAD_NOTES.push({ id: 'dl', state: 'failed', note: `${name} is ${(size / 1048576).toFixed(0)} MB; files up to 50 MB reach the phone`, at: new Date().toISOString() }); return; }
  const r = await call('file_put', { name, size, mime: mimeOf(name) });
  if (!r?.url || !r?.id) { UPLOAD_NOTES.push({ id: 'dl', state: 'failed', note: `${name}: ${String(r?.error ?? 'no upload link').slice(0, 100)}`, at: new Date().toISOString() }); return; }
  let ok = false, note = '';
  try { const res = await fetch(r.url, { method: 'PUT', body: fs.readFileSync(path), headers: { 'content-type': mimeOf(name), 'x-upsert': 'false' }, signal: AbortSignal.timeout(180_000) }); ok = res.ok; if (!ok) note = `storage ${res.status}`; }
  catch (e) { note = String(e?.message ?? e).slice(0, 100); }
  await call('file_done', { id: r.id, ok, note });
  try { fs.rmSync(path, { force: true }); } catch { /* gone */ }
}
// uploads: a page's file request waits for the phone; phone files go into it (or the page's only file field, or wait)
let CHOOSER = null, STAGED = [], UPLOAD_NOTES = [];
async function onChooser(p, fc) {
  const accept = await fc.element().getAttribute('accept').catch(() => '') ?? '';
  if (STAGED.length && Date.now() - STAGED[0].at < 10 * 60_000) { // phone files already waiting for this request
    const files = fc.isMultiple() ? STAGED.map((f) => f.path) : [STAGED[STAGED.length - 1].path];
    await fc.setFiles(files); UPLOAD_NOTES.push(...STAGED.map((f) => ({ id: f.id, state: 'set', note: `${f.name} went into the page's upload`, at: new Date().toISOString() }))); STAGED = []; CHOOSER = null; return;
  }
  CHOOSER = { fc, page: p, at: Date.now(), multiple: fc.isMultiple(), accept: String(accept).slice(0, 120), site: siteOfUrl(p.url()) };
}
async function runUpload(c) {
  const files = Array.isArray(c.files) ? c.files : c.file ? [c.file] : [];
  fs.mkdirSync('/tmp/bw-up', { recursive: true }); try { fs.chmodSync('/tmp/bw-up', 0o1777); } catch { /* not owner */ }
  const got = [];
  for (const f of files.slice(0, 10)) {
    try {
      const r = await fetch(f.url, { signal: AbortSignal.timeout(180_000) });
      if (!r.ok) throw new Error(`storage ${r.status}`);
      // v109: each file in its own folder so the page sees its real name (a "1798…-photo.jpg" prefix showed on sites)
      const dir = `/tmp/bw-up/${Date.now()}-${crypto.randomBytes(3).toString('hex')}`; fs.mkdirSync(dir, { recursive: true }); try { fs.chmodSync(dir, 0o755); } catch { /* fine */ }
      const path = `${dir}/${safeName(f.name)}`;
      fs.writeFileSync(path, Buffer.from(await r.arrayBuffer())); try { fs.chmodSync(path, 0o644); } catch { /* fine */ }
      got.push({ id: f.id, name: safeName(f.name), path, at: Date.now() });
    } catch (e) { UPLOAD_NOTES.push({ id: f.id, state: 'failed', note: `${safeName(f.name)}: ${String(e?.message ?? e).slice(0, 100)}`, at: new Date().toISOString() }); }
  }
  if (!got.length) return;
  const act = liveTabs().includes(page) ? page : page;
  const inputs = CHOOSER ? 0 : await act.locator('input[type=file]').count().catch(() => 0);
  const where = uploadTarget({ chooserAt: CHOOSER?.at, fileInputs: inputs });
  const stamp = new Date().toISOString();
  if (where === 'chooser') {
    const fc = CHOOSER.fc; const many = CHOOSER.multiple; CHOOSER = null;
    await fc.setFiles(many ? got.map((g) => g.path) : [got[got.length - 1].path]);
    UPLOAD_NOTES.push(...got.map((g) => ({ id: g.id, state: 'set', note: `${g.name} went into the page's upload`, at: stamp })));
  } else if (where === 'input') {
    const el = act.locator('input[type=file]').first();
    const many = await el.getAttribute('multiple').then((v) => v !== null).catch(() => false);
    await el.setInputFiles(many ? got.map((g) => g.path) : [got[got.length - 1].path]);
    UPLOAD_NOTES.push(...got.map((g) => ({ id: g.id, state: 'set', note: `${g.name} went into the page's file field`, at: stamp })));
  } else {
    STAGED = got;
    UPLOAD_NOTES.push(...got.map((g) => ({ id: g.id, state: 'staged', note: `${g.name} is on the desktop: tap the page's upload button and it goes in`, at: stamp })));
  }
}
const chooserView = () => CHOOSER && Date.now() - CHOOSER.at < 10 * 60_000 ? { multiple: CHOOSER.multiple, accept: CHOOSER.accept, at: new Date(CHOOSER.at).toISOString(), site: CHOOSER.site } : null;

async function openBrowser(fresh = false) {
  if (ctx) await ctx.close().catch(() => {});
  const dir = `/tmp/bw-profile-${process.pid}-${fresh ? Date.now() : 'main'}`;
  const pu = process.env.BW_LOCAL_PROXY ? (process.env.HTTPS_PROXY || process.env.https_proxy) : ''; // local tests behind a proxy only
  const proxy = pu ? (() => { const u = new URL(pu); return { server: `${u.protocol}//${u.host}`, username: decodeURIComponent(u.username), password: decodeURIComponent(u.password) }; })() : proxyFor(cfg.exit); // v93: the exit this run uses
  // Real Google Chrome when the workflow installed it (Patchright's advice for the least detectable setup), else the bundled
  // Chromium. No custom user agent: the browser's own UA, with a timezone that matches the machine's IP and one locale.
  // v109: a phone desktop: kiosk Chrome at the phone's area on a 2x screen, each page with that area's device metrics
  const phone = cfg.desktop && cfg.size === 'phone' ? cleanScreen(cfg.screen) : null;
  const pref0 = cfg.engine_pref;
  const chromePhone = phone && pref0 !== 'firefox' && pref0 !== 'webkit' ? phoneChromeProfile(pref0 === 'chromium' ? chromium.executablePath() : '/opt/google/chrome/chrome') : null;
  const opts = { proxy, headless: false, viewport: null, // a real window size (xvfb screen), no headless tells
    args: phone ? chromePhoneArgs(phone, chromePhone?.ua ?? null) : ['--window-size=1440,900', '--window-position=0,0', '--lang=en-US', '--disable-dev-shm-usage'],
    locale: 'en-US', timezoneId: cfg.tz, acceptDownloads: true, permissions: [] };
  ctx = null;
  // v95 launcher: David picks the browser. Firefox and WebKit come from plain Playwright (same version; the container
  // ships their builds); Patchright's stealth patches exist for Chromium/Chrome only.
  const pref = cfg.engine_pref;
  if (pref === 'firefox' || pref === 'webkit') {
    try {
      const pw = await import('playwright');
      const ph = phone ? ffwkPhoneOpts(pref, phone, { mobile: cfg.mobile !== false, ua: cfg.mobile !== false ? (pref === 'webkit' ? pw.devices['iPhone 15']?.userAgent : androidFirefox(pw.devices['Desktop Firefox']?.userAgent)) : undefined, env: process.env }) : null; // v109
      const launching = pw[pref].launchPersistentContext(dir, { proxy, headless: false, viewport: { width: 1440, height: 860 }, locale: 'en-US', timezoneId: cfg.tz, acceptDownloads: true, timeout: 60_000, ...(ph ?? {}) });
      ctx = await Promise.race([launching, sleep(75_000).then(() => { throw new Error('start timed out after 75 s'); })]);
      cfg.engine = pref;
    } catch (e) { log('engine', pref, e?.message); cfg.engine_error = `${pref} did not start (${String(e?.message ?? e).split('\n')[0].slice(0, 120)}); using Chrome`; ctx = null; }
  }
  // v107: sandboxed first (as pwuser, no --no-sandbox), the old root start only if that fails
  const sandboxed = async (exe, engine) => {
    const w = sandboxWrapper(exe); if (!w) return null;
    fs.mkdirSync(dir, { recursive: true }); sh(`chown -R ${SANDBOX_USER}:${SANDBOX_USER} '${dir}'`);
    return chromium.launchPersistentContext(dir, { ...opts, executablePath: w, chromiumSandbox: true, downloadsPath: '/tmp/bw-dl' })
      .then((c) => { cfg.engine = engine; cfg.sandbox = true; return c; })
      .catch((e) => { cfg.sandbox = false; cfg.sandbox_error = String(e?.message ?? e).split('\n')[0].slice(0, 120); log('sandbox', cfg.sandbox_error); return null; });
  };
  const chromeExe = '/opt/google/chrome/chrome';
  if (!ctx && pref !== 'chromium' && !process.env.BW_NO_CHROME && fs.existsSync(chromeExe)) {
    ctx = await sandboxed(chromeExe, 'chrome');
    if (!ctx) ctx = await chromium.launchPersistentContext(dir, { ...opts, channel: 'chrome' }).then((c) => { cfg.engine = 'chrome'; return c; }).catch(() => null);
  }
  if (!ctx) ctx = await sandboxed(chromium.executablePath(), 'chromium');
  if (!ctx) { ctx = await chromium.launchPersistentContext(dir, opts); cfg.engine = 'chromium'; }
  if (cfg.engine === 'firefox' || cfg.engine === 'webkit') await sleep(500);
  ctx.setDefaultTimeout(20_000);
  if (cfg.storage && !fresh) {
    try { const st = JSON.parse(cfg.storage); if (st.cookies?.length) await ctx.addCookies(st.cookies.filter((c) => c.name && c.domain)); cfg.origins = st.origins ?? []; } catch { /* bad session */ }
  }
  page = ctx.pages()[0] ?? await ctx.newPage();
  tabs = [page];
  ctx.on('page', (p) => { tabs.push(p); hookPage(p); });
  PHONE_FIT = phone && (cfg.engine === 'chrome' || cfg.engine === 'chromium') ? { screen: phone, mobile: cfg.mobile !== false, ua: chromePhone } : null;
  for (const p of ctx.pages()) await hookPage(p);
  cfg.ran_size = phone ? 'phone' : 'desktop';
  // restore localStorage for saved origins lazily on first visit
  page.on('domcontentloaded', async () => {
    for (const o of cfg.origins ?? []) if (page.url().startsWith(o.origin) && !o.done) {
      o.done = true; await page.evaluate((items) => { for (const { name, value } of items) try { localStorage.setItem(name, value); } catch { } }, o.localStorage ?? []).catch(() => {});
    }
  });
}

// ---------- seeing the page ----------
// Every visible interactive element in every frame gets an id (f<frame>e<n>), with what it is and its label.
const INDEX_JS = () => {
  const out = []; let n = 0;
  const vis = (el) => { const r = el.getBoundingClientRect(); const s = getComputedStyle(el); const custom = el.tagName === 'INPUT' && /checkbox|radio/.test(el.type); return r.width > 2 && r.height > 2 && s.visibility !== 'hidden' && s.display !== 'none' && (s.opacity !== '0' || custom) && r.bottom > -50 && r.top < innerHeight * 3; };
  const labelOf = (el) => {
    let t = el.getAttribute('aria-label') || '';
    if (!t && el.id) { const l = document.querySelector(`label[for="${CSS.escape(el.id)}"]`); if (l) t = l.innerText; }
    if (!t) { const l = el.closest('label'); if (l) t = l.innerText; }
    if (!t) t = el.getAttribute('placeholder') || el.getAttribute('title') || el.getAttribute('alt') || '';
    if (!t && /^(INPUT|SELECT|TEXTAREA)$/.test(el.tagName)) { // nearest text before the field (Typeform/Tally style questions)
      let p = el.parentElement; for (let i = 0; i < 4 && p && !t; i++, p = p.parentElement) { const tx = (p.innerText || '').trim(); if (tx && tx.length < 300) t = tx; }
    }
    if (!t) t = (el.innerText || el.value || '').trim();
    return t.replace(/\s+/g, ' ').slice(0, 140);
  };
  const sel = 'a[href],button,input,select,textarea,[role=button],[role=link],[role=checkbox],[role=radio],[role=option],[role=menuitem],[role=tab],[role=combobox],[role=textbox],[contenteditable=true],[onclick],summary,label[for]';
  for (const el of document.querySelectorAll(sel)) {
    if (!vis(el) || el.closest('[aria-hidden=true]')) continue;
    if (el.tagName === 'INPUT' && el.type === 'hidden') continue;
    const id = `e${n++}`; el.setAttribute('data-bw', id);
    const r = el.getBoundingClientRect();
    out.push({ id, tag: el.tagName.toLowerCase(), type: el.type || el.getAttribute('role') || '', name: el.name || '', label: labelOf(el),
      text: (el.innerText || '').replace(/\s+/g, ' ').slice(0, 80), value: el.type === 'password' ? (el.value ? '•••' : '') : String(el.value ?? '').slice(0, 60),
      href: el.href ? String(el.href).slice(0, 160) : '', autocomplete: el.getAttribute('autocomplete') || '', required: !!el.required || el.getAttribute('aria-required') === 'true',
      checked: el.checked ?? (el.getAttribute('aria-checked') === 'true'), disabled: !!el.disabled, editable: el.isContentEditable,
      options: el.tagName === 'SELECT' ? [...el.options].slice(0, 30).map((o) => o.text.trim()) : undefined,
      inForm: !!el.closest('form'), formAction: el.form?.action || '', box: [Math.round(r.x), Math.round(r.y), Math.round(r.width), Math.round(r.height)] });
    if (out.length >= 220) break;
  }
  const text = (document.body?.innerText || '').replace(/\n{3,}/g, '\n\n').slice(0, 6000);
  return { items: out, text, title: document.title, scroll: [Math.round(scrollY), Math.round(document.documentElement.scrollHeight), innerHeight] };
};

export function captchaKind(frames) {
  for (const u of frames) {
    if (/challenges\.cloudflare\.com/.test(u)) return 'turnstile';
    if (/google\.com\/recaptcha|recaptcha\.net\/recaptcha/.test(u)) return /bframe/.test(u) ? 'recaptcha-challenge' : 'recaptcha';
    if (/hcaptcha\.com/.test(u)) return 'hcaptcha';
    if (/arkoselabs|funcaptcha/.test(u)) return 'arkose';
  }
  return null;
}

// An unsolved captcha right now: a widget whose response field is still empty, or a blocking (managed) challenge page.
const WIDGET_JS = () => {
  const f = (sel) => [...document.querySelectorAll(sel)];
  const empty = (sel) => { const els = f(sel); return els.length ? els.some((e) => !e.value) : null; };
  const t = empty('[name="cf-turnstile-response"]'), g = empty('textarea[name="g-recaptcha-response"]'), h = empty('textarea[name="h-captcha-response"], [name="h-captcha-response"]');
  const cf = !!document.querySelector('#challenge-form, #challenge-running, #challenge-stage, #cf-challenge-running, .cf-browser-verification, #challenge-success-text')
    || [...document.scripts].some((x) => /\/cdn-cgi\/challenge-platform\//.test(x.src) && /cType|chl_opt|__cf_chl/.test(document.documentElement.innerHTML.slice(0, 40000)));
  return { t, g, h, cf, turnstile: !!document.querySelector('.cf-turnstile, [name="cf-turnstile-response"]') };
};
async function captchaNow(title = '', text = '') {
  const w = await page.evaluate(WIDGET_JS).catch(() => ({}));
  if (!title) title = await page.title().catch(() => '');
  if (!text) text = await page.evaluate(() => (document.body?.innerText || '').slice(0, 600)).catch(() => '');
  const c = classify({ title, text, frames: page.frames().map((f) => f.url()), markers: { cfChallenge: w.cf, turnstile: w.turnstile, turnstileEmpty: w.t, recaptchaEmpty: w.g, hcaptchaEmpty: w.h } });
  if (!c && (w.t === false || w.g === false || w.h === false)) return null; // widgets present and solved
  return c?.kind ?? null;
}
async function observe() {
  const frames = page.frames();
  const items = [], texts = [];
  let main = { title: '', scroll: [0, 0, 0] };
  for (let fi = 0; fi < frames.length && fi < 8; fi++) {
    const f = frames[fi];
    if (fi > 0 && /recaptcha|hcaptcha|challenges\.cloudflare|doubleclick|googlesyndication|facebook\.com\/plugins/.test(f.url())) continue;
    try {
      const r = await f.evaluate(INDEX_JS);
      if (fi === 0) main = r;
      for (const it of r.items) items.push({ ...it, id: `f${fi}${it.id}` });
      if (r.text) texts.push(fi === 0 ? r.text : `[frame ${f.url().slice(0, 80)}]\n${r.text.slice(0, 1500)}`);
    } catch { /* cross-origin or detached */ }
  }
  const cap = await captchaNow(main.title, texts[0] ?? '');
  const shot = (await snap(page, { quality: 55, timeout: 15000 }))?.toString('base64') ?? null;
  return { url: page.url(), title: main.title, scroll: main.scroll, items, text: texts.join('\n\n').slice(0, 9000), tabs: tabs.map((t) => t.url().slice(0, 120)), captcha: cap, shot };
}

function locate(id) {
  const m = String(id).match(/^f(\d+)(e\d+)$/);
  if (!m) throw new Error(`bad element id ${id}`);
  const f = page.frames()[Number(m[1])];
  if (!f) throw new Error('frame gone');
  return f.locator(`[data-bw="${m[2]}"]`).first();
}

// ---------- human-like input ----------
let mouse = { x: rnd(300, 900), y: rnd(200, 600) };
async function moveTo(x, y) {
  const steps = Math.round(rnd(12, 28));
  const cx = (mouse.x + x) / 2 + rnd(-80, 80), cy = (mouse.y + y) / 2 + rnd(-60, 60); // a curve, not a straight line
  for (let i = 1; i <= steps; i++) {
    const t = i / steps, e = t * t * (3 - 2 * t);
    const px = (1 - e) ** 2 * mouse.x + 2 * (1 - e) * e * cx + e * e * x, py = (1 - e) ** 2 * mouse.y + 2 * (1 - e) * e * cy + e * e * y;
    await page.mouse.move(px, py); await sleep(rnd(6, 18));
  }
  mouse = { x, y };
}
async function humanClickAt(x, y) { await moveTo(x, y); await sleep(rnd(60, 180)); await page.mouse.down(); await sleep(rnd(40, 120)); await page.mouse.up(); }
async function humanClick(loc) {
  await loc.scrollIntoViewIfNeeded({ timeout: 8000 }).catch(() => {});
  const b = await loc.boundingBox();
  if (!b) return void await loc.click({ timeout: 10000 });
  // inside a frame the box is already page-relative in Playwright
  await humanClickAt(b.x + b.width * rnd(0.3, 0.7), b.y + b.height * rnd(0.3, 0.7));
}
async function humanType(loc, text, clear = true) {
  await humanClick(loc);
  if (clear) { await page.keyboard.press(process.platform === 'darwin' ? 'Meta+A' : 'Control+A'); await page.keyboard.press('Backspace'); }
  for (const ch of String(text)) {
    await page.keyboard.type(ch);
    await sleep(ch === ' ' ? rnd(60, 160) : rnd(35, 120));
    if (Math.random() < 0.03) await sleep(rnd(200, 500)); // the odd pause
  }
}

// ---------- captchas: realistic profile first, then strategies, for up to ~5 minutes ----------
async function frameOf(re) { return page.frames().find((f) => re.test(f.url())); }
async function clickInFrame(re, sel) {
  const f = await frameOf(re); if (!f) return false;
  const el = await f.frameElement().catch(() => null); if (!el) return false;
  const b = await el.boundingBox(); if (!b) return false;
  const inner = await f.locator(sel).first().boundingBox().catch(() => null);
  if (inner) await humanClickAt(inner.x + inner.width * rnd(0.35, 0.65), inner.y + inner.height * rnd(0.35, 0.65));
  else await humanClickAt(b.x + Math.min(30, b.width / 2), b.y + b.height / 2); // Turnstile's box sits at the left
  return true;
}
async function solved(kind) {
  if (kind === 'recaptcha' || kind === 'recaptcha-challenge') {
    const f = await frameOf(/recaptcha\/(api2|enterprise)\/anchor/);
    if (f && (await f.locator('#recaptcha-anchor').getAttribute('aria-checked').catch(() => null)) === 'true') return true;
  }
  const title = await page.title().catch(() => '');
  const text = await page.evaluate(() => (document.body?.innerText || '').slice(0, 400)).catch(() => '');
  return !(await captchaNow(title, text));
}
async function shotOf(re) {
  const f = re ? await frameOf(re) : null;
  const el = f ? await f.frameElement().catch(() => null) : null;
  const buf = el ? await el.screenshot({ type: 'jpeg', quality: 70 }).catch(() => null) : null;
  if (buf) await refit(page);
  return (buf ?? await snap(page, { quality: 60 }) ?? await page.screenshot({ type: 'jpeg', quality: 60 })).toString('base64');
}
// One ledger per challenge for the whole task (policy.mjs): 5 min / 12 attempts, no strategy after 2 fails, then the wall.
let LEDGER = newLedger();
const siteOfUrl = (u) => { try { const h = new URL(u).hostname.replace(/^www\./, ''); const p = h.split('.'); return p.length > 2 && !/^(co|com|org|net|gov|ac)$/.test(p[p.length - 2]) ? p.slice(-2).join('.') : h; } catch { return ''; } };
let takeoverWanted = null; // set when Alienus says David asked for the screen (/screen) while this task runs
const noteServer = (r) => { if (r?.takeover && !takeoverWanted) takeoverWanted = { mode: r.takeover.mode ?? 'control', why: r.takeover.why ?? 'screen' }; return r; };
/** Wait for a managed challenge to pass on its own (no reload: a reload restarts Cloudflare's scoring). */
async function waitAutoPass(kind, ms) {
  const until = Date.now() + ms;
  while (Date.now() < until) {
    await sleep(rnd(900, 1400));
    if (Math.random() < 0.35) await moveTo(rnd(300, 1100), rnd(200, 700));
    if (await solved(kind)) return true;
  }
  return false;
}
/** Returns 'solved' | 'wall' | 'takeover'. Every attempt is logged with Alienus (op captcha_log), which also learns per site. */
async function beatCaptcha(kind) {
  const site = siteOfUrl(page.url()), key = challengeKey(site, kind);
  const skip = cfg.captcha_skip ?? [];
  if (cfg.captcha_wall_fast) for (const s of ['checkbox', 'vision', 'reload', 'fresh-profile', 'audio']) if (!skip.includes(s)) skip.push(s); // the brain: nothing but a human ever passed here
  const logIt = async (strategy, ok, note = '') => { record(LEDGER, key, strategy, ok); noteServer(await call('captcha_log', { kind, strategy, ok, note: String(note).slice(0, 200), url: page.url(), engine: cfg.engine, exit: cfg.exit, ip: cfg.ip })); };
  while (true) {
    if (takeoverWanted) return 'takeover';
    const s = nextStrategy(LEDGER, key, kind, skip);
    if (!s || exhausted(LEDGER, key, kind, skip)) { markWalled(LEDGER, key); return 'wall'; }
    let ok = false, note = '';
    try {
      if (s === 'wait') ok = await waitAutoPass(kind, kind === 'turnstile' || kind === 'interstitial' ? 25_000 : 6_000);
      else if (s === 'checkbox') {
        const re = kind.startsWith('recaptcha') ? /recaptcha\/(api2|enterprise)\/anchor/ : kind === 'hcaptcha' ? /hcaptcha\.com.*(checkbox|frame=checkbox)/ : /challenges\.cloudflare\.com/;
        const sel = kind.startsWith('recaptcha') ? '#recaptcha-anchor' : kind === 'hcaptcha' ? '#checkbox' : 'input[type=checkbox], label';
        if (!(await frameOf(re))) { await waitAutoPass(kind, 6000); } // the widget often renders a few seconds late
        if (await clickInFrame(re, sel)) ok = await waitAutoPass(kind, 12_000); else note = 'no checkbox frame';
      } else if (s === 'audio') {
        const bf = await frameOf(/recaptcha\/(api2|enterprise)\/bframe/);
        if (!bf) note = 'no challenge frame';
        else {
          await bf.locator('#recaptcha-audio-button').click({ timeout: 4000 }); await sleep(rnd(1500, 3000));
          if (await bf.locator('.rc-doscaptcha-header').count()) { note = 'audio refused for this IP'; record(LEDGER, key, 'audio', false); }
          else {
            const src = await bf.locator('#audio-source').getAttribute('src', { timeout: 6000 });
            const mp3 = Buffer.from(await (await fetch(src)).arrayBuffer()).toString('base64');
            const t = await call('transcribe', { mp3 });
            if (t.text) { await humanType(bf.locator('#audio-response'), t.text.toLowerCase().replace(/[^a-z0-9 ]/g, '').trim()); await sleep(400); await bf.locator('#recaptcha-verify-button').click(); await sleep(3000); }
            ok = await solved(kind); note = t.text ? '' : 'no transcript';
          }
        }
      } else if (s === 'vision') {
        const re = kind.startsWith('recaptcha') ? /recaptcha\/(api2|enterprise)\/bframe/ : kind === 'hcaptcha' ? /hcaptcha\.com.*challenge/ : kind === 'turnstile' ? /challenges\.cloudflare\.com/ : null;
        const f = re ? await frameOf(re) : null; const fe = f ? await f.frameElement().catch(() => null) : null; const box = (fe ? await fe.boundingBox() : null) ?? { x: 0, y: 0, width: 1440, height: 900 };
        const v = await call('captcha_vision', { kind, round: spent(LEDGER, key).attempts + 1, shot: await shotOf(re), size: [Math.round(box.width), Math.round(box.height)] });
        note = v.note || '';
        if (v.clicks?.length || v.drag || v.text) {
          for (const [x, y] of (v.clicks ?? []).slice(0, 16)) { await humanClickAt(box.x + x * box.width / 1000, box.y + y * box.height / 1000); await sleep(rnd(250, 600)); }
          if (v.drag) { const [a, b2] = [v.drag.from, v.drag.to]; await moveTo(box.x + a[0] * box.width / 1000, box.y + a[1] * box.height / 1000); await page.mouse.down();
            for (let i = 1; i <= 25; i++) { await page.mouse.move(box.x + (a[0] + (b2[0] - a[0]) * i / 25) * box.width / 1000 + rnd(-1, 1), box.y + (a[1] + (b2[1] - a[1]) * i / 25) * box.height / 1000 + rnd(-1, 1)); await sleep(rnd(15, 40)); } await page.mouse.up(); }
          if (v.text && v.text_at) { await humanClickAt(box.x + v.text_at[0] * box.width / 1000, box.y + v.text_at[1] * box.height / 1000); for (const ch of v.text) { await page.keyboard.type(ch); await sleep(rnd(50, 130)); } }
          if (v.then_click) await humanClickAt(box.x + v.then_click[0] * box.width / 1000, box.y + v.then_click[1] * box.height / 1000);
          ok = await waitAutoPass(kind, 5000);
        } else note = note || 'no plan';
      } else if (s === 'reload') { await page.reload({ waitUntil: 'domcontentloaded' }).catch(() => {}); ok = await waitAutoPass(kind, 15_000); }
      else if (s === 'fresh-profile') { const u = page.url(); await openBrowser(true); await page.goto(u, { waitUntil: 'domcontentloaded' }).catch(() => {}); ok = await waitAutoPass(kind, 15_000); }
    } catch (e) { note = String(e?.message ?? e).split('\n')[0].slice(0, 120); }
    await logIt(s, ok, note);
    if (ok) return 'solved';
    const k2 = await captchaNow();
    if (!k2) { await logIt('after-reset', true); return 'solved'; }
    kind = k2;
  }
}

// ---------- v95 desktop: a neutral home page, and the Mini App's address bar / back / forward / tabs ----------
export const HOME_HTML = `<!doctype html><html><head><meta charset="utf-8"><title>New tab</title><style>
html,body{height:100%;margin:0;background:#101218;color:#e8eaf0;font:16px system-ui,-apple-system,Segoe UI,sans-serif}
main{height:100%;display:flex;flex-direction:column;align-items:center;justify-content:center;gap:22px}
h1{font-weight:600;font-size:28px;margin:0;letter-spacing:.3px}#clock{color:#8a90a2;font-size:15px}
form{width:min(620px,86vw)}input{width:100%;box-sizing:border-box;padding:14px 18px;border-radius:26px;border:1px solid #2a2f3c;background:#181b24;color:#fff;font-size:17px;outline:none}
input:focus{border-color:#4a8cff}</style></head><body><main><h1>👽 Your desktop</h1><div id="clock"></div>
<form action="https://www.google.com/search" method="get"><input name="q" placeholder="Search or type an address in the bar above" autocomplete="off"></form></main>
<script>const c=document.getElementById('clock');const t=()=>{c.textContent=new Date().toLocaleString([], {weekday:'long',hour:'2-digit',minute:'2-digit'})};t();setInterval(t,15000);</script></body></html>`;
export async function showHome(p) { await p.setContent(HOME_HTML, { waitUntil: 'domcontentloaded' }).catch(() => {}); }
const liveTabs = () => tabs.filter((t) => !t.isClosed());
/** Every open tab with its title and URL; the one Chrome shows (visible) is active. */
export async function tabList() {
  const list = liveTabs().slice(0, 12);
  const out = [];
  for (const t of list) {
    const vis = await Promise.race([t.evaluate(() => document.visibilityState).catch(() => 'hidden'), sleep(400).then(() => 'unknown')]);
    const title = await Promise.race([t.title().catch(() => ''), sleep(400).then(() => '')]);
    out.push({ title, url: t.url(), active: vis === 'visible' });
  }
  const vis = out.map((x, i) => x.active ? i : -1).filter((i) => i >= 0);
  const cur = list.indexOf(page);
  // one visible tab = the one in front (David may have clicked Chrome's own tab strip): follow it. Several visible (WebKit
  // and Firefox open each page as a window): keep the one we switched to.
  const front = vis.length === 1 ? vis[0] : vis.includes(cur) ? cur : (vis[vis.length - 1] ?? Math.max(0, cur));
  out.forEach((x, i) => { x.active = i === front; });
  if (list[front]) page = list[front];
  return out;
}
/** One command from the Mini App: goto / back / forward / reload / newtab / switch / close / home. */
export async function runNav(c) {
  if (c.op === 'size') return resizeDesktop(c); // v109
  if (c.op === 'upload') return runUpload(c);
  if (c.op === 'chooser') { CHOOSER = null; return; }
  if (c.op === 'exit') return switchExitLive(c);
  const list = liveTabs();
  const act = list.includes(page) ? page : (list[list.length - 1] ?? page);
  const nav = (p, url) => p.goto(url, { waitUntil: 'domcontentloaded', timeout: 30000 }).catch(() => {});
  if (c.op === 'goto' && c.url) { await act.bringToFront().catch(() => {}); if (c.url === 'about:blank') await showHome(act); else await nav(act, c.url); page = act; return; }
  if (c.op === 'back') { await act.goBack({ timeout: 15000 }).catch(() => {}); return; }
  if (c.op === 'forward') { await act.goForward({ timeout: 15000 }).catch(() => {}); return; }
  if (c.op === 'reload') { await act.reload({ timeout: 20000 }).catch(() => {}); return; }
  if (c.op === 'home') { await showHome(act); return; }
  if (c.op === 'newtab') { if (list.length >= 12) return; const p = await ctx.newPage(); await p.bringToFront().catch(() => {}); if (c.url) await nav(p, c.url); else await showHome(p); page = p; return; }
  const t = list[c.tab];
  if (!t) return;
  if (c.op === 'switch') { await t.bringToFront().catch(() => {}); page = t; return; }
  if (c.op === 'close') {
    if (list.length === 1) { await showHome(t); return; } // never close the last window
    await t.close().catch(() => {});
    const rest = liveTabs(); page = rest[Math.min(c.tab, rest.length - 1)] ?? rest[0]; await page?.bringToFront().catch(() => {});
  }
}
/** v99: reopen the previous machine's tabs (home pages as home), the active one in front. */
export async function restoreTabsNow(r) {
  const urls = (r.urls ?? []).slice(0, 12);
  for (let i = 0; i < urls.length; i++) {
    const p = i === 0 ? page : await ctx.newPage().catch(() => null);
    if (!p) continue;
    if (/^https?:\/\//i.test(urls[i])) await p.goto(urls[i], { waitUntil: 'domcontentloaded', timeout: 30000 }).catch((e) => { cfg.restore_err = String(e?.message ?? e).split('\n')[0].slice(0, 120); }); else await showHome(p);
  }
  const list = liveTabs(), a = list[Math.min(Math.max(0, r.active ?? 0), list.length - 1)];
  if (a) { await a.bringToFront().catch(() => {}); page = a; }
}
// ---------- live takeover (David drives from the Telegram Mini App) ----------
/** Open the screen for David and keep it open while he uses it (v99: no fixed length). It ends when he taps Done, after
 *  30 min with the Mini App closed and no input, or (a desktop) it moves itself to a fresh machine before the 6 h job limit. */
async function takeover(why, mode = 'control', o = {}) {
  const before = await captchaNow();
  let tk;
  const early = EARLY_TK; EARLY_TK = null;
  try { tk = early ? await early.catch(() => startTakeover()) : await startTakeover(); }
  catch (e) { await call('takeover_ready', { error: String(e?.message ?? e).slice(0, 200), why, mode }); return { outcome: 'failed', error: String(e?.message ?? e), minutes: 0 }; } // v103: minutes 0 (was undefined: NaN deadline and a "NaN min" summary)
  const started = Date.now();
  TK = tk;
  const r = await call('takeover_ready', { ...tk.secrets, size: cfg.desktop ? (cfg.ran_size ?? 'desktop') : undefined, screen: cfg.ran_size === 'phone' ? cleanScreen(cfg.screen) : undefined, restore_n: cfg.restore?.urls?.length ?? null, restore_err: cfg.restore_err ?? null, engine: cfg.engine, engine_error: cfg.engine_error ?? null, sandbox: cfg.sandbox ?? null, sandbox_error: cfg.sandbox_error ?? null, timing: tk.timing ?? null, boot: bootMarks(), exit: cfg.exit, ip: cfg.ip, why, mode, url: page.url(), captcha: before, site: cfg.desktop ? '_desktop' : siteOfUrl(page.url()), shot: (await snap(page, { quality: 55 }))?.toString('base64') ?? null, attempts: o.attempts ?? null });
  let outcome = 'expired';
  const idleMs = (cfg.idle_minutes ?? 30) * 60_000, jobMs = (cfg.job_minutes ?? 360) * 60_000;
  let migAt = cfg.desktop && cfg.migrate_at_minutes ? cfg.migrate_at_minutes * 60_000 : null, migrating = false;
  let lastActive = Date.now();
  let ack = 0, lastThumb = 0;
  if (!r.error && !r.stop) {
    const waitOpen = (cfg.takeover_open_seconds ?? 600) * 1000; // a task's wall screen nobody opened in 10 min: pause (Take over reopens)
    for (;;) {
      await sleep(tk.state.conns > 0 ? 1500 : 4000); // v95: snappier while David is on it (his address bar / tabs)
      let thumb; // v95 session switcher: a small picture of each desktop every ~30 s
      if (cfg.desktop && Date.now() - lastThumb > 30_000) { lastThumb = Date.now(); thumb = (await snap(page, { quality: 18, timeout: 5000 }))?.toString('base64'); }
      if (tk.state.conns > 0) lastActive = Date.now();
      if (cfg.desktop) await signupCheck().catch(() => {});
      const notes = UPLOAD_NOTES.splice(0); // v109: the real size, the page's open file request, what happened to phone files
      const p = await call('takeover_poll', { connected: tk.state.conns > 0, ever: tk.state.everConnected, url: page.url(), tabs: await tabList().catch(() => []), ack, thumb, ...(cfg.desktop ? { size: cfg.ran_size ?? 'desktop', screen: cfg.ran_size === 'phone' ? cleanScreen(cfg.screen) : null, size_seq: SIZE_SEQ, ...(SIZE_NOTE ? { size_note: SIZE_NOTE } : {}), chooser: chooserView(), signup: SIGNUP, exit: cfg.exit, ip: cfg.ip ?? null, ...(notes.length ? { upload_notes: notes } : {}) } : {}) });
      for (const c of p.cmds ?? []) { if (Number(c.seq) <= ack) continue; try { await runNav(c); } catch (e) { log('nav', e?.message); } ack = Number(c.seq); lastActive = Date.now(); }
      for (const k of ['input_at', 'app_at']) { const v = Date.parse(p[k] ?? '') || 0; if (v && v <= Date.now() + 5000) lastActive = Math.max(lastActive, Math.min(v, Date.now())); }
      if (p.stop) { outcome = 'stopped'; break; }
      if (p.state === 'done' || p.state === 'skip') { outcome = p.state; break; }
      if (p.state === 'migrated') { outcome = 'migrated'; break; } // the fresh machine is up and the Mini App moved to it
      const now = Date.now();
      if (now - JOB_T0 >= jobMs - 8 * 60_000) { outcome = 'capped'; break; } // never let GitHub kill it mid-save
      if (migAt && !migrating && now - JOB_T0 >= migAt) { // v99: hand over to a fresh machine: same profile, live cookies, tabs
        migrating = true;
        const st = await ctx.storageState().catch(() => null);
        const tl = await tabList().catch(() => []);
        const m = await call('desk_migrate', { storage: st ? JSON.stringify({ cookies: st.cookies, origins: (st.origins ?? []).slice(0, 10) }) : null, tabs: tl.map((t) => ({ url: t.url, active: t.active })), active: tl.findIndex((t) => t.active) });
        if (m?.error) { migrating = false; migAt += 10 * 60_000; log('migrate', m.error); } // try again in 10 min (still well inside the limit)
      }
      if (!cfg.desktop && !tk.state.everConnected && now - started > waitOpen) { outcome = 'unopened'; break; }
      if (now - lastActive >= idleMs) { outcome = 'idle'; break; } // Mini App closed and no input for 30 min
    }
  } else outcome = 'refused';
  tk.stop(); TK = null;
  // his tabs: follow the newest one he used
  page = tabs.filter((t) => !t.isClosed()).slice(-1)[0] ?? page;
  const after = await captchaNow();
  const st = await ctx.storageState().catch(() => null);
  const endTabs = cfg.desktop ? (await tabList().catch(() => [])).map((t) => ({ url: t.url, active: t.active })) : undefined;
  const res = await call('takeover_end', { outcome, minutes: Math.round((Date.now() - started) / 60000), url: page.url(), site: siteOfUrl(page.url()), captcha_before: before, captcha_after: after, used: tk.state.everConnected, tabs: endTabs, active: endTabs ? endTabs.findIndex((t) => t.active) : undefined,
    storage: st ? JSON.stringify({ cookies: st.cookies, origins: (st.origins ?? []).slice(0, 10) }) : null });
  if (before && !after && tk.state.everConnected) record(LEDGER, challengeKey(siteOfUrl(page.url()), before), 'human', true);
  return { outcome, used: tk.state.everConnected, before, after, resume: res?.resume ?? null, minutes: (Date.now() - started) / 60000 };
}

// ---------- actions ----------
async function act(a) {
  const t = a.type;
  if (t === 'goto') { await page.goto(a.url, { waitUntil: 'domcontentloaded', timeout: 45000 }); await sleep(rnd(800, 1600)); return `opened ${page.url()}`; }
  if (t === 'click') { const l = locate(a.id); await humanClick(l); await sleep(rnd(900, 1800)); await page.waitForLoadState('domcontentloaded', { timeout: 8000 }).catch(() => {}); return 'clicked'; }
  if (t === 'type') { const l = locate(a.id); await humanType(l, a.text, a.clear !== false); if (a.enter) { await sleep(rnd(200, 500)); await page.keyboard.press('Enter'); await sleep(1500); } return 'typed'; }
  if (t === 'fill_secret') { const v = cfg.secrets?.[a.name]; if (!v) return `no saved value named ${a.name}`; await humanType(locate(a.id), v); return `entered saved ${a.name}`; }
  if (t === 'select') { const l = locate(a.id); await l.selectOption({ label: a.option }).catch(async () => l.selectOption(a.option)); return 'selected'; }
  if (t === 'check') { const l = locate(a.id); await humanClick(l); return 'toggled'; }
  if (t === 'upload') { const f = cfg.files?.find((x) => x.path === a.file); if (!f) return `file ${a.file} not available`; const p = `/tmp/up/${f.path.split('/').pop()}`; fs.mkdirSync('/tmp/up', { recursive: true }); fs.writeFileSync(p, Buffer.from(f.b64, 'base64')); await locate(a.id).setInputFiles(p); return `uploaded ${f.path}`; }
  if (t === 'click_xy') { // vision fallback: a point on the screenshot (0-1000 grid); never on a pay/buy control
    const vp = await page.evaluate(() => [innerWidth, innerHeight]);
    const x = Math.round(a.x * vp[0] / 1000), y = Math.round(a.y * vp[1] / 1000);
    const what = await page.evaluate(([x, y]) => { const e = document.elementFromPoint(x, y); return e ? ((e.closest('button,a,[role=button],label') || e).innerText || e.getAttribute('aria-label') || e.value || '').slice(0, 120) : ''; }, [x, y]);
    if (/\b(pay|buy|purchase|checkout|place order|subscribe|donate|upgrade|start (free )?trial|add (a )?card)\b/i.test(what)) return `blocked: that point is a payment control ("${what.slice(0, 40)}")`;
    await humanClickAt(x, y); await sleep(rnd(900, 1600)); return `clicked at ${x},${y} on "${what.slice(0, 60)}"`;
  }
  if (t === 'press') { await page.keyboard.press(a.key); await sleep(rnd(600, 1200)); return `pressed ${a.key}`; }
  if (t === 'scroll') { const dy = (a.direction === 'up' ? -1 : 1) * (a.amount ?? 700); await moveTo(rnd(400, 1000), rnd(300, 600)); await page.mouse.wheel(0, dy); await sleep(rnd(500, 1000)); return 'scrolled'; }
  if (t === 'back') { await page.goBack({ waitUntil: 'domcontentloaded' }).catch(() => {}); return 'went back'; }
  if (t === 'wait') { await sleep(Math.min(15000, a.ms ?? 2000)); return 'waited'; }
  if (t === 'switch_tab') { const p = tabs[a.index ?? tabs.length - 1]; if (!p) return 'no such tab'; page = p; await page.bringToFront(); return `on tab ${page.url()}`; }
  if (t === 'new_tab') { page = await ctx.newPage(); await page.goto(a.url, { waitUntil: 'domcontentloaded' }); return `opened ${page.url()} in a new tab`; }
  if (t === 'blocked' || t === 'note') return a.reason ?? 'ok';
  return `unknown action ${t}`;
}

// ---------- main loop ----------
const takeoverNote = (t) => t.outcome === 'done' || t.outcome === 'skip'
  ? (t.before && !t.after ? 'David took the screen and got past the check himself. Carry on with the task from the page you are on now.' : `David had the screen (${t.used ? 'used it' : 'did not use it'}) and tapped ${t.outcome === 'skip' ? 'Skip' : 'Done'}. Look at the page fresh and carry on from where it is now.`)
  : `The live screen closed (${t.outcome}). Carry on from the page as it is now.`;
// ---------- itch.io: its official app login (api.itch.io) instead of the Cloudflare-walled /login page ----------
// itch.io puts a Cloudflare managed challenge on /login only (jam pages and joining are not behind it). Its desktop app
// signs in through api.itch.io/login, which may ask for a Google reCAPTCHA on itch.io/captcha instead. A reCAPTCHA can be
// passed by our strategies or by David through the live screen; the login then returns the same session cookie.
let itchTried = false;
async function itchApiLogin() {
  itchTried = true;
  const user = cfg.secrets?.['itch.io_username'], pws = [cfg.secrets?.['itch.io_password'], cfg.secrets?.['itch.io_password_alt']].filter(Boolean);
  if (!user || !pws.length) return { ok: false, why: 'no saved itch.io login' };
  const ua = await page.evaluate(() => navigator.userAgent).catch(() => 'Mozilla/5.0');
  const post = async (path, body) => { try { const r = await fetch(`https://api.itch.io/${path}`, { method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded', 'user-agent': ua }, body: new URLSearchParams(body), signal: AbortSignal.timeout(30000) }); return await r.json(); } catch (e) { return { errors: [`network: ${String(e?.message ?? e).slice(0, 80)}`] }; } };
  const readToken = () => page.evaluate(() => (window.grecaptcha?.getResponse?.() || document.querySelector('textarea[name="g-recaptcha-response"]')?.value || '')).catch(() => '');
  let last = '';
  for (const password of pws) {
    let r = await post('login', { username: user, password, source: 'desktop' });
    // Tested 2027-01-01 from GitHub Actions: itch.io always asks for its reCAPTCHA here, and even a solved one is refused
    // ("Please correctly complete the human verification"); itch's own app dropped this path for OAuth. So one call only:
    // it works when itch.io doesn't ask (less-flagged networks), and otherwise we don't burn a captcha loop on it.
    if (r.recaptcha_needed && !cfg.itch_recaptcha) { await call('captcha_log', { kind: 'app-login', strategy: 'app-login', ok: false, note: 'itch.io app login wants a reCAPTCHA (refused even when solved)', url: 'https://api.itch.io/login' }); return { ok: false, why: 'app login needs a captcha' }; }
    if (r.recaptcha_needed) {
      await page.goto(r.recaptcha_url || 'https://itch.io/captcha', { waitUntil: 'domcontentloaded' }).catch(() => {});
      await sleep(3000);
      let token = await readToken();
      if (!token) {
        const res = await beatCaptcha('recaptcha');
        token = await readToken();
        if (!token && res === 'wall') {
          const sp = spent(LEDGER, challengeKey('itch.io', 'recaptcha'));
          const t = await takeover('wall', 'control', { attempts: sp });
          token = await readToken();
          if (!token) return { ok: false, why: `reCAPTCHA on itch.io not passed (${t.outcome})`, wall: { site: 'itch.io', kind: 'recaptcha', ...sp, takeover: t.outcome } };
        }
      }
      if (!token) return { ok: false, why: 'reCAPTCHA on itch.io not passed' };
      r = await post('login', { username: user, password, source: 'desktop', recaptcha_response: token });
    }
    if (r.totp_needed && r.token) {
      const code = await askDavid({ kind: 'code', question: 'itch.io wants your two-factor code (from your authenticator app). Reply with the 6 digits.' });
      if (!code) return { ok: false, why: 'itch.io two-factor code not given' };
      r = await post('totp/verify', { token: r.token, code: String(code).replace(/\D/g, '') });
    }
    if (r.success && r.cookie && typeof r.cookie === 'object') {
      await call('captcha_log', { kind: 'app-login', strategy: 'app-login', ok: true, note: 'itch.io app login: signed in', url: 'https://api.itch.io/login' });
      await ctx.addCookies(Object.entries(r.cookie).map(([name, value]) => ({ name, value: String(value), domain: '.itch.io', path: '/', httpOnly: true, secure: true, sameSite: 'Lax', expires: Math.floor(Date.now() / 1000) + 30 * 86400 })));
      await page.goto('https://itch.io/dashboard', { waitUntil: 'domcontentloaded' }).catch(() => {});
      return { ok: true, alt: password !== pws[0] };
    }
    last = (r.errors ?? [r.recaptcha_needed ? 'captcha still needed' : `no session in the reply (${Object.keys(r).join(',').slice(0, 80)})`]).join('; ');
    await call('captcha_log', { kind: 'app-login', strategy: 'app-login', ok: false, note: `itch.io app login: ${last}`.slice(0, 200), url: 'https://api.itch.io/login' });
    if (!/password|incorrect|invalid/i.test(last)) break; // only a wrong password is worth the second password
  }
  return { ok: false, why: last || 'login refused', rejected: /password|incorrect|invalid|no user|not found/i.test(last) };
}

// ---------- v93 exit pool: swing the browser to another network exit on a wall ----------
const EXIT_TRIED = {}; // challenge key -> exits already tried on it
async function useExit(id) {
  if (id !== 'actions-direct' && !(await ensureExit(id))) return false;
  cfg.exit = id; cfg.ip = await ipOf(id); if (!cfg.tz_fixed) cfg.tz = (await tzOf(id)) || cfg.tz;
  await call('exit_ip', { exit: id, ip: cfg.ip });
  return true;
}
/** Each untried exit once (max 2 switches, ~1.5 min each at most). Logged as captcha_log strategy exit:<id>; Alienus learns per site. */
async function switchExits(kind, key) {
  const tried = (EXIT_TRIED[key] ??= [cfg.exit]);
  for (const id of untried(cfg.exits, tried).slice(0, 2)) {
    tried.push(id);
    const u = page.url(), prev = cfg.exit;
    if (!(await useExit(id))) { await call('captcha_log', { kind, strategy: `exit:${id}`, ok: false, note: 'exit did not come up', url: u, engine: cfg.engine, exit: id, ip: null }); continue; }
    let ok = false, note = '';
    try {
      await openBrowser(); await page.goto(u, { waitUntil: 'domcontentloaded', timeout: 45000 });
      const k = await captchaNow();
      ok = !k || await waitAutoPass(k, 25_000);
      if (!ok && k) { const re = k.startsWith('recaptcha') ? /recaptcha\/(api2|enterprise)\/anchor/ : k === 'hcaptcha' ? /hcaptcha\.com.*(checkbox|frame=checkbox)/ : /challenges\.cloudflare\.com/;
        const sel = k.startsWith('recaptcha') ? '#recaptcha-anchor' : k === 'hcaptcha' ? '#checkbox' : 'input[type=checkbox], label';
        if (await clickInFrame(re, sel)) ok = await waitAutoPass(k, 12_000); }
    } catch (e) { note = String(e?.message ?? e).split('\n')[0].slice(0, 120); }
    noteServer(await call('captcha_log', { kind, strategy: `exit:${id}`, ok, note, url: page.url(), engine: cfg.engine, exit: id, ip: cfg.ip }));
    if (ok) return true;
    log('exit failed', id, 'was', prev);
  }
  return false;
}

/** A challenge on the page: strategies within the caps, then the wall (one message with Take over). null = carry on. */
async function handleChallenge(kind, o) {
  const site = siteOfUrl(page.url()), key = challengeKey(site, kind);
  if (site === 'itch.io' && !itchTried && cfg.secrets?.['itch.io_username'] && /itch\.io\/(login|register)/.test(page.url())) {
    const li = await itchApiLogin();
    if (li.ok) return { last: `Signed in to itch.io through its official app login${li.alt ? ' (the second password worked)' : ''} because /login sits behind a Cloudflare check. You ARE signed in now: never open /login again; go straight to what the task needs.` };
    if (li.rejected) return { finish: { type: 'done', success: false, summary: `itch.io refused the saved login: "${li.why}". The email or password is wrong, or there is no itch.io account with that email. Send /login itch.io <email> <password> with the right ones.`, data: { login: 'rejected' } } };
    if (li.wall) return { finish: { type: 'done', success: false, waiting: true, wall: li.wall, summary: `waiting for David: itch.io login needs a reCAPTCHA (${li.why})` } };
    // anything else: fall through to the Cloudflare page itself
  }
  const r = exhausted(LEDGER, key, kind, cfg.captcha_skip ?? []) ? 'wall' : await beatCaptcha(kind);
  if (r === 'solved') return { last: 'captcha passed' };
  if (r === 'takeover') return { last: null };
  const sp = spent(LEDGER, key);
  // David already had the screen on this very check and it still didn't clear: say so honestly, never a second wall message
  if (LEDGER[key]?.humanTried) return { finish: { type: 'done', success: false, data: { wall: true, site, check: kind, human_tried: true }, summary: `Blocked by the ${kind === 'interstitial' || kind === 'turnstile' ? 'Cloudflare' : kind} check on ${site} even after David's turn on the live screen (${sp.attempts} automatic tries in ${Math.round(sp.seconds / 60)} min before that). This check scores the network, so it does not pass from my cloud browser.` } };
  // v93 exit pool: before bothering David, try each untried exit once (best first for this site, as Alienus ranked them)
  if (await switchExits(kind, key)) return { last: `The ${site} check passed after I moved my browser to another network exit (${cfg.exit}). Carry on with the task from this page.` };
  const t = await takeover('wall', 'control', { attempts: sp });
  if (LEDGER[key] && t.used) LEDGER[key].humanTried = true;
  o.deadline += t.minutes * 60_000;
  if (t.outcome === 'skip') return { finish: { type: 'done', success: false, summary: `Blocked by the ${kind} check on ${site}; David tapped Skip.` } };
  if (t.outcome !== 'done' && !(t.used && t.before && !t.after)) return { finish: { type: 'done', success: false, waiting: true, wall: { site, kind, ...sp, takeover: t.outcome }, summary: `waiting for David: ${site} blocked me at its ${kind === 'interstitial' || kind === 'turnstile' ? 'Cloudflare' : kind} check after ${sp.attempts} tries in ${Math.round(sp.seconds / 60)} min; Take over or /session ${site}` } };
  return { last: takeoverNote(t) };
}
async function main() {
  const init = await call('init', {});
  if (init.stop || init.error) return;
  cfg = { ...init, tz: await geo(), exit: 'actions-direct', ip: null };
  // v109: David's desktop shows HIS clock (Africa/Lagos for David, from the server), not the runner's US zone: the browser's
  // timezone and TZ for everything the desktop starts (browser, screen server, service workers). Automation runs keep the
  // zone that matches their IP.
  const userTz = cfg.desktop ? validTz(cfg.user_tz) : null;
  if (userTz) { cfg.tz = userTz; cfg.tz_fixed = true; process.env.TZ = userTz; }
  // v93 daily exit health: report every browser exit's IP, browse nothing
  if (cfg.health_only) { const exits = await healthReport(cfg.exits); await call('exit_health', { exits }); await call('done', { success: true, summary: `exit health: ${exits.map((x) => `${x.id} ${x.ip ?? x.error}`).join(', ')}`, data: { exits } }); return; }
  // v93 exit pool: start on the exit Alienus ranked best for this site (falls back to the runner's own IP)
  const want = (cfg.exits ?? [])[0];
  const tExit = Date.now();
  // v107: a desktop starts its screen server and quick tunnel now, beside the exit and browser start (they only need the
  // X display); the screen-ready call still waits for the browser. The tunnel was 10-26 s of every launch.
  if (cfg.desktop && cfg.size === 'phone') await sizeDisplay().catch((e) => { cfg.size = 'desktop'; cfg.size_error = String(e?.message ?? e).slice(0, 120); }); // v109: the phone's screen, before the screen server starts on it
  if (cfg.desktop && cfg.takeover) { EARLY_TK = startTakeover(); EARLY_TK.catch(() => {}); }
  let exitErr = null; // v103: a picked exit that didn't come up is said, never silently swapped
  if (want && want !== 'actions-direct' && !(await useExit(want))) { cfg.exit = 'actions-direct'; exitErr = `${want === 'actions-warp' ? 'WARP' : want === 'actions-tor' ? 'Tor' : want} didn't come up; using the machine's own IP`; }
  if (cfg.exit === 'actions-direct') { cfg.ip = await ipOf('actions-direct'); await call('exit_ip', { exit: 'actions-direct', ip: cfg.ip }); }
  LEDGER = newLedger(cfg.captcha_ledger ?? []);
  if (cfg.takeover) takeoverWanted = cfg.takeover;
  cfg.t_exit_ms = Date.now() - tExit;
  await stage('exit', { exit: cfg.exit, ip: cfg.ip ?? null, ...(exitErr ? { error: exitErr } : {}) }); // v102: real launch stages
  stage('browser');
  const tB = Date.now();
  await openBrowser();
  cfg.t_browser_ms = Date.now() - tB;
  const first = cfg.resume_url || cfg.start_url;
  if (cfg.desktop && cfg.restore?.urls?.length) await restoreTabsNow(cfg.restore); // v99: a migrated / resumed desktop reopens its tabs
  else if (first) await page.goto(first, { waitUntil: 'domcontentloaded', timeout: 45000 }).catch((e) => log('goto', e.message));
  else if (cfg.desktop) await showHome(page); // v95 /screen: a neutral home page, not any task's site
  cfg.t_page_ms = Date.now() - tB - cfg.t_browser_ms;
  let last = cfg.resume_note ?? 'started', steps = 0;
  const o2 = { deadline: Date.now() + (cfg.max_minutes ?? 40) * 60_000 };
  while (Date.now() < o2.deadline && steps < (cfg.max_steps ?? 60)) {
    if (takeoverWanted) {
      const w = takeoverWanted; takeoverWanted = null;
      const t = await takeover(w.why ?? 'screen', w.mode ?? 'control');
      o2.deadline += t.minutes * 60_000;
      if (cfg.screen_only) return finish({ type: 'done', success: ['done', 'skip', 'migrated', 'idle', 'stopped', 'capped'].includes(t.outcome), /* v103: closing a desktop (Close / Close all) is a normal end too */ /* v100: a normal close or hand-over is not a failed task */ summary: t.outcome === 'failed' ? `The screen didn't open: ${String(t.error ?? 'unknown error').slice(0, 160)}` : t.outcome === 'migrated' ? `Desktop moved to a fresh machine after ${Math.round(t.minutes)} min (same tabs and sign-ins).` : t.outcome === 'skip' ? `Desktop closed by David after ${Math.round(t.minutes)} min.` : `David used the live screen (${t.outcome}, ${Math.round(t.minutes)} min).`, data: { screen: true, outcome: t.outcome } }, await observe());
      last = takeoverNote(t);
    }
    steps++;
    let o = await observe();
    if (o.captcha) {
      const h = await handleChallenge(o.captcha, o2);
      if (h.finish) return finish(h.finish, await observe());
      if (h.last === null) continue; // David asked for the screen mid-challenge
      last = h.last;
      o = await observe();
    }
    const d = noteServer(await call('think', { obs: { ...o, shot: undefined }, shot: o.shot, last, step: steps }, 150_000));
    if (d.stop) break;
    if (d.takeover) continue;
    if (d.error) { last = d.error; await sleep(5000); continue; }
    const list = d.actions ?? (d.action ? [d.action] : [{ type: 'wait', ms: 3000 }]);
    const results = [];
    let finished = false;
    for (const a of list) {
      if (a.type === 'done') { await finish(a, o); finished = true; break; }
      if (a.type === 'ask_david' && a.kind === 'captcha') { // never ask David to "solve" a click check: the challenge routine decides (caps, then Take over)
        const k = (await captchaNow()) || 'interstitial';
        const h = await handleChallenge(k, o2);
        if (h.finish) { await finish(h.finish, await observe()); finished = true; break; }
        results.push(h.last ?? 'screen handed to David');
        break;
      }
      if (a.type === 'ask_david') { const ans = await askDavid({ kind: a.kind ?? 'info', question: a.question, shot: o.shot }); results.push(ans ? `David answered: "${ans}"` : 'David did not answer in time'); if (!ans && cfg.pause_if_unanswered) { await finish({ type: 'done', success: false, waiting: true, summary: `waiting for David: ${a.question}` }, o); finished = true; } break; }
      if (a.type === 'post_approval') { // public post in David's name: the card is with David; wait for Post / Edit / Skip
        const ans = await waitAnswer(cfg.post_wait_seconds ?? 900);
        if (!ans) { await finish({ type: 'done', success: false, waiting: true, summary: 'public post waiting for David' }, o); finished = true; break; }
        results.push(ans.startsWith('post:') ? `David tapped POST: now type exactly the approved text and submit it: ${ans.slice(5)}` : ans.startsWith('edit:') ? `David EDITED the post. Type exactly this text and submit it: ${ans.slice(5)}` : 'David tapped SKIP: do not post; move on or finish.');
        break;
      }
      const before = page.url();
      let r; try { r = await act(a); } catch (e) { r = `failed: ${String(e.message ?? e).split('\n')[0].slice(0, 200)}`; }
      results.push(`${a.type}${a.id ? ' ' + a.id : ''}: ${r}`);
      if (String(r).startsWith('failed') || page.url() !== before) break;
      await sleep(rnd(150, 450));
    }
    if (finished) return;
    last = results.join(' | ').slice(0, 900);
  }
  return finish({ type: 'done', success: false, summary: 'ran out of steps/time' }, await observe());
}
async function waitAnswer(seconds) {
  const until = Date.now() + seconds * 1000;
  while (Date.now() < until) { const r = await call('answer', {}); if (r.stop) return null; if (r.answer) return r.answer; await sleep(5000); }
  return null;
}
async function askDavid(q) {
  const r = await call('ask', { kind: q.kind, question: q.question, shot: q.shot });
  if (r.error || r.stop) return null;
  return await waitAnswer(cfg.ask_wait_seconds ?? 600);
}
async function finish(a, o) {
  const st = await ctx.storageState().catch(() => null);
  await call('done', { success: !!a.success, summary: a.summary ?? '', submitted: !!a.submitted, data: a.data ?? null, waiting: !!a.waiting, dry: !!a.dry, wall: a.wall ?? null, engine: cfg?.engine,
    final_url: page.url(), shot: o?.shot ?? null, storage: st ? JSON.stringify({ cookies: st.cookies, origins: (st.origins ?? []).slice(0, 10) }) : null });
  await ctx.close().catch(() => {});
}
export const _test = { classify };
if (!process.env.BW_NO_MAIN) main().catch(async (e) => { await call('done', { success: false, summary: `worker error: ${String(e?.message ?? e).slice(0, 300)}` }).catch(() => {}); }).finally(() => process.exit(0));
