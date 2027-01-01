// Alienus live screen: a Telegram Mini App. It proves who is opening it with Telegram's signed initData (checked by
// Alienus with the bot token; only David's user id gets through) and only then receives the one-time tunnel address and
// VNC password for this session. Nothing secret is in this page or its URL.
import RFB from './novnc/core/rfb.js';
import keysyms from './novnc/core/input/keysymdef.js';
import KeyTable from './novnc/core/input/keysym.js';
import { Gestures, baseSize, clampPan } from './touch.js';

const tg = window.Telegram?.WebApp;
const $ = (id) => document.getElementById(id);
const params = new URLSearchParams(location.search);
const FN = /^agent(-staging)?$/.test(params.get('fn') ?? '') ? params.get('fn') : 'agent';
const API = `https://gzcszxeuwnzvdsojbuqc.supabase.co/functions/v1/${FN}`;
const ticket = new URLSearchParams(location.hash.slice(1)).get('t'); // plain-link fallback only (single use)
const haptic = (k = 'light') => { try { k === 'success' || k === 'error' ? tg?.HapticFeedback?.notificationOccurred(k) : tg?.HapticFeedback?.impactOccurred(k); } catch { /* old client */ } };
const status = (t) => { $('status').textContent = t; };
const show = (t) => { $('msg').hidden = !t; if (t) $('msg').textContent = t; };

let sess = null, rfb = null, mode = 'control', closing = false, switching = false, connectedWith = null;
// v92 view + pointer prefs (remembered on this phone, and in Telegram's cloud storage when available)
const pref = { get: (k, d) => { try { return localStorage.getItem('alienus.' + k) ?? d; } catch { return d; } },
  set: (k, v) => { try { localStorage.setItem('alienus.' + k, v); } catch { /* private mode */ } try { tg?.CloudStorage?.setItem?.('alienus_' + k, v); } catch { /* old client */ } } };
let pointer = pref.get('pointer', 'touch') === 'cursor' ? 'cursor' : 'touch';
let fit = pref.get('fit', 'fit') === 'fill' ? 'fill' : 'fit';
const view = { z: 1, x: 0, y: 0 };
const cur = { fx: 720, fy: 450 }; // trackpad cursor, in remote screen pixels
const auth = () => ({ initData: tg?.initData || '', ticket: ticket || '' });

async function post(route, body) {
  const r = await fetch(`${API}?route=${route}`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ ...auth(), ...body }) });
  const j = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(j.error || `error ${r.status}`);
  return j;
}

function connect() {
  if (rfb) { try { rfb.disconnect(); } catch { /* gone */ } rfb = null; }
  // v92: one connection with the full password whenever we have it; Watch only is then a local switch (no reconnect)
  connectedWith = sess.full ? 'full' : 'view';
  const pw = sess.full || sess.view;
  status(mode === 'watch' ? 'Watching · connecting…' : 'Connecting…');
  rfb = new RFB($('screen'), sess.wss, { credentials: { password: pw }, shared: true });
  rfb.scaleViewport = true; rfb.resizeSession = false; rfb.viewOnly = mode === 'watch'; rfb.focusOnClick = false; try { rfb._canvas.tabIndex = -1; rfb._canvas.setAttribute('inputmode', 'none'); } catch { /* older noVNC */ } rfb.showDotCursor = pointer !== 'cursor'; rfb.qualityLevel = 6; rfb.compressionLevel = 6;
  rfb.addEventListener('connect', () => { switching = false; show(''); tick(); layout(); waitFb(); });
  rfb.addEventListener('disconnect', (e) => { if (closing || switching) return; status('Disconnected'); show(e.detail?.clean ? 'The screen closed.' : 'Lost the connection. Reconnecting…'); if (!e.detail?.clean) setTimeout(() => { if (!closing && Date.now() < sess.expires) connect(); }, 2500); });
  rfb.addEventListener('securityfailure', () => { show('This screen link is no longer valid.'); });
}

