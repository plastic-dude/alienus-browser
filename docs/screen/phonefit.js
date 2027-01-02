// v109 phone-fit desktop + files: pure helpers for the Mini App (test/phonefit.test.mjs).
/** A phone (not a tablet or laptop): Telegram's platform or a coarse pointer, and a short side under 600 CSS px. */
export function isPhoneClient(platform, win) {
  const p = String(platform ?? '');
  const coarse = !!win?.matchMedia?.('(pointer: coarse)')?.matches;
  return (/^(ios|android)/.test(p) || coarse) && Math.min(Number(win?.innerWidth) || 0, Number(win?.innerHeight) || 0) < 600;
}
/** This Mini App's screen area in CSS px (the tallest height seen, so an open keyboard doesn't shrink it), capped at 2x. */
export function myScreenOf(win, tallest = 0) {
  const w = Math.round(Number(win?.innerWidth) || 390), h = Math.round(Math.max(Number(win?.innerHeight) || 700, Number(tallest) || 0));
  return { w, h, dpr: Math.min(2, Number(win?.devicePixelRatio) || 1) >= 1.5 ? 2 : 1 };
}
/** Should this phone re-fit the desktop once when it opens? An auto-sized desktop that came up wide, or a phone-size one
 *  made for a noticeably different screen (another phone, or a size guessed from the chat). */
export function needsRefit(cur, onPhone, mine) {
  if (!onPhone || !cur) return false;
  if (cur.size !== 'phone') return !!cur.auto;
  const s = cur.screen; if (!s) return true;
  return Math.abs(s.w - mine.w) / mine.w > 0.08 || Math.abs(s.h - mine.h) / mine.h > 0.12;
}
export const sizeLabel = (s) => (s?.size === 'phone' && s.screen ? `📱 ${s.screen.w}×${s.screen.h}` : '🖥 1440×900');
export function fmtBytes(n) { n = Number(n) || 0; return n < 1024 ? `${n} B` : n < 1048576 ? `${(n / 1024).toFixed(0)} KB` : `${(n / 1048576).toFixed(1)} MB`; }
/** Downloads that became ready since the last look (none on the first look, so old files don't pop up again).
 *  seen holds "<id>:<state>" for every state already shown. */
export function newReady(files, seen, primed) {
  if (!primed) return [];
  return (files ?? []).filter((f) => f.dir === 'down' && f.state === 'ready' && !seen.has(`${f.id}:ready`));
}
