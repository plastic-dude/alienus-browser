// Alienus desktop: a Telegram Mini App. v95: screen first (the remote screen owns the viewport), Telegram's own header
// buttons (Back = hand back, Settings = options), one small draggable orb with a compact icon row, an 18px status chip,
// an address bar + tab strip sheet, a session switcher, and a launcher (browser x server x profile x start page).
// Who is opening it is proved by Telegram's signed initData (checked by Alienus; only David's user id). Nothing secret is
// in this page or its URL: the tunnel address and VNC password arrive only after that check.
import RFB from './novnc/core/rfb.js';
import keysyms from './novnc/core/input/keysymdef.js';
import KeyTable from './novnc/core/input/keysym.js';
import { Gestures, baseSize, clampPan } from './touch.js?v=116';
import { snapOrb, orbDodge, menuPlacement } from './orb.js?v=116';
import { bootRows, stallLine, fmtDur } from './stages.js?v=116';
import { isPhoneClient, myScreenOf, needsRefit, fmtBytes, newReady, sizeLabel } from './phonefit.js?v=116';
const VER = '109'; // v103.3: sent with the first event of each screen, so a stale cached app shows in the audit

const tg = window.Telegram?.WebApp;
const $ = (id) => document.getElementById(id);
const params = new URLSearchParams(location.search);
const FN = /^agent(-staging)?$/.test(params.get('fn') ?? '') ? params.get('fn') : 'agent';
const API = `https://gzcszxeuwnzvdsojbuqc.supabase.co/functions/v1/${FN}`;
const ticket = new URLSearchParams(location.hash.slice(1)).get('t'); // plain-link fallback only (single use)
const haptic = (k = 'light') => { try { k === 'success' || k === 'error' || k === 'warning' ? tg?.HapticFeedback?.notificationOccurred(k) : tg?.HapticFeedback?.impactOccurred(k); } catch { /* old client */ } };
const show = (t) => { $('msg').hidden = !t; if (t) $('msg').textContent = t; };
let toastT = null;
const toast = (t, ms = 2200) => { const el = $('toast'); el.textContent = t; el.hidden = false; clearTimeout(toastT); toastT = setTimeout(() => { el.hidden = true; }, ms); };
const esc = (s) => String(s ?? '').replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));

let sess = null, rfb = null, mode = 'control', closing = false, switching = false, connectedWith = null;
const pref = { get: (k, d) => { try { return localStorage.getItem('alienus.' + k) ?? d; } catch { return d; } },
  set: (k, v) => { try { localStorage.setItem('alienus.' + k, v); } catch { /* private mode */ } try { tg?.CloudStorage?.setItem?.('alienus_' + k, v); } catch { /* old client */ } } };
let pointer = pref.get('pointer', 'touch') === 'cursor' ? 'cursor' : 'touch';
let fit = pref.get('fit', 'fit') === 'fill' ? 'fill' : 'fit';
const view = { z: 1, x: 0, y: 0 };
const cur = { fx: 720, fy: 450 };
const auth = () => ({ initData: tg?.initData || '', ticket: ticket || '' });
async function post(route, body) {
  const r = await fetch(`${API}?route=${route}`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ ...auth(), ...body }) });
  const j = await r.json().catch(() => ({}));
  if (!r.ok && r.status !== 202) { if (j.moved_to) return j; throw new Error(j.error || `error ${r.status}`); }
  return j;
}
// Telegram theme -> our glass
function applyTheme() {
  const p = tg?.themeParams ?? {}, root = document.documentElement.style;
  const set = (k, v) => { if (v) root.setProperty(k, v); };
  set('--tg-theme-bg-color', p.bg_color); set('--tg-theme-text-color', p.text_color); set('--tg-theme-hint-color', p.hint_color);
  set('--tg-theme-button-color', p.button_color); set('--tg-theme-button-text-color', p.button_text_color); set('--tg-theme-secondary-bg-color', p.secondary_bg_color);
  const top = (tg?.safeAreaInset?.top ?? 0) + (tg?.contentSafeAreaInset?.top ?? 0);
  root.setProperty('--safe-top', `${top}px`);
}
const menuBtn = (a) => document.querySelector(`#menu [data-act="${a}"]`);

