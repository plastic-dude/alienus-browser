// Alienus live screen: a Telegram Mini App. It proves who is opening it with Telegram's signed initData (checked by
// Alienus with the bot token; only David's user id gets through) and only then receives the one-time tunnel address and
// VNC password for this session. Nothing secret is in this page or its URL.
import RFB from './novnc/core/rfb.js';
import keysyms from './novnc/core/input/keysymdef.js';
import KeyTable from './novnc/core/input/keysym.js';

const tg = window.Telegram?.WebApp;
const $ = (id) => document.getElementById(id);
const params = new URLSearchParams(location.search);
const FN = /^agent(-staging)?$/.test(params.get('fn') ?? '') ? params.get('fn') : 'agent';
const API = `https://gzcszxeuwnzvdsojbuqc.supabase.co/functions/v1/${FN}`;
const ticket = new URLSearchParams(location.hash.slice(1)).get('t'); // plain-link fallback only (single use)
const haptic = (k = 'light') => { try { k === 'success' || k === 'error' ? tg?.HapticFeedback?.notificationOccurred(k) : tg?.HapticFeedback?.impactOccurred(k); } catch { /* old client */ } };
const status = (t) => { $('status').textContent = t; };
const show = (t) => { $('msg').hidden = !t; if (t) $('msg').textContent = t; };

let sess = null, rfb = null, mode = 'control', closing = false;
const auth = () => ({ initData: tg?.initData || '', ticket: ticket || '' });

async function post(route, body) {
  const r = await fetch(`${API}?route=${route}`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ ...auth(), ...body }) });
  const j = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(j.error || `error ${r.status}`);
  return j;
}

function connect() {
  if (rfb) { try { rfb.disconnect(); } catch { /* gone */ } rfb = null; }
  const pw = mode === 'watch' ? sess.view : sess.full;
  status(mode === 'watch' ? 'Watching · connecting…' : 'Connecting…');
  rfb = new RFB($('screen'), sess.wss, { credentials: { password: pw }, shared: true });
  rfb.scaleViewport = true; rfb.resizeSession = false; rfb.viewOnly = mode === 'watch'; rfb.focusOnClick = false; rfb.showDotCursor = true; rfb.qualityLevel = 6; rfb.compressionLevel = 6;
  rfb.addEventListener('connect', () => { show(''); tick(); });
  rfb.addEventListener('disconnect', (e) => { if (closing) return; status('Disconnected'); show(e.detail?.clean ? 'The screen closed.' : 'Lost the connection. Reconnecting…'); if (!e.detail?.clean) setTimeout(() => { if (!closing && Date.now() < sess.expires) connect(); }, 2500); });
  rfb.addEventListener('securityfailure', () => { show('This screen link is no longer valid.'); });
}

function tick() {
  const left = Math.max(0, sess.expires - Date.now());
  const m = Math.floor(left / 60000), s = Math.floor((left % 60000) / 1000);
  status(`${mode === 'watch' ? '👁 Watching' : '🖐 You have control'} · ${m}:${String(s).padStart(2, '0')} left`);
  if (left <= 0) { closing = true; show('Time is up (30 minutes). Alienus has the browser back.'); try { rfb?.disconnect(); } catch { /* gone */ } return; }
  if (!closing) setTimeout(tick, 1000);
}

async function done(action = 'done') {
  if (closing) return;
  closing = true; haptic('success');
  try { tg?.MainButton?.showProgress?.(); } catch { /* old client */ }
  try { await post('screen-done', { task: sess?.task, action }); } catch { /* Alienus also notices on its side */ }
  try { rfb?.disconnect(); } catch { /* gone */ }
  show('Handed back. Alienus carries on from here.');
  setTimeout(() => { try { tg?.close(); } catch { /* not in Telegram */ } }, 700);
}

function setMode(m) {
  mode = m; haptic('medium');
  const label = mode === 'watch' ? '🖐 Take control' : '👁 Watch only';
  $('modeBtn').textContent = label;
  try { if (tg?.SecondaryButton) tg.SecondaryButton.setText(label); } catch { /* old client */ }
  post('screen-mode', { task: sess.task, mode }).catch(() => {});
  connect(); // the server enforces it: watch mode uses x11vnc's view-only password
}

