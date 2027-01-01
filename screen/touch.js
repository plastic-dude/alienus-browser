// Alienus live screen: touch gestures (v92). Pure: it turns touch points into actions, app.js sends them to the browser.
// Two modes, David's choice is remembered:
//  touch  (default) the finger is the mouse: tap = click, long-press = right click, drag = left-drag (select),
//         two fingers: pinch = zoom the view, drag = pan the view when zoomed in, else scroll the page.
//  cursor (trackpad) the finger moves a visible cursor: tap = left click, two-finger tap = right click,
//         two-finger drag = scroll, double-tap-and-drag = drag/select, pinch = zoom the view.
export const T = { tapMs: 260, tapMove: 10, dblMs: 320, longMs: 650, pinchRatio: 0.12, wheelStep: 28, accel: 1.7 };

const dist = (a, b) => Math.hypot(a.x - b.x, a.y - b.y);
const mid = (a, b) => ({ x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 });

export class Gestures {
  /** emit(action): {type:'move',x,y} | {type:'button',x,y,down,mask} | {type:'wheel',x,y,dy} (dy>0 = down)
   *  | {type:'cursor',dx,dy} | {type:'zoom',factor,cx,cy} | {type:'pan',dx,dy}
   *  at(): current cursor position (cursor mode). canPan(): true when the view is bigger than the box. */
  constructor({ mode = 'touch', emit, at = () => ({ x: 0, y: 0 }), canPan = () => false, now = () => Date.now(), timer = (f, ms) => setTimeout(f, ms), clear = (h) => clearTimeout(h) }) {
    Object.assign(this, { mode, emit, at, canPan, now, timer, clear });
    this.pts = new Map(); this.g = null; this.lastTap = null; this.long = null;
  }
  setMode(m) { this.mode = m === 'cursor' ? 'cursor' : 'touch'; this.reset(); }
  reset() { if (this.g?.dragging) this._up(); this.pts.clear(); this.g = null; if (this.long) { this.clear(this.long); this.long = null; } }

