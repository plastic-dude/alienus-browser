// v95 orb placement (pure; test/orb.test.mjs). The orb is 40px, lives on the nearest left/right edge, never over the point
// David just tapped, and opens a compact icon row toward the middle of the screen (a column when the row wouldn't fit).
export const ORB = { size: 40, margin: 8, dodge: 28, hop: 96 };
const clamp = (v, a, b) => Math.max(a, Math.min(b, v));
/** Snap a dropped orb to the nearest side edge; keep it inside the screen. top/bottom: reserved bands (status chip, keyboard). */
export function snapOrb(p, vw, vh, o = {}) {
  const s = o.size ?? ORB.size, m = o.margin ?? ORB.margin, top = o.top ?? 0, bottom = o.bottom ?? 0;
  const x = p.x + s / 2 < vw / 2 ? m : vw - s - m;
  const y = clamp(p.y, top + m, Math.max(top + m, vh - bottom - s - m));
  return { x, y, side: x === m ? 'left' : 'right' };
}
/** A tap landed on or next to the orb: move it out of the way (up if there is room, else down). null = no need. */
export function orbDodge(orb, tap, vw, vh, o = {}) {
  const s = o.size ?? ORB.size, d = o.dodge ?? ORB.dodge, hop = o.hop ?? ORB.hop;
  const cx = orb.x + s / 2, cy = orb.y + s / 2;
  if (Math.abs(tap.x - cx) > s / 2 + d || Math.abs(tap.y - cy) > s / 2 + d) return null;
  const up = tap.y >= cy ? orb.y - hop : orb.y + hop; // away from the finger
  const y = up < (o.top ?? 0) + 8 || up > vh - (o.bottom ?? 0) - s - 8 ? (tap.y >= cy ? orb.y + hop : orb.y - hop) : up;
  return snapOrb({ x: orb.x, y }, vw, vh, o);
}
/** Where the icon row goes: beside the orb, toward the centre; a column if a row of n buttons won't fit. */
export function menuPlacement(orb, vw, vh, n, o = {}) {
  const s = o.size ?? ORB.size, b = o.btn ?? 40, pad = 6, m = 8;
  const rowW = n * b + pad, colH = n * b + pad;
  const left = orb.x + s / 2 < vw / 2;
  if (rowW + s + 2 * m + 4 <= vw) {
    const x = left ? orb.x + s + 6 : orb.x - 6 - rowW;
    const y = clamp(orb.y + s / 2 - (b + pad) / 2, m, vh - b - pad - m);
    return { x: clamp(x, m, vw - rowW - m), y, vert: false };
  }
  const x = left ? orb.x : orb.x + s - (b + pad);
  const below = orb.y + s + 6 + colH <= vh - m;
  return { x, y: below ? orb.y + s + 6 : Math.max(m, orb.y - 6 - colH), vert: true };
}
