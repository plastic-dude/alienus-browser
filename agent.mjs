// Alienus browser agent: one isolated browser per GitHub Actions run (own VM, own profile, own cookies).
// The brain stays on Alienus's server: every step this worker sends what it sees (page elements, text, a screenshot) to
// ?route=bw&op=think, signed with the task's one-time HMAC token, and does exactly the one action it gets back.
// Nothing private is in this public repo or its logs: the job input is AES-256-GCM ciphertext holding only the task id,
// its token and the callback URL; logins, cookies and files are fetched over TLS from Alienus at start and never printed.
import crypto from 'node:crypto';
import fs from 'node:fs';
import { chromium } from 'patchright';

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

// ---------- browser with a realistic, persistent profile ----------
let ctx, page, tabs = [], cfg;
async function geo() {
  try { const j = await (await fetch('http://ip-api.com/json/?fields=timezone,countryCode', { signal: AbortSignal.timeout(5000) })).json(); return j.timezone || 'America/New_York'; }
  catch { return 'America/New_York'; }
}
async function openBrowser(fresh = false) {
  if (ctx) await ctx.close().catch(() => {});
  const dir = `/tmp/bw-profile-${process.pid}-${fresh ? Date.now() : 'main'}`;
  const pu = process.env.BW_LOCAL_PROXY ? (process.env.HTTPS_PROXY || process.env.https_proxy) : ''; // local tests behind a proxy only
  const proxy = pu ? (() => { const u = new URL(pu); return { server: `${u.protocol}//${u.host}`, username: decodeURIComponent(u.username), password: decodeURIComponent(u.password) }; })() : undefined;
  ctx = await chromium.launchPersistentContext(dir, { proxy,
    headless: false, viewport: null, // a real window size (xvfb screen), no headless tells
    args: ['--window-size=1440,900', '--lang=en-US', '--disable-dev-shm-usage'],
    locale: 'en-US', timezoneId: cfg.tz, acceptDownloads: true, permissions: [],
  });
  ctx.setDefaultTimeout(20_000);
  if (cfg.storage && !fresh) {
    try { const st = JSON.parse(cfg.storage); if (st.cookies?.length) await ctx.addCookies(st.cookies.filter((c) => c.name && c.domain)); cfg.origins = st.origins ?? []; } catch { /* bad session */ }
  }
  page = ctx.pages()[0] ?? await ctx.newPage();
  tabs = [page];
  ctx.on('page', (p) => { tabs.push(p); });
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

// An unsolved captcha right now: a widget whose response field is still empty, or a blocking interstitial.
const WIDGET_JS = () => {
  const f = (sel) => [...document.querySelectorAll(sel)];
  const empty = (sel) => { const els = f(sel); return els.length ? els.some((e) => !e.value) : null; };
  const t = empty('[name="cf-turnstile-response"]'), g = empty('textarea[name="g-recaptcha-response"]'), h = empty('textarea[name="h-captcha-response"], [name="h-captcha-response"]');
  return { t, g, h };
};
async function captchaNow(title = '', text = '') {
  const w = await page.evaluate(WIDGET_JS).catch(() => ({}));
  if (w.t) return 'turnstile'; if (w.g) return 'recaptcha'; if (w.h) return 'hcaptcha';
  if (w.t === false || w.g === false || w.h === false) return null; // widgets present and solved
  const k = captchaKind(page.frames().map((f) => f.url()));
  if (k === 'arkose') return k;
  if (/just a moment|checking your browser|verify you are human|attention required|are you a robot/i.test(title + ' ' + text.slice(0, 400))) return k || 'interstitial';
  return null;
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
  const shot = (await page.screenshot({ type: 'jpeg', quality: 55, timeout: 15000 }).catch(() => null))?.toString('base64') ?? null;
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
  return (buf ?? await page.screenshot({ type: 'jpeg', quality: 60 })).toString('base64');
}
/** Returns 'solved' | 'gave_up'. Logs every attempt with Alienus (op captcha_log). */
async function beatCaptcha(kind) {
  const started = Date.now(), budget = (cfg.captchaSeconds ?? 300) * 1000;
  const tried = [];
  const logIt = (strategy, ok, note = '') => { tried.push(strategy); return call('captcha_log', { kind, strategy, ok, note: String(note).slice(0, 200), url: page.url() }); };
  let round = 0;
  while (Date.now() - started < budget) {
    round++;
    // Alienus's brain sends the tactics that keep failing on this site (captcha_skip); skipped in the first 2 rounds only
    const skip = new Set(round <= 2 ? (cfg.captcha_skip ?? []) : []);
    // 1. many checks pass on their own with a real-looking browser: wait, move the mouse a little
    await moveTo(rnd(200, 1000), rnd(150, 700)); await sleep(rnd(2500, 5000));
    if (await solved(kind)) { await logIt('wait', true); return 'solved'; }
    // 2. the checkbox
    if ((kind === 'turnstile' || kind === 'interstitial') && !skip.has('checkbox')) { if (await clickInFrame(/challenges\.cloudflare\.com/, 'input[type=checkbox], label, body')) { await sleep(rnd(4000, 7000)); if (await solved(kind)) { await logIt('checkbox', true); return 'solved'; } await logIt('checkbox', false); } }
    if (kind.startsWith('recaptcha') && !skip.has('checkbox')) { if (await clickInFrame(/recaptcha\/(api2|enterprise)\/anchor/, '#recaptcha-anchor')) { await sleep(rnd(2500, 4500)); if (await solved(kind)) { await logIt('checkbox', true); return 'solved'; } await logIt('checkbox', false); } }
    if (kind === 'hcaptcha' && !skip.has('checkbox')) { if (await clickInFrame(/hcaptcha\.com.*(checkbox|frame=checkbox)/, '#checkbox')) { await sleep(rnd(3000, 5000)); if (await solved(kind)) { await logIt('checkbox', true); return 'solved'; } await logIt('checkbox', false); } }
    // 3. reCAPTCHA audio challenge: Alienus transcribes the clip (Whisper) and we type it
    if (kind.startsWith('recaptcha') && !tried.includes('audio-blocked') && !skip.has('audio')) {
      const bf = await frameOf(/recaptcha\/(api2|enterprise)\/bframe/);
      if (bf) {
        try {
          await bf.locator('#recaptcha-audio-button').click({ timeout: 4000 }); await sleep(rnd(1500, 3000));
          if (await bf.locator('.rc-doscaptcha-header').count()) { await logIt('audio-blocked', false, 'audio refused for this IP'); tried.push('audio-blocked'); }
          else {
            const src = await bf.locator('#audio-source').getAttribute('src', { timeout: 6000 });
            const mp3 = Buffer.from(await (await fetch(src)).arrayBuffer()).toString('base64');
            const t = await call('transcribe', { mp3 });
            if (t.text) { await humanType(bf.locator('#audio-response'), t.text.toLowerCase().replace(/[^a-z0-9 ]/g, '').trim()); await sleep(400); await bf.locator('#recaptcha-verify-button').click(); await sleep(3000); }
            const ok = await solved(kind); await logIt('audio', ok, t.text ? '' : 'no transcript'); if (ok) return 'solved';
          }
        } catch (e) { await logIt('audio', false, e.message); }
      }
    }
    // 4. vision: Gemini looks at the challenge and says where to click / drag / what to type
    const re = kind.startsWith('recaptcha') ? /recaptcha\/(api2|enterprise)\/bframe/ : kind === 'hcaptcha' ? /hcaptcha\.com.*challenge/ : kind === 'turnstile' ? /challenges\.cloudflare\.com/ : null;
    const f = re ? await frameOf(re) : null; const fe = f ? await f.frameElement().catch(() => null) : null; const box = fe ? await fe.boundingBox() : { x: 0, y: 0, width: 1440, height: 900 };
    if (box && !skip.has('vision')) {
      const v = await call('captcha_vision', { kind, round, shot: await shotOf(re), size: [Math.round(box.width), Math.round(box.height)] });
      if (v.clicks?.length || v.drag || v.text) {
        for (const [x, y] of (v.clicks ?? []).slice(0, 16)) { await humanClickAt(box.x + x * box.width / 1000, box.y + y * box.height / 1000); await sleep(rnd(250, 600)); }
        if (v.drag) { const [a, b2] = [v.drag.from, v.drag.to]; await moveTo(box.x + a[0] * box.width / 1000, box.y + a[1] * box.height / 1000); await page.mouse.down();
          const steps = 25; for (let i = 1; i <= steps; i++) { await page.mouse.move(box.x + (a[0] + (b2[0] - a[0]) * i / steps) * box.width / 1000 + rnd(-1, 1), box.y + (a[1] + (b2[1] - a[1]) * i / steps) * box.height / 1000 + rnd(-1, 1)); await sleep(rnd(15, 40)); } await page.mouse.up(); }
        if (v.text && v.text_at) { await humanClickAt(box.x + v.text_at[0] * box.width / 1000, box.y + v.text_at[1] * box.height / 1000); for (const ch of v.text) { await page.keyboard.type(ch); await sleep(rnd(50, 130)); } }
        if (v.then_click) await humanClickAt(box.x + v.then_click[0] * box.width / 1000, box.y + v.then_click[1] * box.height / 1000);
        await sleep(rnd(3000, 5000));
        const ok = await solved(kind); await logIt('vision', ok, v.note); if (ok) return 'solved';
      } else await logIt('vision', false, v.note || 'no plan');
    }
    // 5. reload the page, then on later rounds start again with a fresh profile
    if (round % 2 === 1) { await page.reload({ waitUntil: 'domcontentloaded' }).catch(() => {}); await logIt('reload', false); }
    else { const u = page.url(); await openBrowser(true); await page.goto(u, { waitUntil: 'domcontentloaded' }).catch(() => {}); await logIt('fresh-profile', false); }
    const k2 = (await observe()).captcha; if (!k2) { await logIt('after-reset', true); return 'solved'; } kind = k2;
  }
  return 'gave_up';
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
async function main() {
  const init = await call('init', {});
  if (init.stop || init.error) return;
  cfg = { ...init, tz: await geo() };
  await openBrowser();
  if (cfg.start_url) await page.goto(cfg.start_url, { waitUntil: 'domcontentloaded', timeout: 45000 }).catch((e) => log('goto', e.message));
  let last = cfg.resume_note ?? 'started', steps = 0;
  const deadline = Date.now() + (cfg.max_minutes ?? 40) * 60_000;
  while (Date.now() < deadline && steps < (cfg.max_steps ?? 60)) {
    steps++;
    let o = await observe();
    if (o.captcha) {
      const r = await beatCaptcha(o.captcha);
      if (r !== 'solved') {
        const ans = await askDavid({ kind: 'captcha', question: `A ${o.captcha} check I couldn't get past in ~5 minutes on ${page.url().slice(0, 120)}. Reply with the answer if it's a text/picture one, or "skip".`, shot: await shotOf(null) });
        if (!ans || /^skip$/i.test(ans)) { last = 'captcha unsolved; David skipped or did not answer'; }
        else { last = `David answered the captcha: "${ans}" (type it where the challenge asks)`; }
      } else last = 'captcha passed';
      o = await observe();
    }
    const d = await call('think', { obs: { ...o, shot: undefined }, shot: o.shot, last, step: steps }, 150_000);
    if (d.stop) break;
    if (d.error) { last = d.error; await sleep(5000); continue; }
    const list = d.actions ?? (d.action ? [d.action] : [{ type: 'wait', ms: 3000 }]);
    const results = [];
    let finished = false;
    for (const a of list) {
      if (a.type === 'done') { await finish(a, o); finished = true; break; }
      if (a.type === 'ask_david' && a.kind === 'captcha') { // never ask before trying: run the strategies on whatever is there
        const k = (await captchaNow()) || captchaKind(page.frames().map((f) => f.url())) || 'turnstile';
        if ((await beatCaptcha(k)) === 'solved') { results.push('captcha passed by itself (no need to ask David)'); break; }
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
  await call('done', { success: !!a.success, summary: a.summary ?? '', submitted: !!a.submitted, data: a.data ?? null, waiting: !!a.waiting, dry: !!a.dry,
    final_url: page.url(), shot: o?.shot ?? null, storage: st ? JSON.stringify({ cookies: st.cookies, origins: (st.origins ?? []).slice(0, 10) }) : null });
  await ctx.close().catch(() => {});
}
main().catch(async (e) => { await call('done', { success: false, summary: `worker error: ${String(e?.message ?? e).slice(0, 300)}` }).catch(() => {}); }).finally(() => process.exit(0));