// ---- on-screen keyboard: a hidden input takes the phone's keyboard; keys go to the remote browser ----
const kb = $('kb');
const send = (sym, code) => { if (rfb && mode !== 'watch') rfb.sendKey(sym, code); };
const sendChar = (ch) => { const sym = keysyms.lookup(ch.codePointAt(0)); if (sym) send(sym); };
const SPECIAL = { Backspace: KeyTable.XK_BackSpace, Enter: KeyTable.XK_Return, Tab: KeyTable.XK_Tab, Escape: KeyTable.XK_Escape, ArrowLeft: KeyTable.XK_Left, ArrowRight: KeyTable.XK_Right, ArrowUp: KeyTable.XK_Up, ArrowDown: KeyTable.XK_Down, Delete: KeyTable.XK_Delete };
const SENTINEL = '__';
const resetKb = () => { kb.value = SENTINEL; kb.setSelectionRange(SENTINEL.length, SENTINEL.length); };
kb.addEventListener('keydown', (e) => { if (SPECIAL[e.key]) { e.preventDefault(); send(SPECIAL[e.key]); haptic(); resetKb(); } });
kb.addEventListener('beforeinput', (e) => {
  if (e.inputType === 'deleteContentBackward') { e.preventDefault(); send(KeyTable.XK_BackSpace); }
  else if (e.inputType === 'insertLineBreak') { e.preventDefault(); send(KeyTable.XK_Return); }
});
kb.addEventListener('input', () => { const v = kb.value; if (v.startsWith(SENTINEL)) for (const ch of v.slice(SENTINEL.length)) sendChar(ch); else if (v.length < SENTINEL.length) send(KeyTable.XK_BackSpace); resetKb(); });
$('kbBtn').addEventListener('click', () => { haptic(); resetKb(); kb.focus({ preventScroll: true }); });
$('modeBtn').addEventListener('click', () => setMode(mode === 'watch' ? 'control' : 'watch'));
$('doneBtn').addEventListener('click', () => done());
$('screen').addEventListener('touchstart', () => haptic(), { passive: true });

async function start() {
  if (tg) {
    tg.ready(); tg.expand();
    try { tg.requestFullscreen?.(); } catch { /* older clients: expand() is enough */ }
    try { tg.disableVerticalSwipes?.(); } catch { /* older clients */ }
    try { tg.enableClosingConfirmation?.(); } catch { /* older clients */ }
    try { tg.setHeaderColor?.('#000000'); tg.setBackgroundColor?.('#000000'); } catch { /* older clients */ }
  }
  if (!tg?.initData && !ticket) { show('Open this from the Take over button in your Alienus chat.'); return; }
  // v92: the button can arrive before the browser is up: keep asking while Alienus says it is booting (about a minute),
  // and ride out a brief network blip. Gives up after 4 minutes with a plain message.
  const t0 = Date.now();
  for (let i = 0; ; i++) {
    try {
      sess = await post('screen-auth', { task: params.get('task') || '' });
      if (!sess?.booting) break;
      status('Starting the browser…'); show(`Alienus is starting the browser${i > 3 ? ' (cloud machines take about a minute)' : ''}. This connects by itself.`);
      await new Promise((r) => setTimeout(r, Math.min(Number(sess.retry_ms) || 3000, 8000)));
    } catch (e) {
      const transient = /failed to fetch|network|load failed|error 5\d\d/i.test(String(e.message));
      if (!transient || Date.now() - t0 > 240000) { haptic('error'); show(`Can't open the screen: ${e.message}`); return; }
      await new Promise((r) => setTimeout(r, 3000));
    }
    if (Date.now() - t0 > 240000) { haptic('error'); show('The browser did not come up in 4 minutes. Close this and tap Take over again, or send /screen.'); return; }
  }
  show('');
  sess.expires = Date.parse(sess.expires_at);
  mode = sess.mode === 'watch' ? 'watch' : 'control';
  // Telegram's own buttons where the client has them; the on-page bar otherwise
  let nativeMain = false, nativeSecond = false;
  try { if (tg?.MainButton && tg.isVersionAtLeast?.('6.0')) { tg.MainButton.setParams({ text: 'Done, hand back', is_visible: true, is_active: true }); tg.MainButton.onClick(() => done()); nativeMain = true; } } catch { /* old client */ }
  try { if (tg?.SecondaryButton && tg.isVersionAtLeast?.('7.10')) { tg.SecondaryButton.setParams({ text: mode === 'watch' ? '🖐 Take control' : '👁 Watch only', is_visible: true, position: 'left' }); tg.SecondaryButton.onClick(() => setMode(mode === 'watch' ? 'control' : 'watch')); nativeSecond = true; } } catch { /* old client */ }
  $('doneBtn').hidden = nativeMain; $('modeBtn').hidden = nativeSecond; $('modeBtn').textContent = mode === 'watch' ? '🖐 Take control' : '👁 Watch only';
  connect();
}
start();