// ---------- connection ----------
function connect() {
  if (rfb) { try { rfb.disconnect(); } catch { /* gone */ } rfb = null; }
  $('screen').innerHTML = '';
  connectedWith = sess.full ? 'full' : 'view';
  const me = rfb = new RFB($('screen'), sess.wss, { credentials: { password: sess.full || sess.view }, shared: true });
  rfb.scaleViewport = true; rfb.resizeSession = false; rfb.viewOnly = mode === 'watch'; rfb.focusOnClick = false; try { rfb._canvas.tabIndex = -1; rfb._canvas.setAttribute('inputmode', 'none'); } catch { /* older noVNC */ } rfb.showDotCursor = pointer !== 'cursor'; rfb.qualityLevel = 6; rfb.compressionLevel = 6;
  rfb.addEventListener('connect', () => { switching = false; reconnects = 0; show(''); bootLive(); chipShow(3000); if (Date.now() < fitUntil) { view.z = 1; view.x = view.y = 0; } layout(); waitFb(); });
  rfb.addEventListener('disconnect', async (e) => {
    if (me !== rfb) return; // v103.3: a replaced socket's late close (switching desktops, a hand-over) must not count against the new start: it used to fail it at once
    if (boot.on) { // v102 root-cause fix: a fresh quick tunnel often refuses the first handshakes for a few seconds. Retry (this used to stop for good: the launcher path left switching=true, so the first refusal was never retried)
      boot.tries = (boot.tries ?? 0) + 1;
      const since = Date.now() - (boot.authAt || Date.now());
      if (since < 120000) { /* v103.3: 45 s -> 120 s (David's iPhone 14:31 WAT: 17 refusals in 45 s, then a plain failure) */ if (boot.tries === 1 || boot.tries % 10 === 0) clog('ws_retry', `try ${boot.tries} after ${fmtDur(since)}`); $('bootStall').hidden = false; $('bootStall').textContent = `The screen's tunnel isn't answering yet (try ${boot.tries}, ${fmtDur(since)}); retrying…`; setTimeout(() => { if (boot.on && sess) connect(); }, Math.min(3000, 800 + 400 * boot.tries)); return; }
      bootFail(`Couldn't reach the screen from this phone after ${boot.tries} tries in ${fmtDur(since)} (the connection ${e.detail?.clean ? 'was closed' : 'failed'} before the first picture).`, `ws ${e.detail?.clean ? 'clean' : 'failed'} x${boot.tries}`); return;
    }
    if (closing || switching) return;
    if (await followMove()) return; // v99: the desktop moved to a fresh machine
    // v103: noVNC calls a dropped socket "clean" too (a tunnel or network reset mid-session), so the server decides:
    // while it still says the screen is open, reconnect; only a screen the machine really closed says "closed"
    const refit = Date.now() < fitUntil; // v109: a re-fit restarts the screen server on the new size: reconnect quietly
    const drop = !e.detail?.clean || lastOpen || refit;
    if (drop) clog('ws_drop', `${e.detail?.clean ? 'clean' : 'unclean'} close while open${refit ? ' (re-fit)' : ''}, reconnect ${reconnects + 1}`);
    show(refit ? 'Re-fitting the screen… your tabs come back in a few seconds' : drop ? 'Lost the connection. Reconnecting…' : 'The screen closed.');
    if (refit) { setTimeout(() => { if (!closing && sess) connect(); }, 1200); return; }
    if (drop && reconnects++ < 20) setTimeout(() => { if (!closing && sess) connect(); }, Math.min(15000, 2500 * reconnects));
  });
  rfb.addEventListener('securityfailure', (e) => { clog('securityfailure', String(e.detail?.reason ?? e.detail?.status ?? '')); if (boot.on) bootFail('The screen refused the key (security failure).', 'securityfailure'); else show('This screen link is no longer valid.'); });
}
// ---------- the 18px chip: time on Alienus Computer, counting UP (v99: no countdown, no limit) ----------
let chipT = null, tickT = null, reconnects = 0, lastInput = Date.now(), pingT = null;
export const fmtElapsed = (ms) => { const m = Math.max(0, Math.floor((Number(ms) || 0) / 60000)); return m < 60 ? `${m}m` : `${Math.floor(m / 60)}h ${String(m % 60).padStart(2, '0')}m`; };
const sessStart = () => sess?.started || Date.now();
function chipText() { return `${mode === 'watch' ? '👁' : '🖐'} ${fmtElapsed(Date.now() - sessStart())} on Alienus Computer`; }
function chipShow(ms = 3000) {
  if (!sess) return;
  const el = $('chip'); el.hidden = false; el.classList.remove('gone', 'warn'); el.textContent = chipText();
  clearTimeout(chipT); if (ms) chipT = setTimeout(() => el.classList.add('gone'), ms);
}
function tick() {
  clearTimeout(tickT);
  if (!sess) return;
  $('chip').textContent = chipText();
  if (!closing) tickT = setTimeout(tick, 5000);
}
// v99: tell Alienus the Mini App is open and when he last touched it (the desktop only idles out with both quiet 30 min),
// and follow the desktop when it moves to a fresh machine before GitHub's 6 h limit.
const noteInput = () => { lastInput = Date.now(); };
for (const ev of ['touchstart', 'pointerdown', 'keydown', 'wheel']) document.addEventListener(ev, noteInput, { capture: true, passive: true });
async function ping() {
  clearTimeout(pingT);
  if (!sess || closing) return;
  try { const j = await post('screen-ping', { task: sess.task, input_at: lastInput }); if (j.moved_to) return void moveTo(j.moved_to); }
  catch { /* the disconnect handler and the next ping cover it */ }
  pingT = setTimeout(ping, document.hidden ? 60000 : 20000);
}
let lastOpen = false; // v103: what the server said about this screen on the last check (open = the machine still serves it)
async function followMove() {
  if (!sess) return false;
  lastOpen = false;
  try { const j = await post('screen-ping', { task: sess.task }); if (j.moved_to) { moveTo(j.moved_to); return true; } lastOpen = j.state === 'open'; } catch (e) { lastOpen = e instanceof TypeError; /* fetch's network error (can't reach Alienus): keep trying; any real answer from the server decides */ }
  return false;
}
async function moveTo(id) {
  if (!id || id === sess?.task) return;
  const keepMode = mode; show(''); toast('Moving your desktop to a fresh machine… same tabs, a few seconds', 4000);
  await switchTo(id);
  if (keepMode === 'watch' && mode !== 'watch') setMode('watch');
}
document.addEventListener('visibilitychange', () => { if (!document.hidden && sess) ping(); if (boot.on) clog(document.hidden ? 'hidden' : 'visible', `during start, ${fmtDur(Date.now() - boot.t0)}`); }); // v103.3: iOS pauses the app while he's away (14:16-14:23 gap)
async function done(action = 'done') {
  if (closing || !sess) return;
  closing = true; haptic('success');
  try { await post('screen-done', { task: sess.task, action }); } catch { /* Alienus also notices */ }
  try { rfb?.disconnect(); } catch { /* gone */ }
  show(action === 'skip' ? 'Closed.' : 'Handed back. Alienus carries on from here.');
  setTimeout(() => { try { tg?.close(); } catch { /* not in Telegram */ } }, 700);
}
async function setMode(m) {
  if (m === mode || !sess) return;
  const prev = mode; mode = m; haptic('medium'); labelMode();
  if (mode === 'watch') { if (rfb) rfb.viewOnly = true; hideKb(); }
  else if (connectedWith === 'full') { if (rfb) rfb.viewOnly = false; }
  else {
    try { await post('screen-mode', { task: sess.task, mode: 'control' }); const s2 = await post('screen-auth', { task: sess.task }); if (!s2.full) throw new Error('no control on this link'); sess.full = s2.full; }
    catch (e) { mode = prev; labelMode(); toast(`Couldn't take control: ${e.message}`); return; }
    switching = true; connect(); return;
  }
  post('screen-mode', { task: sess.task, mode }).catch(() => {});
  chipShow();
}
function labelMode() {
  const w = menuBtn('watch'); if (w) { w.classList.toggle('on', mode !== 'watch'); w.title = mode === 'watch' ? 'Take control' : 'Watching only? Tap to watch'; w.setAttribute('aria-pressed', String(mode !== 'watch')); } // v116 hand: lit = you drive
  for (const a of ['up', 'size']) { const b = menuBtn(a); if (b) b.disabled = mode === 'watch' || (a === 'size' && !sess?.desktop); }
  const k = menuBtn('kb'); if (k) k.disabled = mode === 'watch';
  for (const a of ['nav']) { const b = menuBtn(a); if (b) b.disabled = mode === 'watch' || !sess?.nav; }
}
// ---- on-screen keyboard: a hidden input takes the phone's keyboard; keys go to the remote browser ----
const kb = $('kb');
const send = (sym, code) => { if (rfb && mode !== 'watch') rfb.sendKey(sym, code); };
// v107: TigerVNC's server types the key it is sent without adding Shift, so "A" arrived as "a" and "!" as "1". Capitals and
// the shifted US-keyboard symbols are sent inside a Shift press (x11vnc, the fallback, handles the same sequence fine).
const SHIFTED = /^[A-Z~!@#$%^&*()_+{}|:"<>?]$/;
const sendChar = (ch) => {
  const sym = keysyms.lookup(ch.codePointAt(0)); if (!sym) return;
  if (!SHIFTED.test(ch) || !rfb || mode === 'watch') return send(sym);
  rfb.sendKey(KeyTable.XK_Shift_L, 'ShiftLeft', true); rfb.sendKey(sym, null); rfb.sendKey(KeyTable.XK_Shift_L, 'ShiftLeft', false);
};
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
// v99 (David's iPhone, 2027-01-01: the launcher's Start page field lost the keyboard after "q/"): every keyboard guard
// below is scoped to the hidden remote-keyboard input, and only while the remote screen is what he is looking at.
// Real inputs (launcher, address bar, site field, the vault and code forms) are never blurred, re-hidden or intercepted.
const screenActive = () => !!(sess && rfb) && $('launcher').hidden && ($('navSheet').hidden || document.activeElement !== $('url')) && $('sessSheet').hidden && $('filesSheet').hidden; // v116: the address bar can stay open while you type into the page
const realInput = (el) => !!el && el !== kb && (/^(INPUT|TEXTAREA|SELECT)$/.test(el.tagName ?? '') || el.isContentEditable) && !el.closest?.('#screen');
function vvShrink() { // how much shorter the visible area is than the tallest we've seen at this width
  const vv = window.visualViewport; if (!vv) return 0;
  if (Math.abs(vv.width - vvW) > 40) { vvW = vv.width; vvBase = 0; } // rotated: learn the full height again
  vvBase = Math.max(vvBase, vv.height);
  return Math.max(0, vvBase - vv.height);
}
// keyboard really on screen: the visual viewport shrank by more than a toolbar; without visualViewport, fall back to focus
const kbShown = () => window.visualViewport ? vvShrink() > 120 : kbOpen();
const kbLabel = () => { const on = kbShown(); const b = menuBtn('kb'); if (b) { b.classList.toggle('on', on); b.title = on ? 'Hide keyboard' : 'Keyboard'; } };
const tgHideKb = () => { try { if (tg?.hideKeyboard && tg.isVersionAtLeast?.('9.1')) { tg.hideKeyboard(); return true; } } catch { /* old client */ } return false; };
function hideKb() {
  wantKb = false; guardUntil = Date.now() + 1500;
  tgHideKb();                                                   // 1. Telegram's native call (iOS/Android clients 9.1+)
  kb.readOnly = true; kb.blur();                                // 2a. a read-only field can't hold the keyboard
  try { const a = document.activeElement; if (a && !realInput(a) && a.closest?.('#screen, #wrap')) a.blur?.(); } catch { /* none */ } // 2b. noVNC's own focus only, never a real input
  try { rfb?.blur(); } catch { /* not connected */ }            //     noVNC's canvas (it has no text input of its own)
  try { if (!realInput(document.activeElement)) sink.focus({ preventScroll: true }); } catch { /* old engine */ } // 2c. focus parks on a non-input element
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
  if (realInput(t) || t?.closest?.('.sheet, #launcher, #menu')) return; // real inputs and sheets: never touched
  if (t === kb) { if (wantKb && screenActive()) return; try { kb.blur(); } catch { /* gone */ } kb.readOnly = true; kbLabel(); return; }
  if (screenActive() && Date.now() < guardUntil && t !== sink && t?.closest?.('#screen, #wrap')) { try { t.blur?.(); } catch { /* gone */ } tgHideKb(); kbLabel(); }
}, true);
kb.addEventListener('focus', kbLabel); kb.addEventListener('blur', () => setTimeout(kbLabel, 0));
const toggleKb = () => { haptic(); if (kbShown() || kbOpen() || wantKb) hideKb(); else showKb(); };
// the real keyboard drives the button; if iOS re-opens it when nobody asked, put it away again (at most twice in a row)
function kbSync() {
  if (!screenActive() || realInput(document.activeElement)) { if (!kbOpen()) wantKb = false; reHid = 0; kbLabel(); return; } // v99: never re-hide outside the screen view
  const shown = kbShown();
  if (shown && !wantKb && !kbOpen() && reHid < 2) { reHid++; hideKb(); return; }
  if (!shown && !wantKb) reHid = 0;
  if (!shown && wantKb && !kbOpen()) wantKb = false; // dismissed with iOS's own "done"/swipe
  kbLabel();
}
window.visualViewport?.addEventListener('resize', kbSync);
try { tg?.onEvent?.('viewportChanged', kbSync); } catch { /* old client */ }
document.addEventListener('touchstart', (e) => {
  if (!screenActive() || !kbOpen() || realInput(e.target) || e.target.closest?.('#menu, #orb, .sheet, #launcher')) return; // v99: only the remote keyboard
  const t = e.touches[0], c = canvasRect();
  const onScreen = c && t.clientX >= c.left && t.clientX <= c.right && t.clientY >= c.top && t.clientY <= c.bottom && e.target.closest?.('#wrap');
  if (!onScreen) { e.preventDefault(); e.stopPropagation(); hideKb(); }
}, { capture: true, passive: false });
kb.readOnly = true; kbLabel();