  start(list) { // list: [{id,x,y}] of the touches that just began
    const t = this.now();
    for (const p of list) this.pts.set(p.id, { ...p, x0: p.x, y0: p.y });
    const n = this.pts.size;
    if (n === 1 && !this.g) {
      const p = [...this.pts.values()][0];
      const dbl = this.lastTap && t - this.lastTap.t < T.dblMs && (this.mode === 'cursor' || dist(p, this.lastTap) < 30);
      this.g = { kind: 'one', t0: t, moved: false, dbl, last: { x: p.x, y: p.y } };
      if (this.mode === 'touch') {
        this.long = this.timer(() => { this.long = null; if (this.g?.kind === 'one' && !this.g.moved) { this.g.kind = 'done'; this._click(p.x, p.y, 4); } }, T.longMs);
      }
    } else if (n === 2) {
      if (this.long) { this.clear(this.long); this.long = null; }
      if (this.g?.dragging) this._up();
      const [a, b] = [...this.pts.values()];
      this.g = { kind: 'two', t0: this.g?.kind === 'one' && !this.g.moved ? this.g.t0 : t, d0: dist(a, b), dPrev: dist(a, b), m: mid(a, b), moved: false, pinch: false, acc: 0 };
    }
  }
  move(list) {
    for (const p of list) { const q = this.pts.get(p.id); if (q) { q.x = p.x; q.y = p.y; } }
    const g = this.g; if (!g) return;
    const ps = [...this.pts.values()];
    if (g.kind === 'one' && ps.length === 1) {
      const p = ps[0];
      if (!g.moved && Math.hypot(p.x - p.x0, p.y - p.y0) < T.tapMove) return;
      if (!g.moved) { g.moved = true; if (this.long) { this.clear(this.long); this.long = null; } }
      if (this.mode === 'touch') {
        if (!g.dragging) { g.dragging = true; this.emit({ type: 'move', x: p.x0, y: p.y0 }); this.emit({ type: 'button', x: p.x0, y: p.y0, down: true, mask: 1 }); this.dragAt = () => ({ x: p.x, y: p.y }); }
        this.emit({ type: 'move', x: p.x, y: p.y });
      } else {
        const dx = (p.x - g.last.x) * T.accel, dy = (p.y - g.last.y) * T.accel;
        g.last = { x: p.x, y: p.y };
        this.emit({ type: 'cursor', dx, dy });
        if (g.dbl && !g.dragging) { g.dragging = true; const c = this.at(); this.emit({ type: 'button', x: c.x, y: c.y, down: true, mask: 1 }); }
        if (g.dragging) { const c = this.at(); this.emit({ type: 'move', x: c.x, y: c.y }); }
      }
    } else if (g.kind === 'two' && ps.length >= 2) {
      const [a, b] = ps; const d = dist(a, b), m = mid(a, b);
      if (!g.pinch && Math.abs(d - g.d0) / Math.max(g.d0, 1) > T.pinchRatio) g.pinch = true;
      const dx = m.x - g.m.x, dy = m.y - g.m.y;
      if (Math.hypot(m.x - g.m.x, m.y - g.m.y) > 2 || g.pinch) g.moved = true;
      if (g.pinch) { this.emit({ type: 'zoom', factor: d / g.dPrev, cx: m.x, cy: m.y }); this.emit({ type: 'pan', dx, dy }); }
      else if (this.mode === 'touch' && this.canPan()) this.emit({ type: 'pan', dx, dy });
      else if (g.moved) { // scroll the page: one wheel notch per wheelStep px of two-finger travel (natural direction)
        g.acc += dy;
        const c = this.mode === 'cursor' ? this.at() : m;
        while (Math.abs(g.acc) >= T.wheelStep) { const s = Math.sign(g.acc); g.acc -= s * T.wheelStep; this.emit({ type: 'wheel', x: c.x, y: c.y, dy: -s }); }
      }
      g.dPrev = d; g.m = m;
    }
  }
  end(list) {
    const t = this.now(); const g = this.g;
    const lifted = list.map((p) => this.pts.get(p.id)).filter(Boolean);
    for (const p of list) this.pts.delete(p.id);
    if (!g) return;
    if (g.kind === 'one' && this.pts.size === 0) {
      if (this.long) { this.clear(this.long); this.long = null; }
      const p = lifted[0] ?? g.last;
      if (g.dragging) this._up();
      else if (!g.moved && t - g.t0 < T.tapMs + 400) {
        if (this.mode === 'touch') this._click(p.x, p.y, 1);
        else { const c = this.at(); this._click(c.x, c.y, 1); }
        this.lastTap = { t, x: p.x, y: p.y };
        this.g = null; return;
      }
      this.lastTap = null; this.g = null;
    } else if (g.kind === 'two') {
      if (this.pts.size === 0) {
        if (!g.moved && !g.pinch && t - g.t0 < T.tapMs + 150) { const c = this.mode === 'cursor' ? this.at() : g.m; this._click(c.x, c.y, 4); } // two-finger tap = right click
        this.g = null; this.lastTap = null;
      } else g.kind = 'done'; // one finger still down after a two-finger gesture: ignore it until all lift
    } else if (this.pts.size === 0) this.g = null;
  }
  _click(x, y, mask) { this.emit({ type: 'move', x, y }); this.emit({ type: 'button', x, y, down: true, mask }); this.emit({ type: 'button', x, y, down: false, mask }); }
  _up() {
    const g = this.g; if (!g?.dragging) return;
    g.dragging = false;
    const c = this.mode === 'cursor' ? this.at() : (this.dragAt?.() ?? g.last);
    this.emit({ type: 'button', x: c.x, y: c.y, down: false, mask: 1 });
  }
}

/** View box maths: the remote screen (fbW x fbH) in a box (bw x bh). fit = whole width visible; fill = fills the height. */
export function baseSize(fbW, fbH, bw, bh, fit) {
  if (!fbW || !fbH || !bw || !bh) return { w: bw, h: bh };
  const ar = fbW / fbH;
  if (fit === 'fill') { const h = bh, w = h * ar; return w < bw ? { w: bw, h: bw / ar } : { w, h }; }
  const w = Math.min(bw, bh * ar); return { w, h: w / ar };
}
/** Keep the view inside the box: centred when smaller, no empty edge when bigger. */
export function clampPan(x, y, w, h, bw, bh) {
  const cx = w <= bw ? (bw - w) / 2 : Math.min(0, Math.max(bw - w, x));
  const cy = h <= bh ? (bh - h) / 2 : Math.min(0, Math.max(bh - h, y));
  return { x: cx, y: cy };
}