let tickTimer = null;
function tick() {
  clearTimeout(tickTimer);
  const left = Math.max(0, sess.expires - Date.now());
  const m = Math.floor(left / 60000), s = Math.floor((left % 60000) / 1000);
  status(`${mode === 'watch' ? '👁 Watching' : '🖐 You have control'} · ${m}:${String(s).padStart(2, '0')} left`);
  if (left <= 0) { closing = true; show('Time is up (30 minutes). Alienus has the browser back.'); try { rfb?.disconnect(); } catch { /* gone */ } return; }
  if (!closing) tickTimer = setTimeout(tick, 1000);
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

/** v92: Watch only <-> control IN PLACE. The session stays open; with the full password it is a local switch. */
async function setMode(m) {
  if (m === mode || !sess) return;
  const prev = mode; mode = m; haptic('medium');
  labelMode();
  if (mode === 'watch') { if (rfb) rfb.viewOnly = true; hideKb(); }
  else if (connectedWith === 'full') { if (rfb) rfb.viewOnly = false; }
  else { // opened in watch mode: fetch the control password once, then reconnect quietly
    try { await post('screen-mode', { task: sess.task, mode: 'control' }); const s2 = await post('screen-auth', { task: sess.task }); if (!s2.full) throw new Error('no control on this link'); sess.full = s2.full; }
    catch (e) { mode = prev; labelMode(); show(''); status(`Couldn't take control: ${e.message}`); setTimeout(tick, 2500); return; }
    switching = true; connect(); return;
  }
  post('screen-mode', { task: sess.task, mode }).catch(() => {});
  tick();
}
function labelMode() {
  const label = mode === 'watch' ? '🖐 Take control' : '👁 Watch only';
  $('modeBtn').textContent = label;
  try { if (tg?.SecondaryButton) tg.SecondaryButton.setText(label); } catch { /* old client */ }
  $('kbBtn').disabled = mode === 'watch'; $('kbBtn').style.opacity = mode === 'watch' ? '.45' : ''; // nothing to type while watching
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
// v92.2: the Keyboard button toggles. iOS inside Telegram ignored a plain blur() (David's real iPhone, 2027-01-01), so
// hiding uses every mechanism at once: Telegram's own WebApp.hideKeyboard() (Bot API 9.1+), then readOnly + blur, blur
// of whatever is focused, focus moved to a non-input sink, and a one-frame display:none of the input. The button's state
// follows the REAL keyboard (visualViewport shrink), not our guess, so it stays right if iOS brings the keyboard back.
const sink = $('kbSink');
let wantKb = false, guardUntil = 0, vvBase = 0, vvW = 0, reHid = 0;
const kbOpen = () => document.activeElement === kb;
function vvShrink() { // how much shorter the visible area is than the tallest we've seen at this width
  const vv = window.visualViewport; if (!vv) return 0;
  if (Math.abs(vv.width - vvW) > 40) { vvW = vv.width; vvBase = 0; } // rotated: learn the full height again
  vvBase = Math.max(vvBase, vv.height);
  return Math.max(0, vvBase - vv.height);
}
// keyboard really on screen: the visual viewport shrank by more than a toolbar; without visualViewport, fall back to focus
const kbShown = () => window.visualViewport ? vvShrink() > 120 : kbOpen();
const kbLabel = () => { const on = kbShown(); $('kbBtn').classList.toggle('on', on); $('kbBtn').setAttribute('aria-pressed', String(on)); $('kbBtn').textContent = on ? '⌨️ Hide keyboard' : '⌨️ Keyboard'; };
const tgHideKb = () => { try { if (tg?.hideKeyboard && tg.isVersionAtLeast?.('9.1')) { tg.hideKeyboard(); return true; } } catch { /* old client */ } return false; };
function hideKb() {
  wantKb = false; guardUntil = Date.now() + 1500;
  tgHideKb();                                                   // 1. Telegram's native call (iOS/Android clients 9.1+)
  kb.readOnly = true; kb.blur();                                // 2a. a read-only field can't hold the keyboard
  try { document.activeElement?.blur?.(); } catch { /* none */ } // 2b. whatever else has focus
  try { rfb?.blur(); } catch { /* not connected */ }            //     noVNC's canvas (it has no text input of its own)
  try { sink.focus({ preventScroll: true }); } catch { /* old engine */ } // 2c. focus parks on a non-input element
  kb.style.display = 'none';                                    // 2d. a removed field drops the keyboard on iOS
  requestAnimationFrame(() => setTimeout(() => { kb.style.display = ''; kbLabel(); }, 60));
  kbLabel(); setTimeout(kbLabel, 350); setTimeout(kbLabel, 800);
}
function showKb() {
  if (mode === 'watch') return;
  wantKb = true; reHid = 0;
  kb.style.display = ''; kb.readOnly = false; resetKb();
  kb.focus({ preventScroll: true }); // inside the tap's own handler, or iOS won't raise the keyboard
  setTimeout(kbLabel, 350); setTimeout(kbLabel, 800);
}
// nothing may take the keyboard back unless David asked for it: not iOS re-focusing the field, not the canvas, not noVNC
document.addEventListener('focusin', (e) => {
  const t = e.target;
  if (wantKb && t === kb) return;
  if (t === kb || /^(INPUT|TEXTAREA|SELECT)$/.test(t?.tagName ?? '') || t?.isContentEditable || (Date.now() < guardUntil && t !== sink)) {
    try { t.blur?.(); } catch { /* gone */ } kb.readOnly = true; if (Date.now() < guardUntil) tgHideKb(); kbLabel();
  }
}, true);
kb.addEventListener('focus', kbLabel); kb.addEventListener('blur', () => setTimeout(kbLabel, 0));
$('kbBtn').addEventListener('pointerdown', (e) => e.preventDefault()); // keep focus where it is until the click decides
$('kbBtn').addEventListener('click', () => { haptic(); if (kbShown() || kbOpen() || wantKb) hideKb(); else showKb(); });
// the real keyboard drives the button; if iOS re-opens it when nobody asked, put it away again (at most twice in a row)
function kbSync() {
  const shown = kbShown();
  if (shown && !wantKb && !kbOpen() && reHid < 2) { reHid++; hideKb(); return; }
  if (!shown && !wantKb) reHid = 0;
  if (!shown && wantKb && !kbOpen()) wantKb = false; // dismissed with iOS's own "done"/swipe
  kbLabel();
}
window.visualViewport?.addEventListener('resize', kbSync);
try { tg?.onEvent?.('viewportChanged', kbSync); } catch { /* old client */ }
document.addEventListener('touchstart', (e) => {
  if (!(kbShown() || kbOpen()) || e.target.closest?.('#bar')) return;
  const t = e.touches[0], c = canvasRect();
  const onScreen = c && t.clientX >= c.left && t.clientX <= c.right && t.clientY >= c.top && t.clientY <= c.bottom && e.target.closest?.('#wrap');
  if (!onScreen) { e.preventDefault(); e.stopPropagation(); hideKb(); }
}, { capture: true, passive: false });
kb.readOnly = true; kbLabel();

// ---- v92 view: fit width / fill height, pinch-zoom and pan; toolbar-aware layout that follows the iOS keyboard ----
const wrap = $('wrap'), scr = $('screen'), cursorEl = $('cursor');
const fbSize = () => ({ w: rfb?._fbWidth || 1440, h: rfb?._fbHeight || 900 });
const canvasRect = () => rfb?._canvas?.getBoundingClientRect?.() ?? null;
function layout() {
  const vv = window.visualViewport;
  const kbInset = vv ? Math.max(0, window.innerHeight - vv.height - vv.offsetTop) : 0;
  $('bar').style.bottom = `calc(8px + ${kbInset ? kbInset + 'px' : 'env(safe-area-inset-bottom)'})`;
  const top = $('status').getBoundingClientRect().bottom + 6;
  const barTop = $('bar').getBoundingClientRect().top;
  // landscape: the screen gets the whole height; the status pill and the buttons float over it (semi-transparent)
  const land = window.innerWidth > window.innerHeight * 1.15 && !kbInset;
  document.body.classList.toggle('land', land);
  document.documentElement.style.setProperty('--top', land ? '0px' : `${Math.round(top)}px`);
  document.documentElement.style.setProperty('--bot', land ? '0px' : `${Math.max(0, Math.round(window.innerHeight - barTop + 6))}px`);
  applyView();
}
function applyView(keep) {
  const bw = wrap.clientWidth, bh = wrap.clientHeight, fb = fbSize();
  const b = baseSize(fb.w, fb.h, bw, bh, fit);
  const w = b.w * view.z, h = b.h * view.z;
  if (keep) { view.x = keep.cx - keep.fx * w; view.y = keep.cy - keep.fy * h; }
  const p = clampPan(view.x, view.y, w, h, bw, bh); view.x = p.x; view.y = p.y;
  scr.style.width = `${w}px`; scr.style.height = `${h}px`; scr.style.transform = `translate(${p.x}px, ${p.y}px)`;
  drawCursor();
}
function zoomBy(f, cx, cy) {
  const r = wrap.getBoundingClientRect(), bw = wrap.clientWidth, bh = wrap.clientHeight, fb = fbSize();
  const b = baseSize(fb.w, fb.h, bw, bh, fit), w = b.w * view.z, h = b.h * view.z;
  const lx = cx - r.left, ly = cy - r.top;
  const keep = { cx: lx, cy: ly, fx: (lx - view.x) / w, fy: (ly - view.y) / h };
  view.z = Math.min(4, Math.max(1, view.z * f));
  applyView(keep);
}
function waitFb(n = 0) { if (rfb?._fbWidth || n > 40) { applyView(); return; } setTimeout(() => waitFb(n + 1), 250); }
window.addEventListener('resize', () => { layout(); rotateHint(); });
window.visualViewport?.addEventListener('resize', layout);
window.visualViewport?.addEventListener('scroll', layout);
try { tg?.onEvent?.('viewportChanged', layout); tg?.onEvent?.('safeAreaChanged', layout); tg?.onEvent?.('contentSafeAreaChanged', layout); } catch { /* old client */ }
const fitLabel = () => { $('fitBtn').textContent = fit === 'fit' ? '⤢ Fill' : '⤡ Fit width'; };
$('fitBtn').addEventListener('click', () => { haptic(); fit = fit === 'fit' ? 'fill' : 'fit'; pref.set('fit', fit); view.z = 1; view.x = view.y = 1e9; fitLabel(); applyView(); if (fit === 'fill') { const bw = wrap.clientWidth, fb = fbSize(), b = baseSize(fb.w, fb.h, bw, wrap.clientHeight, fit); view.x = (bw - b.w) / 2; applyView(); } });
let hinted = false;
function rotateHint() {
  const portrait = window.innerHeight > window.innerWidth * 1.15;
  if (!portrait) { $('hint').hidden = true; return; }
  if (hinted || !sess) return;
  hinted = true; $('hint').hidden = false; setTimeout(() => { $('hint').hidden = true; }, 5000);
}
$('hint').addEventListener('click', () => { $('hint').hidden = true; });

// ---- v92 pointer: direct touch (default) or trackpad cursor; gestures in touch.js ----
function toEl(x, y) { const c = canvasRect(); return c ? { x: Math.max(0, Math.min(c.width - 1, x - c.left)), y: Math.max(0, Math.min(c.height - 1, y - c.top)) } : null; }
function curClient() { const c = canvasRect(), fb = fbSize(); if (!c) return { x: 0, y: 0 }; return { x: c.left + cur.fx * c.width / fb.w, y: c.top + cur.fy * c.height / fb.h }; }
function drawCursor() {
  cursorEl.classList.toggle('on', pointer === 'cursor' && !!rfb);
  if (pointer !== 'cursor') return;
  const p = curClient(), r = wrap.getBoundingClientRect();
  cursorEl.style.transform = `translate(${p.x - r.left - 3}px, ${p.y - r.top - 2}px)`;
}
function keepCursorInView() { // zoomed in: the view follows the cursor
  const p = curClient(), r = wrap.getBoundingClientRect(), m = 30;
  let dx = 0, dy = 0;
  if (p.x < r.left + m) dx = r.left + m - p.x; else if (p.x > r.right - m) dx = r.right - m - p.x;
  if (p.y < r.top + m) dy = r.top + m - p.y; else if (p.y > r.bottom - m) dy = r.bottom - m - p.y;
  if (dx || dy) { view.x += dx; view.y += dy; applyView(); }
}
const gestures = new Gestures({
  mode: pointer,
  at: () => curClient(),
  canPan: () => { const fb = fbSize(), b = baseSize(fb.w, fb.h, wrap.clientWidth, wrap.clientHeight, fit); return b.w * view.z > wrap.clientWidth + 1 || b.h * view.z > wrap.clientHeight + 1; },
  emit: (a) => {
    if (a.type === 'zoom') return zoomBy(a.factor, a.cx, a.cy);
    if (a.type === 'pan') { view.x += a.dx; view.y += a.dy; return applyView(); }
    if (a.type === 'cursor') { const c = canvasRect(), fb = fbSize(); if (!c) return; cur.fx = Math.max(0, Math.min(fb.w - 1, cur.fx + a.dx * fb.w / c.width)); cur.fy = Math.max(0, Math.min(fb.h - 1, cur.fy + a.dy * fb.h / c.height)); drawCursor(); keepCursorInView(); const p = toEl(...Object.values(curClient())); if (p && rfb && mode !== 'watch' && !gestures.g?.dragging) rfb._handleMouseMove(p.x, p.y); return; }
    if (!rfb || mode === 'watch') return;
    const p = toEl(a.x, a.y); if (!p) return;
    if (a.type === 'move') rfb._handleMouseMove(p.x, p.y);
    else if (a.type === 'button') { rfb._handleMouseButton(p.x, p.y, a.down, a.mask); if (a.down) haptic(); }
    else if (a.type === 'wheel') { const m = a.dy > 0 ? 1 << 4 : 1 << 3; rfb._handleMouseButton(p.x, p.y, true, m); rfb._handleMouseButton(p.x, p.y, false, m); }
  },
});
const pts = (e) => [...e.changedTouches].map((t) => ({ id: t.identifier, x: t.clientX, y: t.clientY }));
// Our gestures own every touch on the screen (noVNC's own touch handling never sees them; mouse/trackpad still go to noVNC)
wrap.addEventListener('touchstart', (e) => { e.preventDefault(); e.stopPropagation(); gestures.start(pts(e)); }, { capture: true, passive: false });
wrap.addEventListener('touchmove', (e) => { e.preventDefault(); e.stopPropagation(); gestures.move(pts(e)); }, { capture: true, passive: false });
wrap.addEventListener('touchend', (e) => { e.preventDefault(); e.stopPropagation(); gestures.end(pts(e)); }, { capture: true, passive: false });
wrap.addEventListener('touchcancel', (e) => { e.stopPropagation(); gestures.end(pts(e)); }, { capture: true, passive: false });
const ptrLabel = () => { $('ptrBtn').textContent = pointer === 'cursor' ? '🖱 Cursor' : '👆 Touch'; $('ptrBtn').classList.toggle('on', pointer === 'cursor'); $('ptrBtn').setAttribute('aria-pressed', String(pointer === 'cursor')); };
$('ptrBtn').addEventListener('click', () => {
  haptic(); pointer = pointer === 'cursor' ? 'touch' : 'cursor'; pref.set('pointer', pointer); gestures.setMode(pointer); ptrLabel();
  if (rfb) rfb.showDotCursor = pointer !== 'cursor';
  if (pointer === 'cursor') { const r = wrap.getBoundingClientRect(), c = canvasRect(), fb = fbSize(); if (c) { cur.fx = ((r.left + r.right) / 2 - c.left) * fb.w / c.width; cur.fy = ((r.top + r.bottom) / 2 - c.top) * fb.h / c.height; cur.fx = Math.max(0, Math.min(fb.w - 1, cur.fx)); cur.fy = Math.max(0, Math.min(fb.h - 1, cur.fy)); } }
  drawCursor();
});
ptrLabel(); fitLabel();
try { tg?.CloudStorage?.getItems?.(['alienus_pointer', 'alienus_fit'], (err, v) => { if (err || !v) return;
  if (v.alienus_pointer && v.alienus_pointer !== pointer && pref.get('pointer', null) === null) { pointer = v.alienus_pointer === 'cursor' ? 'cursor' : 'touch'; gestures.setMode(pointer); ptrLabel(); drawCursor(); }
  if (v.alienus_fit && v.alienus_fit !== fit && pref.get('fit', null) === null) { fit = v.alienus_fit === 'fill' ? 'fill' : 'fit'; fitLabel(); applyView(); } }); } catch { /* old client */ }
$('modeBtn').addEventListener('click', () => setMode(mode === 'watch' ? 'control' : 'watch'));
$('doneBtn').addEventListener('click', () => done());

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
  $('doneBtn').hidden = nativeMain; $('modeBtn').hidden = nativeSecond; labelMode();
  layout(); rotateHint();
  connect();
}
start();