// ---------- view: fit / fill, pinch-zoom and pan; the screen owns the viewport (the keyboard pushes it up) ----------
const wrap = $('wrap'), scr = $('screen'), cursorEl = $('cursor');
const fbSize = () => ({ w: rfb?._fbWidth || 1440, h: rfb?._fbHeight || 900 });
const canvasRect = () => rfb?._canvas?.getBoundingClientRect?.() ?? null;
function layout() {
  const vv = window.visualViewport;
  const kbInset = vv ? Math.max(0, window.innerHeight - vv.height - vv.offsetTop) : 0;
  document.documentElement.style.setProperty('--kb', `${Math.round(kbInset)}px`);
  placeOrb(orbPos, false);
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
window.addEventListener('resize', layout);
window.visualViewport?.addEventListener('resize', layout);
window.visualViewport?.addEventListener('scroll', layout);
try { tg?.onEvent?.('viewportChanged', layout); tg?.onEvent?.('safeAreaChanged', () => { applyTheme(); layout(); }); tg?.onEvent?.('contentSafeAreaChanged', () => { applyTheme(); layout(); }); tg?.onEvent?.('themeChanged', applyTheme); } catch { /* old client */ }
function toggleFit() { fit = fit === 'fit' ? 'fill' : 'fit'; pref.set('fit', fit); view.z = 1; view.x = view.y = 1e9; applyView(); if (fit === 'fill') { const bw = wrap.clientWidth, fb = fbSize(), b = baseSize(fb.w, fb.h, bw, wrap.clientHeight, fit); view.x = (bw - b.w) / 2; applyView(); } fitLabel(); toast(fit === 'fill' ? 'Fill height (drag to pan)' : 'Fit width'); }
const fitLabel = () => { const b = menuBtn('fit'); if (b) { b.classList.toggle('on', fit === 'fill'); b.title = fit === 'fit' ? 'Fill height' : 'Fit width'; } }; // v116 icon toolbar: state shown as lit

// ---------- pointer: direct touch or trackpad cursor ----------
function toEl(x, y) { const c = canvasRect(); return c ? { x: Math.max(0, Math.min(c.width - 1, x - c.left)), y: Math.max(0, Math.min(c.height - 1, y - c.top)) } : null; }
function curClient() { const c = canvasRect(), fb = fbSize(); if (!c) return { x: 0, y: 0 }; return { x: c.left + cur.fx * c.width / fb.w, y: c.top + cur.fy * c.height / fb.h }; }
function drawCursor() {
  cursorEl.classList.toggle('on', pointer === 'cursor' && !!rfb);
  if (pointer !== 'cursor') return;
  const p = curClient(), r = wrap.getBoundingClientRect();
  cursorEl.style.transform = `translate(${p.x - r.left - 3}px, ${p.y - r.top - 2}px)`;
}
function keepCursorInView() {
  const p = curClient(), r = wrap.getBoundingClientRect(), m = 30;
  let dx = 0, dy = 0;
  if (p.x < r.left + m) dx = r.left + m - p.x; else if (p.x > r.right - m) dx = r.right - m - p.x;
  if (p.y < r.top + m) dy = r.top + m - p.y; else if (p.y > r.bottom - m) dy = r.bottom - m - p.y;
  if (dx || dy) { view.x += dx; view.y += dy; applyView(); }
}
// v116 (David): the cursor reaching the top or bottom edge keeps going: the zoomed view pans up/down while the finger
// holds it there; when the whole screen already fits, the page under it scrolls (wheel) instead. Left/right stays as it was.
let edgeT = null;
const EDGE_BAND = 28;
function edgeDir() {
  const p = curClient(), r = wrap.getBoundingClientRect(), c = canvasRect(); if (!c) return 0;
  const top = Math.max(r.top, c.top), bot = Math.min(r.bottom, c.bottom);
  return p.y < top + EDGE_BAND ? -1 : p.y > bot - EDGE_BAND ? 1 : 0;
}
function edgeArm() { if (!edgeT && pointer === 'cursor' && edgeDir()) edgeT = setTimeout(edgeTick, 180); }
function edgeTick() {
  edgeT = null;
  if (pointer !== 'cursor' || !rfb || !gestures.g || gestures.g.kind !== 'one') return;
  const dir = edgeDir(); if (!dir) return;
  const c = canvasRect(), fb = fbSize(), before = view.y, step = 16;
  view.y -= dir * step; applyView();
  const moved = view.y - before;
  if (Math.abs(moved) > 0.5) { // the view moved: the cursor rides along to stay at the edge
    cur.fy = Math.max(0, Math.min(fb.h - 1, cur.fy - moved * fb.h / (c?.height || 1))); drawCursor();
    const q = toEl(...Object.values(curClient())); if (q && mode !== 'watch') rfb._handleMouseMove(q.x, q.y);
    edgeT = setTimeout(edgeTick, 30);
  } else { // nothing left to pan: scroll the page itself
    const q = toEl(...Object.values(curClient()));
    if (q && mode !== 'watch') { const m = dir < 0 ? 1 << 3 : 1 << 4; rfb._handleMouseButton(q.x, q.y, true, m); rfb._handleMouseButton(q.x, q.y, false, m); }
    edgeT = setTimeout(edgeTick, 150);
  }
}
const gestures = new Gestures({
  mode: pointer,
  at: () => curClient(),
  canPan: () => { const fb = fbSize(), b = baseSize(fb.w, fb.h, wrap.clientWidth, wrap.clientHeight, fit); return b.w * view.z > wrap.clientWidth + 1 || b.h * view.z > wrap.clientHeight + 1; },
  emit: (a) => {
    if (a.type === 'zoom') return zoomBy(a.factor, a.cx, a.cy);
    if (a.type === 'pan') { view.x += a.dx; view.y += a.dy; return applyView(); }
    if (a.type === 'cursor') { const c = canvasRect(), fb = fbSize(); if (!c) return; cur.fx = Math.max(0, Math.min(fb.w - 1, cur.fx + a.dx * fb.w / c.width)); cur.fy = Math.max(0, Math.min(fb.h - 1, cur.fy + a.dy * fb.h / c.height)); drawCursor(); keepCursorInView(); edgeArm(); const p = toEl(...Object.values(curClient())); if (p && rfb && mode !== 'watch' && !gestures.g?.dragging) rfb._handleMouseMove(p.x, p.y); return; }
    if (!rfb || mode === 'watch') return;
    const p = toEl(a.x, a.y); if (!p) return;
    if (a.type === 'move') rfb._handleMouseMove(p.x, p.y);
    else if (a.type === 'button') { rfb._handleMouseButton(p.x, p.y, a.down, a.mask); if (a.down) haptic(); }
    else if (a.type === 'wheel') { const m = a.dx ? (a.dx > 0 ? 1 << 6 : 1 << 5) : a.dy > 0 ? 1 << 4 : 1 << 3; rfb._handleMouseButton(p.x, p.y, true, m); rfb._handleMouseButton(p.x, p.y, false, m); } // v107: dx = sideways scroll (buttons 6/7)
  },
});
const pts = (e) => [...e.changedTouches].map((t) => ({ id: t.identifier, x: t.clientX, y: t.clientY }));
let swipe = null;
wrap.addEventListener('touchstart', (e) => {
  e.preventDefault(); e.stopPropagation();
  if (e.touches.length === 3) { gestures.reset(); toggleMenu(); return; } // three-finger tap: the orb's menu
  const t = e.touches[0];
  if (e.touches.length === 1) { swipe = t.clientY < 36 ? { y: t.clientY } : null; dodge({ x: t.clientX, y: t.clientY }); wakeOrb(); }
  closeSheets(true); // v116: the toolbar and the address bar stay; Files/Sessions fold
  gestures.start(pts(e));
}, { capture: true, passive: false });
wrap.addEventListener('touchmove', (e) => { e.preventDefault(); e.stopPropagation(); if (swipe && e.touches[0].clientY - swipe.y > 40) { swipe = null; chipShow(3000); } gestures.move(pts(e)); }, { capture: true, passive: false });
wrap.addEventListener('touchend', (e) => { e.preventDefault(); e.stopPropagation(); gestures.end(pts(e)); clearTimeout(edgeT); edgeT = null; }, { capture: true, passive: false });
wrap.addEventListener('touchcancel', (e) => { e.stopPropagation(); gestures.end(pts(e)); }, { capture: true, passive: false });
wrap.addEventListener('wheel', () => chipHide(), { passive: true });
const chipHide = () => { $('chip').classList.add('gone'); };
function togglePointer() {
  pointer = pointer === 'cursor' ? 'touch' : 'cursor'; pref.set('pointer', pointer); gestures.setMode(pointer); ptrLabel();
  if (rfb) rfb.showDotCursor = pointer !== 'cursor';
  if (pointer === 'cursor') { const r = wrap.getBoundingClientRect(), c = canvasRect(), fb = fbSize(); if (c) { cur.fx = Math.max(0, Math.min(fb.w - 1, ((r.left + r.right) / 2 - c.left) * fb.w / c.width)); cur.fy = Math.max(0, Math.min(fb.h - 1, ((r.top + r.bottom) / 2 - c.top) * fb.h / c.height)); } }
  drawCursor(); toast(pointer === 'cursor' ? 'Cursor: drag moves the pointer, tap clicks' : 'Touch: tap where you want');
}
const ptrLabel = () => { const b = menuBtn('ptr'); if (b) { b.textContent = pointer === 'cursor' ? '🖱' : '👆'; b.classList.toggle('on', pointer === 'cursor'); } };

// ---------- the orb ----------
const orb = $('orb'), menu = $('menu');
let orbPos = (() => { try { return JSON.parse(pref.get('orb', 'null')) ?? null; } catch { return null; } })();
let idleT = null, menuOpen = false;
const vpw = () => window.innerWidth, vph = () => window.innerHeight - (parseFloat(getComputedStyle(document.documentElement).getPropertyValue('--kb')) || 0);
const orbOpts = () => ({ top: (parseFloat(getComputedStyle(document.documentElement).getPropertyValue('--safe-top')) || 0) + 22 });
function placeOrb(p, save = true) {
  if (!p) p = { x: vpw() - 48, y: Math.round(vph() * 0.62) };
  orbPos = snapOrb(p, vpw(), vph(), orbOpts());
  orb.style.transform = `translate(${orbPos.x}px, ${orbPos.y}px)`;
  if (save) pref.set('orb', JSON.stringify({ x: orbPos.x, y: orbPos.y }));
  if (menuOpen) positionMenu();
}
// v107: the faded (idle) orb still takes a tap: it used to turn off pointer events, so a tap on it went through to the page
function wakeOrb() { orb.classList.remove('idle'); menu.classList.remove('idle'); orb.style.pointerEvents = ''; clearTimeout(idleT); idleT = setTimeout(() => { orb.classList.add('idle'); menu.classList.add('idle'); }, menuOpen ? 4000 : 3000); } // v116: the open toolbar fades a little when idle, still tappable
function dodge(tap) { if (!orbPos || menuOpen) return; const d = orbDodge(orbPos, tap, vpw(), vph(), orbOpts()); if (d) placeOrb(d); }
let drag = null;
orb.addEventListener('pointerdown', (e) => { e.preventDefault(); orb.setPointerCapture?.(e.pointerId); drag = { sx: e.clientX, sy: e.clientY, ox: orbPos.x, oy: orbPos.y, moved: false }; wakeOrb(); });
orb.addEventListener('pointermove', (e) => {
  if (!drag) return; const dx = e.clientX - drag.sx, dy = e.clientY - drag.sy;
  if (!drag.moved && Math.hypot(dx, dy) < 6) return;
  if (!drag.moved) { drag.moved = true; orb.classList.add('dragging'); if (menuOpen) closeMenu(); }
  orb.style.transform = `translate(${drag.ox + dx}px, ${drag.oy + dy}px)`;
});
orb.addEventListener('pointerup', (e) => {
  if (!drag) return; const d = drag; drag = null; orb.classList.remove('dragging');
  if (d.moved) { placeOrb({ x: d.ox + e.clientX - d.sx, y: d.oy + e.clientY - d.sy }); haptic('light'); if (pref.get('dock', 'open') === 'open') openMenu(); } // v116: the toolbar follows the orb
  else { toggleMenu(); pref.set('dock', menuOpen ? 'open' : 'folded'); chipShow(3000); } // v99: a tap on the orb shows the time chip; v116 folds/unfolds the toolbar
  wakeOrb();
});
orb.addEventListener('pointercancel', () => { drag = null; orb.classList.remove('dragging'); placeOrb(orbPos, false); });
function positionMenu() {
  const n = [...menu.querySelectorAll('button')].filter((b) => !b.hidden).length;
  const p = menuPlacement(orbPos, vpw(), vph(), n, { btn: 34 });
  menu.classList.toggle('vert', p.vert);
  menu.style.left = `${p.x}px`; menu.style.top = `${p.y}px`;
}
function openMenu() { menuOpen = true; menu.hidden = false; orb.setAttribute('aria-expanded', 'true'); positionMenu(); wakeOrb(); haptic('medium'); }
function closeMenu() { menuOpen = false; menu.hidden = true; orb.setAttribute('aria-expanded', 'false'); wakeOrb(); }
function toggleMenu() { if (menuOpen) { closeMenu(); haptic('light'); } else openMenu(); }
menu.addEventListener('pointerdown', (e) => e.preventDefault()); // focus stays put until the click decides (iOS keyboard)
menu.addEventListener('click', (e) => {
  const b = e.target.closest('button'); if (!b || b.disabled) return;
  const a = b.dataset.act; haptic();
  // v116: the toolbar stays open (the orb folds it); only the overflow row folds back
  if (a !== 'more') showMore(false);
  if (a === 'kb') toggleKb();
  else if (a === 'up') { if (mode !== 'watch' && sess) $('filePick').click(); }
  else if (a === 'size') { if (mode !== 'watch' && sess?.desktop) setSize(sizeNow.size === 'phone' ? 'desktop' : 'phone'); }
  else if (a === 'full') toggleFull();
  else if (a === 'more') showMore(!moreOpen);
  else if (a === 'ptr') togglePointer();
  else if (a === 'fit') toggleFit();
  else if (a === 'nav') { if ($('navSheet').hidden) openNav(); else closeSheets(); }
  else if (a === 'sess') openSessions();
  else if (a === 'files') { if ($('filesSheet').hidden) openFiles(); else closeSheets(true); }
  else if (a === 'new') openLauncher();
  else if (a === 'watch') setMode(mode === 'watch' ? 'control' : 'watch');
  else if (a === 'done') done();
});

// ---------- address bar + tabs (the worker runs each command within ~1.5 s) ----------
let navPoll = null;
function closeSheets(keepNav = false) { for (const id of keepNav ? ['sessSheet', 'filesSheet'] : ['navSheet', 'sessSheet', 'filesSheet']) $(id).hidden = true; if (!keepNav) { clearInterval(navPoll); navPoll = null; } navLabel(); }
const navLabel = () => { const b = menuBtn('nav'); if (b) b.classList.toggle('on', !$('navSheet').hidden); menuBtn('files')?.classList.toggle('on', !$('filesSheet').hidden); };
async function openNav() {
  closeSheets(); $('navSheet').hidden = false; navLabel(); haptic('medium'); sizeBtnLabel();
  await refreshTabs(); navPoll = setInterval(refreshTabs, 2000);
}
async function refreshTabs() {
  if (!sess) return;
  let j; try { j = await post('screen-tabs', { task: sess.task }); } catch { return; }
  const url = $('url'); if (document.activeElement !== url) url.value = /^about:/.test(j.url ?? '') ? '' : (j.url ?? '');
  const box = $('tabs'); box.innerHTML = '';
  for (const t of j.tabs ?? []) {
    const d = document.createElement('div'); d.className = `tab${t.active ? ' on' : ''}`;
    d.innerHTML = `<span>${esc(t.title || 'New tab')}</span><button type="button" aria-label="Close tab">×</button>`;
    d.querySelector('span').addEventListener('click', () => nav({ op: 'switch', tab: t.i }, false));
    d.querySelector('button').addEventListener('click', () => nav({ op: 'close', tab: t.i }, false));
    box.appendChild(d);
  }
  const add = document.createElement('button'); add.type = 'button'; add.className = 'tab add'; add.textContent = '＋'; add.addEventListener('click', () => nav({ op: 'newtab' }, false)); box.appendChild(add);
}
async function nav(cmd, collapse = true) {
  if (!sess) return;
  try { await post('screen-nav', { task: sess.task, ...cmd }); haptic(); } catch (e) { toast(e.message); return; }
  if (collapse) { $('url').blur(); closeSheets(); } else setTimeout(refreshTabs, 1600);
}
$('navForm').addEventListener('submit', (e) => { e.preventDefault(); const v = $('url').value.trim(); if (v) nav({ op: 'goto', url: v }); });
for (const b of document.querySelectorAll('[data-nav]')) b.addEventListener('click', () => nav({ op: b.dataset.nav }, false));

// ---------- sessions: every running desktop, tap to jump, close one or all ----------
const sessTile = (s, onOpen, onClose) => {
  const d = document.createElement('div'); d.className = `sess${sess?.task === s.id ? ' on' : ''}`;
  const sub = s.state === 'open' ? esc(s.title || s.url || 'Home') : s.state === 'booting' ? 'starting…' : esc(s.state);
  d.innerHTML = `${s.thumb ? `<img alt="" src="data:image/jpeg;base64,${s.thumb}">` : '<div class="ph">no picture yet</div>'}<div class="cap"><b>${esc(s.label)}</b>${sub}${s.ip ? ` · ${esc(s.ip)}` : ''}${s.started_at ? ` · ⏱ ${fmtElapsed(Date.now() - Date.parse(s.started_at))}` : ''}</div><button class="x" type="button" aria-label="Close">×</button>`;
  d.addEventListener('click', (e) => { if (e.target.closest('.x')) return; onOpen(s); });
  d.querySelector('.x').addEventListener('click', () => onClose(s));
  return d;
};
async function openSessions() {
  closeSheets(); $('sessSheet').hidden = false; haptic('medium');
  let j; try { j = await post('desk-home', {}); } catch (e) { toast(e.message); return; }
  renderSessions(j);
}
function renderSessions(j) {
  const list = $('sessList'); list.innerHTML = '';
  $('sessCount').textContent = `${j.sessions.length}/${j.limits.pool}`;
  for (const s of j.sessions) list.appendChild(sessTile(s, (x) => { closeSheets(); switchTo(x.id); }, async (x) => { await post('desk-close', { task: x.id }).catch(() => {}); haptic('warning'); if (x.id === sess?.task) { closing = true; show('Closed. Open another from the sessions list or the launcher.'); try { rfb?.disconnect(); } catch { /* gone */ } } openSessions(); }));
}
$('sessNew').addEventListener('click', () => { closeSheets(); openLauncher(); });
$('sessCloseAll').addEventListener('click', async () => {
  const ok = await confirmNative('Close every running browser?'); if (!ok) return;
  await post('desk-close', { all: true }).catch(() => {}); haptic('warning'); closing = true; try { rfb?.disconnect(); } catch { /* gone */ }
  closeSheets(); openLauncher();
});
const confirmNative = (text) => new Promise((res) => { try { if (tg?.showConfirm && tg.isVersionAtLeast?.('6.2')) return tg.showConfirm(text, (ok) => res(!!ok)); } catch { /* old */ } res(window.confirm(text)); });
async function switchTo(id) {
  if (id === sess?.task && rfb) return;
  switching = true; closing = false;
  try { rfb?.disconnect(); } catch { /* gone */ } rfb = null;
  sess = null; clearTimeout(pingT); $('orb').hidden = true;
  await openScreen(id);
}

// ---------- launcher: browser x server x profile x start page ----------
const pick = { engine: 'chrome', exit: 'actions-direct', profile: 'personal', size: 'auto' };
const device = () => ({ phone: isPhoneClient(tg?.platform, window), screen: myScreenOf(window, vvBase) }); // v109: this phone's screen for Auto size
const ago = (t) => { if (!t) return 'never checked'; const m = Math.round((Date.now() - Date.parse(t)) / 60000); return m < 60 ? `${m} min ago` : m < 1440 ? `${Math.round(m / 60)} h ago` : `${Math.round(m / 1440)} d ago`; };
const exitName = (id) => ({ 'actions-direct': 'Actions direct', 'actions-warp': 'WARP', 'actions-tor': 'Tor' }[id] ?? id);
async function openLauncher() {
  closeSheets(); if (menuOpen) closeMenu();
  $('launcher').hidden = false; $('orb').hidden = true; headerButtons();
  let j; try { j = await post('desk-home', {}); } catch (e) { show(`Can't open the launcher: ${e.message}`); return; }
  Object.assign(pick, { engine: j.default.engine, exit: j.default.exit, profile: j.default.profile?.startsWith('site:') ? 'site' : j.default.profile, size: ['auto', 'phone', 'desktop'].includes(j.default.size) ? j.default.size : 'auto' });
  for (const b of $('sizes').children) b.classList.toggle('on', b.dataset.size === pick.size);
  $('mobileChk').checked = j.default.mobile !== false;
  if (j.default.profile?.startsWith('site:')) { $('profSite').value = j.default.profile.slice(5); }
  if (!$('startUrl').value) $('startUrl').value = params.get('start') || j.default.start || '';
  $('defLine').textContent = `Default: ${j.engines.find((e) => e.id === j.default.engine)?.label ?? j.default.engine} · ${exitName(j.default.exit)} · ${j.default.profile === 'fresh' ? 'fresh' : j.default.profile?.startsWith('site:') ? j.default.profile.slice(5) : 'my'} profile`;
  $('limits').textContent = /lasts \d+ min|killed at|\d+ min\b/i.test(j.limits.text ?? '') ? `Up to ${j.limits.pool} browsers at once. Each one is its own cloud machine (about a minute to start).` : (j.limits.text ?? ''); // v99: no time limits shown
  const eng = $('engines'); eng.innerHTML = '';
  for (const e of j.engines) { const b = document.createElement('button'); b.type = 'button'; b.textContent = e.label; b.title = e.note; b.dataset.id = e.id; b.className = pick.engine === e.id ? 'on' : ''; b.addEventListener('click', () => { pick.engine = e.id; for (const x of eng.children) x.classList.toggle('on', x.dataset.id === e.id); haptic(); }); eng.appendChild(b); }
  const ex = $('exits'); ex.innerHTML = '';
  for (const e of j.exits) {
    const b = document.createElement('button'); b.type = 'button'; b.className = `exit${pick.exit === e.id ? ' on' : ''}`; b.dataset.id = e.id;
    b.innerHTML = `<span class="dot ${e.health === 'ok' ? 'ok' : e.health === 'down' ? 'down' : ''}"></span><span class="t"><b>${esc(exitName(e.id))}</b><span>${e.health ? esc(e.health === 'ok' ? 'healthy' : 'down') : 'not checked'}${e.last_ip ? ` · ${esc(e.last_ip)}` : ''} · ${ago(e.health_at ?? e.last_seen)}${e.login ? '' : ' · reads only for my tasks'}</span></span>`;
    b.addEventListener('click', () => { pick.exit = e.id; for (const x of ex.children) x.classList.toggle('on', x.dataset.id === e.id); haptic(); });
    ex.appendChild(b);
  }
  for (const b of $('profiles').children) b.classList.toggle('on', b.dataset.profile === pick.profile);
  $('profSite').hidden = pick.profile !== 'site';
  $('resumeBox').hidden = !j.resume || j.sessions.length > 0; // v99: the desktop that closed itself after 30 idle minutes
  if (j.resume) $('resumeHint').textContent = `${j.resume.tabs} tab${j.resume.tabs === 1 ? '' : 's'}${j.resume.first ? ` · ${j.resume.first.replace(/^https?:\/\//, '').slice(0, 40)}` : ''} · saved ${ago(j.resume.at)}`;
  const run = $('runList'); run.innerHTML = ''; $('running').hidden = !j.sessions.length;
  for (const s of j.sessions) run.appendChild(sessTile(s, (x) => { $('launcher').hidden = true; switchTo(x.id); }, async (x) => { await post('desk-close', { task: x.id }).catch(() => {}); openLauncher(); }));
}
for (const b of $('profiles').children) b.addEventListener('click', () => { pick.profile = b.dataset.profile; for (const x of $('profiles').children) x.classList.toggle('on', x === b); $('profSite').hidden = pick.profile !== 'site'; $('profHint').textContent = pick.profile === 'fresh' ? 'Incognito: nothing loaded, nothing kept when it closes.' : pick.profile === 'site' ? 'Only that site\'s saved sign-in; what you do is kept for that site.' : 'Signs in once, stays signed in for my tasks on those sites. Banks and payment sites: I ask you before reusing them.'; haptic(); });
for (const b of $('sizes').children) b.addEventListener('click', () => { pick.size = b.dataset.size; for (const x of $('sizes').children) x.classList.toggle('on', x === b); $('sizeHint').textContent = pick.size === 'phone' ? 'The desktop is exactly this phone\'s screen, sharp, no zooming. Switch to Desktop any time from 🌐.' : pick.size === 'desktop' ? 'A full 1440×900 desktop; pinch to zoom. Switch to Phone any time from 🌐.' : 'Auto fits the desktop to this phone\'s screen; on a laptop it\'s a full 1440×900 desktop.'; haptic(); });
$('runCloseAll').addEventListener('click', async () => { if (!(await confirmNative('Close every running browser?'))) return; await post('desk-close', { all: true }).catch(() => {}); openLauncher(); });
async function launch(quick) {
  const btn = quick ? $('quickBtn') : $('launchBtn'); btn.disabled = true; haptic('medium');
  const profile = pick.profile === 'site' ? `site:${$('profSite').value.trim().toLowerCase()}` : pick.profile;
  try {
    const j = await post('desk-launch', quick ? { quick: true, start: $('startUrl').value.trim() || params.get('start') || '', device: device() } : { engine: pick.engine, exit: pick.exit, profile, start: $('startUrl').value.trim(), remember: $('remember').checked, size: pick.size, screen: myScreenOf(window, vvBase), mobile: $('mobileChk').checked, device: device() });
    $('launcher').hidden = true; haptic('success'); toast(`Starting ${j.label}`, 3000);
    await switchTo(j.task);
  } catch (e) { haptic('error'); toast(e.message, 4000); } finally { btn.disabled = false; }
}
$('launchBtn').addEventListener('click', () => launch(false));
$('resumeBtn').addEventListener('click', async () => {
  const btn = $('resumeBtn'); btn.disabled = true; haptic('medium');
  try { const j = await post('desk-launch', { resume: true, device: device() }); $('launcher').hidden = true; toast(`Resuming ${j.label}`, 3000); await switchTo(j.task); }
  catch (e) { haptic('error'); toast(e.message, 4000); } finally { btn.disabled = false; }
});
$('quickBtn').addEventListener('click', () => launch(true));

// ---------- Telegram's native header: Back = hand back (or leave a sheet/launcher), Settings = options ----------
function headerButtons() {
  try {
    if (tg?.BackButton && tg.isVersionAtLeast?.('6.1')) { tg.BackButton.show(); }
    if (tg?.SettingsButton && tg.isVersionAtLeast?.('7.0')) { tg.SettingsButton.show(); }
  } catch { /* old client */ }
}
function onBack() {
  if (!$('launcher').hidden) { if (sess && rfb) { $('launcher').hidden = true; $('orb').hidden = false; } else try { tg?.close(); } catch { /* */ } return; }
  if (!$('navSheet').hidden || !$('sessSheet').hidden || !$('filesSheet').hidden) { closeSheets(); return; }
  if (menuOpen) { closeMenu(); return; }
  done();
}
function onSettings() {
  if (!$('launcher').hidden) return;
  try {
    if (tg?.showPopup && tg.isVersionAtLeast?.('6.2')) {
      return tg.showPopup({ title: 'Alienus desktop', message: chipText(), buttons: [{ id: 'done', type: 'default', text: 'Done, hand back' }, { id: 'watch', type: 'default', text: mode === 'watch' ? 'Take control' : 'Watch only' }, { id: 'close', type: 'destructive', text: 'Close browser' }] }, (id) => {
        if (id === 'done') done(); else if (id === 'watch') setMode(mode === 'watch' ? 'control' : 'watch'); else if (id === 'close') done('skip');
      });
    }
  } catch { /* old client */ }
  toggleMenu();
}
try { tg?.BackButton?.onClick?.(onBack); tg?.SettingsButton?.onClick?.(onSettings); tg?.onEvent?.('settingsButtonClicked', onSettings); } catch { /* old client */ }

// ---------- open one screen: v102 real stages (every line is an event the machine, GitHub or this phone reported) ----------
const boot = { on: false, task: null, st: {}, off: 0, usual: {}, t0: 0, timer: null, live: null };
function clog(event, detail = '') { if (!boot.task && !sess?.task) return; post('screen-log', { task: boot.task || sess?.task, event, detail: String(detail).slice(0, 200), ua: navigator.userAgent.slice(0, 80) }).catch(() => {}); }
window.addEventListener('error', (e) => clog('pageerror', `${e.message} @${String(e.filename || '').split('/').pop()}:${e.lineno}`));
window.addEventListener('unhandledrejection', (e) => clog('rejection', String(e.reason?.message ?? e.reason)));
function bootDraw() {
  if (!boot.on) return;
  const now = Date.now() - boot.off; // server clock
  const st = { ...boot.st, ...(boot.live ? { live: boot.live } : {}) };
  const total = Date.now() - boot.t0;
  $('bootTitle').textContent = boot.live ? `Live after ${fmtDur(total)}` : `Starting your desktop… (${fmtDur(total)})`;
  $('bootList').innerHTML = bootRows(st, now, boot.usual).map((r) => {
    const icon = r.state === 'done' ? '✓' : r.state === 'current' ? '●' : '○';
    const t = r.ms == null ? '' : r.state === 'current' ? `${fmtDur(r.ms)}…` : fmtDur(r.ms);
    const extra = r.note === 'run' ? ` <a href="#" data-run="1">GitHub run ↗</a>` : r.note ? ` <span class="ip">${esc(r.note)}</span>` : '';
    return `<li class="${r.state}"><span class="i">${icon}</span><span class="l">${esc(r.label)}${extra}</span><span class="t">${t}</span></li>`;
  }).join('');
  const stall = boot.live ? null : stallLine(st, now, boot.usual);
  $('bootStall').hidden = !stall; if (stall) $('bootStall').textContent = stall;
}
$('bootList').addEventListener('click', (e) => { const a = e.target.closest('a[data-run]'); if (!a) return; e.preventDefault(); const u = boot.st.run_url; if (!u) return; try { tg?.openLink ? tg.openLink(u) : window.open(u, '_blank'); } catch { window.open(u, '_blank'); } });
function bootShow(task) {
  Object.assign(boot, { on: true, task, st: {}, off: 0, usual: {}, t0: Date.now(), live: null, authAt: 0, tries: 0 });
  show(''); $('boot').hidden = false; $('bootErr').hidden = true; $('bootStall').hidden = true; $('bootList').innerHTML = '';
  clearInterval(boot.timer); boot.timer = setInterval(bootDraw, 1000); bootDraw();
}
function bootTake(j) {
  if (j.stages) boot.st = j.stages;
  if (j.now) boot.off = Date.now() - Date.parse(j.now);
  if (j.usual) boot.usual = j.usual;
  bootDraw();
}
function bootLive() {
  if (!boot.on) { if (!$('boot').hidden) { $('boot').hidden = true; clog('live', 'late, after a timeout message'); } return; }
  boot.live = new Date(Date.now() - boot.off).toISOString(); bootDraw(); clog('live', `after ${fmtDur(Date.now() - boot.t0)}`);
  setTimeout(() => { boot.on = false; clearInterval(boot.timer); $('boot').hidden = true; }, 700);
}
function bootFail(text, code) {
  haptic('error'); clearInterval(boot.timer); bootDraw(); boot.on = false;
  $('bootErr').hidden = false; $('bootErr').textContent = `${text}\nClose this and tap Launch again, or /browsers.`;
  $('bootTitle').textContent = `Didn't start (${fmtDur(Date.now() - boot.t0)})`;
  clog('failed', code || text);
}
async function openScreen(task) {
  bootShow(task);
  clog('open', `v${VER}`);
  let netFails = 0;
  for (;;) {
    try {
      const j = await post('screen-auth', { task: task || '' });
      netFails = 0;
      if (j?.moved_to && !j.booting && !j.wss) { task = j.moved_to; boot.task = task; continue; }
      bootTake(j);
      if (!j?.booting) { sess = j; break; }
      await new Promise((r) => setTimeout(r, Math.min(Number(j.retry_ms) || 2000, 5000)));
    } catch (e) {
      const transient = /failed to fetch|network|load failed|error 5\d\d/i.test(String(e.message));
      if (!transient) { sess = null; bootFail(`Couldn't start: ${e.message}.`, e.message); return; }
      if (++netFails === 3) clog('network', e.message);
      $('bootStall').hidden = false; $('bootStall').textContent = `This phone can't reach Alienus right now (${e.message}); retrying…`;
      await new Promise((r) => setTimeout(r, 3000));
    }
  }
  // v103: the keys' answer carries the screen's real start (the same stamp), so the Browser and Screen rows show true durations
  boot.st = { ...boot.st, screen: boot.st.screen || (sess.started_at && (!boot.st.browser || Date.parse(sess.started_at) >= Date.parse(boot.st.browser)) ? sess.started_at : undefined), connecting: boot.st.connecting || new Date(Date.now() - boot.off).toISOString() }; boot.authAt = Date.now(); boot.tries = 0; switching = false; bootDraw(); clog('auth', 'got the screen keys');
  sess.started = Date.parse(sess.started_at || '') || Date.now(); reconnects = 0;
  mode = sess.mode === 'watch' ? 'watch' : 'control';
  closing = false;
  try {
    $('orb').hidden = false; placeOrb(orbPos, false); wakeOrb();
    headerButtons(); labelMode(); ptrLabel(); fitLabel();
    layout(); tick(); chipShow(3000); haptic('medium'); ping();
  } catch (e) { clog('ui', e.message); } // v102: a UI hiccup must never stop the connection
  // v95: say honestly when the pick couldn't be honoured (a browser that didn't start, a server that didn't come up)
  const r = sess.ran, a = r?.asked;
  if (r?.engine_error) toast(r.engine_error, 6000);
  else if (a && r?.exit && a.exit !== r.exit) toast(`${exitName(a.exit)} didn't come up, so this runs on ${exitName(r.exit)}${r.ip ? ` (${r.ip})` : ''}.`, 6000);
  try { connect(); } catch (e) { bootFail(`The viewer couldn't start on this phone: ${e.message}`, `connect ${e.message}`); }
  sizeNow = { size: sess.size || 'desktop', screen: sess.screen || null }; seenFiles.clear(); filesPrimed = false; chooserDismissed = null; notesSeen.clear();
  if (sess.files) filesLoop();
  autoFit();
  const authAt = boot.authAt; setTimeout(() => { if (boot.on && !boot.live && boot.authAt === authAt) bootFail(`Got the screen keys, but this phone did not reach the screen within 2 min (${boot.tries ?? 0} tries).`, 'ws timeout'); }, 125000);
}
// ---------- v109 phone-fit screen ----------
let sizeNow = { size: 'desktop', screen: null }, fitUntil = 0, lastOrient = null;
function sizeBtnLabel() { const b = $('sizeBtn'); if (b) { b.textContent = sizeNow.size === 'phone' ? '🖥 Desktop size' : '📱 Fit to phone'; b.disabled = mode === 'watch' || !sess?.desktop; } }
async function setSize(size, quiet = false) {
  if (!sess || mode === 'watch') return;
  try {
    const j = await post('screen-size', { task: sess.task, size, screen: myScreenOf(window, vvBase) });
    fitUntil = Date.now() + 45000; sizeNow = { size: j.size, screen: j.screen }; sizeBtnLabel(); haptic('medium');
    if (!quiet) toast(size === 'phone' ? 'Fitting the desktop to your phone… tabs reopen in a few seconds' : 'Back to a full desktop… tabs reopen in a few seconds', 4000);
    clog('size', `${size}${j.screen ? ` ${j.screen.w}x${j.screen.h}@${j.screen.dpr}x` : ''}${quiet ? ' auto' : ''}`);
  } catch (e) { toast(`Couldn't re-fit: ${e.message}`, 4000); }
}
$('sizeBtn').addEventListener('click', () => { closeSheets(); setSize(sizeNow.size === 'phone' ? 'desktop' : 'phone'); });
$('filesBtn').addEventListener('click', () => openFiles());
/** A desktop started from the chat (no screen size known) or on another phone: fit it once to this phone, before he uses it. */
function autoFit() {
  if (!sess?.desktop || mode === 'watch') return;
  const key = `alienus.fit.${sess.task}`; try { if (sessionStorage.getItem(key)) return; } catch { /* private */ }
  const want = needsRefit({ size: sess.size, screen: sess.screen, auto: !!sess.size_auto }, isPhoneClient(tg?.platform, window), myScreenOf(window, vvBase));
  if (!want) return;
  try { sessionStorage.setItem(key, '1'); } catch { /* private */ }
  setTimeout(() => { if (sess && Date.now() - lastInput > 1500) setSize('phone', true); }, 1500);
}
// rotating the phone with a phone-size desktop: say once how to re-fit (a re-fit reopens the tabs, so never by itself)
window.addEventListener('resize', () => {
  if (!sess || sizeNow.size !== 'phone' || !sizeNow.screen) return;
  const o = innerWidth > innerHeight ? 'land' : 'port', was = sizeNow.screen.w > sizeNow.screen.h ? 'land' : 'port';
  if (o !== was && o !== lastOrient) { lastOrient = o; toast('Rotated: 🌐 → 📱 Fit to phone re-fits the screen this way', 4500); }
  if (o === was) lastOrient = null;
});

// ---------- v109 files: downloads to the phone, uploads from the phone ----------
let filesT = null, filesPrimed = false, chooserDismissed = null, dlShown = null, lastFiles = [];
const seenFiles = new Set(), notesSeen = new Set();
async function filesLoop() {
  clearTimeout(filesT);
  if (!sess || closing) return;
  if (!document.hidden && rfb) { try { renderFiles(await post('screen-files', { task: sess.task })); } catch { /* next round */ } }
  filesT = setTimeout(filesLoop, document.hidden ? 15000 : 4000);
}
function renderFiles(j) {
  lastFiles = j.files ?? [];
  if (j.size && !(Date.now() < fitUntil && j.size_pending)) { sizeNow = { size: j.size, screen: j.screen ?? null }; sizeBtnLabel(); }
  const fresh = newReady(lastFiles, seenFiles, filesPrimed); filesPrimed = true;
  for (const f of lastFiles) seenFiles.add(`${f.id}:${f.state}`);
  if (fresh.length) { const f = fresh[0]; dlShown = f.id; $('dlText').textContent = `⬇️ ${f.name} · ${fmtBytes(f.size)}`; $('dlBar').hidden = false; haptic('success'); clearTimeout(renderFiles.t); renderFiles.t = setTimeout(() => { $('dlBar').hidden = true; }, 15000); }
  const c = j.chooser;
  $('chooserBar').hidden = !(c && c.at !== chooserDismissed && mode !== 'watch');
  if (c && !$('chooserBar').hidden) $('chooserText').textContent = `📎 ${c.site || 'The page'} wants ${c.multiple ? 'files' : 'a file'}${c.accept ? ` (${c.accept.slice(0, 30)})` : ''}`;
  const su = j.signup; // v109: a sign-up / code page on the machine's own IP: one tap moves the desktop to WARP
  const showSu = !!(su && j.exit === 'actions-direct' && mode !== 'watch' && !signupNo.has(su.site));
  $('signupBar').hidden = !showSu;
  if (showSu) $('signupText').textContent = `🛡 ${su.kind === 'code' ? 'Code' : 'Sign-up'} on ${su.site || 'this site'}: checks pass more often on WARP (tabs reload)`;
  for (const n of j.upload_notes ?? []) { const k = `${n.id}|${n.state}|${n.at}`; if (notesSeen.has(k)) continue; notesSeen.add(k); toast(n.note, 4500); if (n.state === 'set') haptic('success'); }
  if (!$('filesSheet').hidden) drawFiles();
}
function drawFiles() {
  const box = $('filesList'); box.innerHTML = '';
  const list = lastFiles.filter((f) => f.dir === 'down' || f.state !== 'uploaded');
  if (!list.length) { box.innerHTML = '<div class="file"><span class="n">No files yet</span></div>'; return; }
  for (const f of list) {
    const d = document.createElement('div'); d.className = 'file';
    const st = f.dir === 'up' ? (f.state === 'uploading' ? 'uploading…' : f.state === 'failed' ? 'failed' : 'sent to the desktop') : f.state === 'ready' ? fmtBytes(f.size) : f.state === 'failed' ? 'failed' : 'arriving…';
    d.innerHTML = `<span class="n">${f.dir === 'up' ? '⬆️' : '⬇️'} ${esc(f.name)}</span><span class="s">${esc(st)}</span>`;
    if (f.dir === 'down' && f.state === 'ready') for (const [how, label] of [['save', 'Save'], ['open', 'Open'], ['chat', 'To chat']]) { const b = document.createElement('button'); b.type = 'button'; b.textContent = label; b.addEventListener('click', () => fileAction(f.id, how)); d.appendChild(b); }
    box.appendChild(d);
  }
}
async function openFiles() {
  closeSheets(); $('filesSheet').hidden = false; menuBtn('files')?.classList.add('on'); haptic('medium');
  $('uploadBtn').disabled = mode === 'watch';
  drawFiles();
  try { renderFiles(await post('screen-files', { task: sess.task })); } catch (e) { toast(e.message); }
}
async function fileAction(id, how) {
  if (!sess) return;
  try {
    const j = await post('screen-file', { task: sess.task, id, how });
    if (how === 'chat') { toast(j.ok ? 'Sent to your chat with Alienus' : (j.note || 'Not sent'), 3500); return; }
    haptic();
    if (how === 'save' && tg?.downloadFile && tg.isVersionAtLeast?.('8.0')) { try { return tg.downloadFile({ url: j.url, file_name: j.name }, (ok) => { if (ok === false) toast('Save cancelled'); }); } catch { /* fall through */ } }
    try { tg?.openLink ? tg.openLink(j.url, { try_instant_view: false }) : window.open(j.url, '_blank'); } catch { window.open(j.url, '_blank'); }
  } catch (e) { toast(e.message, 4000); }
}
const signupNo = new Set();
$('signupWarp').addEventListener('click', async () => { $('signupBar').hidden = true; try { await post('screen-exit', { task: sess.task, exit: 'actions-warp', why: 'signup' }); fitUntil = Date.now() + 45000; toast('Moving to WARP… your tabs reopen in a few seconds', 4000); clog('exit', 'warp (signup)'); } catch (e) { toast(e.message, 4000); } });
$('signupNo').addEventListener('click', async () => { $('signupBar').hidden = true; const j = await post('screen-files', { task: sess.task }).catch(() => null); if (j?.signup?.site) signupNo.add(j.signup.site); toast('Tip: many sites refuse throwaway inboxes; a Gmail address gets codes through.', 5000); });
$('dlSave').addEventListener('click', () => { $('dlBar').hidden = true; if (dlShown) fileAction(dlShown, 'save'); });
$('dlOpen').addEventListener('click', () => { $('dlBar').hidden = true; if (dlShown) fileAction(dlShown, 'open'); });
$('dlNo').addEventListener('click', () => { $('dlBar').hidden = true; });
$('uploadBtn').addEventListener('click', () => { if (mode !== 'watch') $('filePick').click(); });
$('chooserPick').addEventListener('click', () => { $('chooserBar').hidden = true; $('filePick').click(); }); // the tap itself opens the phone's picker (iOS needs a gesture)
$('chooserNo').addEventListener('click', async () => { $('chooserBar').hidden = true; const c = await post('screen-files', { task: sess.task }).catch(() => null); chooserDismissed = c?.chooser?.at ?? null; post('screen-chooser', { task: sess.task }).catch(() => {}); });
function putFile(url, file, onProgress) {
  return new Promise((resolve, reject) => {
    const x = new XMLHttpRequest(); x.open('PUT', url); x.setRequestHeader('content-type', file.type || 'application/octet-stream'); x.setRequestHeader('x-upsert', 'false');
    x.upload.onprogress = (e) => { if (e.lengthComputable) onProgress(e.loaded / e.total); };
    x.onload = () => (x.status >= 200 && x.status < 300 ? resolve() : reject(new Error(`storage ${x.status}`))); x.onerror = () => reject(new Error('network error')); x.send(file);
  });
}
$('filePick').addEventListener('change', async () => {
  const files = [...$('filePick').files].slice(0, 10); $('filePick').value = '';
  if (!files.length || !sess) return;
  const ids = [];
  for (const f of files) {
    try {
      const j = await post('screen-upload', { task: sess.task, name: f.name, size: f.size, mime: f.type || '' });
      await putFile(j.url, f, (p) => toast(`Uploading ${f.name}… ${Math.round(p * 100)}%`, 2500));
      ids.push(j.id);
    } catch (e) { toast(`${f.name}: ${e.message}`, 4500); haptic('error'); }
  }
  if (!ids.length) return;
  try { await post('screen-upload-done', { task: sess.task, ids }); toast(`Sending ${ids.length === 1 ? files[0].name : `${ids.length} files`} to the desktop…`, 3000); clog('upload', `${ids.length} file(s)`); }
  catch (e) { toast(e.message, 4500); }
  setTimeout(() => { if (sess) post('screen-files', { task: sess.task }).then(renderFiles).catch(() => {}); }, 2500);
});

async function start() {
  if (tg) {
    tg.ready(); tg.expand();
    try { tg.disableVerticalSwipes?.(); } catch { /* older clients */ }
    try { tg.enableClosingConfirmation?.(); } catch { /* older clients */ }
    try { tg.setHeaderColor?.('bg_color'); tg.setBackgroundColor?.('#000000'); } catch { /* older clients */ }
  }
  applyTheme();
  if (!tg?.initData && !ticket) { show('Open this from your Alienus chat (/screen).'); return; }
  placeOrb(orbPos, false);
  const task = params.get('task');
  if (params.get('quick')) { show(''); $('launcher').hidden = false; await openLauncher(); return launch(true); }
  if (!task || params.get('launch')) { show(''); return openLauncher(); }
  await openScreen(task);
}
start();

// ---------- v116: full screen (an option, not forced), the toolbar's overflow, the toolbar open on start ----------
let moreOpen = false;
function showMore(on) { moreOpen = on; for (const b of menu.querySelectorAll('.x')) b.hidden = !on; menuBtn('more')?.classList.toggle('on', on); if (menuOpen) positionMenu(); }
const isFull = () => !!(tg?.isFullscreen || document.fullscreenElement);
const fullLabel = () => { const b = menuBtn('full'); if (b) { b.classList.toggle('on', isFull()); b.title = isFull() ? 'Exit full screen' : 'Full screen'; } };
function toggleFull() {
  try {
    if (tg?.requestFullscreen && tg?.isVersionAtLeast?.('8.0')) { if (tg.isFullscreen) tg.exitFullscreen(); else tg.requestFullscreen(); }
    else if (document.fullscreenElement) document.exitFullscreen?.();
    else if (document.documentElement.requestFullscreen) document.documentElement.requestFullscreen().catch(() => toast('Full screen needs a newer Telegram'));
    else toast('Full screen needs a newer Telegram');
  } catch { toast('Full screen needs a newer Telegram'); }
  pref.set('full', isFull() ? 'off' : 'on');
  setTimeout(() => { fullLabel(); layout(); }, 350);
}
try { tg?.onEvent?.('fullscreenChanged', () => { fullLabel(); layout(); }); tg?.onEvent?.('fullscreenFailed', () => toast('Full screen is not available here')); } catch { /* old client */ }
document.addEventListener('fullscreenchange', () => { fullLabel(); layout(); });
// the toolbar opens with the orb unless David folded it last time
new MutationObserver(() => { if (!orb.hidden && !menuOpen && pref.get('dock', 'open') === 'open' && !menu.dataset.autod) { menu.dataset.autod = '1'; openMenu(); } if (orb.hidden) { delete menu.dataset.autod; if (menuOpen) closeMenu(); } fullLabel(); })
  .observe(orb, { attributes: true, attributeFilter: ['hidden'] });
