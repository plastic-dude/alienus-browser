# WebKit (iOS Safari engine) phone-size QA for the Mini App with a fake noVNC and a fake Telegram WebApp. Local only.
import json, os, time, sys
from playwright.sync_api import sync_playwright
ROOT = "/workspace/work/alienus_browser/docs/screen"
OUT = "/workspace/work/alienus_browser/qa"
TG = """window.__tg = { main: null, second: null, secondText: '' };
window.Telegram = { WebApp: { initData: 'query_id=x&user=%7B%22id%22%3A1%7D&auth_date=1&hash=' + 'a'.repeat(64), version: '8.0', ready(){}, expand(){}, close(){ window.__closed = true; },
  isVersionAtLeast(){ return true; }, onEvent(){}, HapticFeedback: { impactOccurred(){}, notificationOccurred(){} }, CloudStorage: { setItem(){}, getItems(k, cb){ cb(null, {}); } },
  MainButton: { setParams(){}, onClick(f){ __tg.main = f; }, showProgress(){} },
  SecondaryButton: { setParams(p){ __tg.secondText = p.text; }, setText(t){ __tg.secondText = t; }, onClick(f){ __tg.second = f; } } } };"""
RFB = """window.__calls = []; window.__disc = 0;
export default class RFB extends EventTarget {
  constructor(target, url, opts) { super(); this._fbWidth = 1440; this._fbHeight = 900; this._viewOnly = false; this.target = target; window.__rfb = this; window.__creds = opts.credentials.password;
    const c = this._canvas = document.createElement('canvas'); c.style.display = 'block'; c.style.background = '#0a7'; c.style.margin = 'auto';
    const s = document.createElement('div'); s.style.cssText = 'display:flex;width:100%;height:100%'; s.appendChild(c); target.appendChild(s); this._s = s;
    new ResizeObserver(() => this._fit()).observe(target); this._fit();
    setTimeout(() => this.dispatchEvent(new CustomEvent('connect')), 60); }
  _fit() { const w = this.target.clientWidth, h = this.target.clientHeight; const sc = Math.min(w / 1440, h / 900); this._canvas.style.width = 1440 * sc + 'px'; this._canvas.style.height = 900 * sc + 'px'; }
  get viewOnly() { return this._viewOnly; } set viewOnly(v) { this._viewOnly = v; window.__calls.push(['viewOnly', v]); }
  _handleMouseMove(x, y) { if (!this._viewOnly) __calls.push(['move', Math.round(x), Math.round(y)]); }
  _handleMouseButton(x, y, d, m) { if (!this._viewOnly) __calls.push(['btn', Math.round(x), Math.round(y), d, m]); }
  sendKey(s) { __calls.push(['key', s]); }
  disconnect() { window.__disc++; this._s.remove(); this.dispatchEvent(new CustomEvent('disconnect', { detail: { clean: true } })); }
}"""
def touch(page, typ, pts, changed=None):
    page.evaluate("""([typ, pts, changed]) => { const mk = (p) => ({ identifier: p[0], clientX: p[1], clientY: p[2], target: document.elementFromPoint(p[1], p[2]) });
      const el = document.elementFromPoint((changed||pts)[0][1], (changed||pts)[0][2]) || document.body;
      const e = new Event(typ, { bubbles: true, cancelable: true });
      Object.defineProperty(e, 'touches', { value: pts.map(mk) }); Object.defineProperty(e, 'changedTouches', { value: (changed||pts).map(mk) });
      el.dispatchEvent(e); }""", [typ, pts, changed])
WATCH = {'n': 0}
def run():
    res = {}
    with sync_playwright() as p:
        dev = p.devices["iPhone 13"]
        b = p.webkit.launch()
        ctx = b.new_context(**dev)
        def route(r):
            u = r.request.url
            if "telegram-web-app.js" in u: return r.fulfill(body=TG, content_type="application/javascript")
            if "route=screen-auth" in u:
                WATCH["n"] += 1
                if os.environ.get("START_WATCH") and WATCH["n"] == 1: return r.fulfill(body=json.dumps({"task": "t1", "wss": "wss://x.trycloudflare.com", "view": "VIEW", "mode": "watch", "expires_at": time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime(time.time() + 1800))}), content_type="application/json", headers={"access-control-allow-origin": "*"})
                return r.fulfill(body=json.dumps({"task": "t1", "wss": "wss://x.trycloudflare.com", "full": "FULL", "view": "VIEW", "mode": "control", "expires_at": time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime(time.time() + 1800))}), content_type="application/json", headers={"access-control-allow-origin": "*"})
            if "route=screen-mode" in u or "route=screen-done" in u: return r.fulfill(body="{\"ok\":true}", content_type="application/json", headers={"access-control-allow-origin": "*"})
            if u.endswith("/novnc/core/rfb.js"): return r.fulfill(body=RFB, content_type="application/javascript")
            if u.startswith("https://app.test/screen/"):
                f = os.path.join(ROOT, u.split("/screen/", 1)[1].split("?")[0] or "index.html")
                if os.path.isfile(f): return r.fulfill(path=f, content_type="application/javascript" if f.endswith(".js") else "text/html")
            return r.fulfill(status=404, body="")
        ctx.route("**/*", route)
        page = ctx.new_page()
        errs = []; page.on("pageerror", lambda e: errs.append(str(e)))
        page.goto("https://app.test/screen/index.html?task=t1"); page.wait_for_timeout(900)
        vp = page.viewport_size
        c = page.evaluate("(() => { const r = __rfb._canvas.getBoundingClientRect(), w = document.getElementById('wrap').getBoundingClientRect(); return { cw: r.width, ch: r.height, wrapH: w.height, top: w.top, vh: innerHeight }; })()")
        res["fit"] = c; page.screenshot(path=f"{OUT}/fit.png")
        page.click("#fitBtn"); page.wait_for_timeout(300)
        res["fill"] = page.evaluate("(() => { const r = __rfb._canvas.getBoundingClientRect(), w = document.getElementById('wrap').getBoundingClientRect(); return { cw: Math.round(r.width), ch: Math.round(r.height), wrapH: Math.round(w.height), label: document.getElementById('fitBtn').textContent }; })()")
        page.screenshot(path=f"{OUT}/fill.png")
        page.click("#fitBtn"); page.wait_for_timeout(200)
        # 3. Watch only in place
        page.evaluate("__tg.second()"); page.wait_for_timeout(300)
        res["watch"] = page.evaluate("({ msgHidden: document.getElementById('msg').hidden, viewOnly: __rfb.viewOnly, disc: __disc, label: __tg.secondText, status: document.getElementById('status').textContent })")
        touch(page, "touchstart", [[1, 200, 300]]); touch(page, "touchend", [], [[1, 200, 300]])
        res["watch_blocks_input"] = page.evaluate("__calls.filter(c => c[0] === 'btn').length") == 0
        page.evaluate("__tg.second()"); page.wait_for_timeout(300)
        res["control_again"] = page.evaluate("({ msgHidden: document.getElementById('msg').hidden, viewOnly: __rfb.viewOnly, disc: __disc, label: __tg.secondText, creds: __creds })")
        # 1. keyboard toggle + outside tap
        page.click("#kbBtn"); page.wait_for_timeout(150)
        k1 = page.evaluate("({ focused: document.activeElement.id, label: document.getElementById('kbBtn').textContent })")
        page.click("#kbBtn"); page.wait_for_timeout(150)
        k2 = page.evaluate("({ focused: document.activeElement.id, label: document.getElementById('kbBtn').textContent })")
        page.click("#kbBtn"); page.wait_for_timeout(150)
        touch(page, "touchstart", [[1, 195, 80]]); page.wait_for_timeout(150)  # the status pill / dark edge
        k3 = page.evaluate("document.activeElement.id")
        res["keyboard"] = {"open": k1, "second_tap": k2, "outside_tap_focus": k3}
        # direct touch tap clicks where the finger is
        page.evaluate("__calls.length = 0")
        r = page.evaluate("(() => { const r = __rfb._canvas.getBoundingClientRect(); return [r.left, r.top, r.width]; })()")
        x, y = r[0] + r[2] / 2, r[1] + 40
        touch(page, "touchstart", [[1, x, y]]); page.wait_for_timeout(50); touch(page, "touchend", [], [[1, x, y]])
        res["touch_tap"] = page.evaluate("__calls.filter(c => c[0] === 'btn')")
        # pinch zoom
        w0 = page.evaluate("document.getElementById('screen').getBoundingClientRect().width")
        touch(page, "touchstart", [[1, 170, 400], [2, 220, 400]])
        for d in range(1, 8): touch(page, "touchmove", [[1, 170 - d * 12, 400], [2, 220 + d * 12, 400]])
        touch(page, "touchend", [], [[1, 86, 400], [2, 304, 400]])
        res["pinch"] = {"before": w0, "after": page.evaluate("document.getElementById('screen').getBoundingClientRect().width")}
        page.screenshot(path=f"{OUT}/zoomed.png")
        # 2. trackpad mode
        page.click("#ptrBtn"); page.wait_for_timeout(200)
        cur0 = page.evaluate("document.getElementById('cursor').getBoundingClientRect().toJSON()")
        touch(page, "touchstart", [[1, 200, 500]])
        for i in range(1, 6): touch(page, "touchmove", [[1, 200 + i * 8, 500 + i * 4]])
        touch(page, "touchend", [], [[1, 240, 520]])
        cur1 = page.evaluate("document.getElementById('cursor').getBoundingClientRect().toJSON()")
        page.evaluate("__calls.length = 0"); page.wait_for_timeout(400)
        touch(page, "touchstart", [[1, 100, 600]]); page.wait_for_timeout(40); touch(page, "touchend", [], [[1, 100, 600]])
        page.wait_for_timeout(400)
        touch(page, "touchstart", [[1, 100, 600], [2, 150, 600]]); page.wait_for_timeout(40); touch(page, "touchend", [], [[1, 100, 600], [2, 150, 600]])
        res["trackpad"] = {"cursor_visible": page.evaluate("getComputedStyle(document.getElementById('cursor')).display") != "none", "cursor_moved": [round(cur1['x'] - cur0['x']), round(cur1['y'] - cur0['y'])],
                           "buttons": page.evaluate("__calls.filter(c => c[0] === 'btn').map(c => c[4] + (c[3] ? 'd' : 'u'))"), "label": page.text_content("#ptrBtn"), "saved": page.evaluate("localStorage.getItem('alienus.pointer')")}
        page.screenshot(path=f"{OUT}/trackpad.png")
        page.reload(); page.wait_for_timeout(900)
        res["remembered"] = page.evaluate("({ label: document.getElementById('ptrBtn').textContent, cursor: getComputedStyle(document.getElementById('cursor')).display })")
        # landscape
        page.set_viewport_size({"width": 844, "height": 390}); page.wait_for_timeout(400)
        res["landscape"] = page.evaluate("(() => { const r = __rfb._canvas.getBoundingClientRect(), w = document.getElementById('wrap').getBoundingClientRect(); return { cw: Math.round(r.width), ch: Math.round(r.height), wrapW: Math.round(w.width), wrapH: Math.round(w.height), hint: document.getElementById('hint').hidden }; })()")
        page.screenshot(path=f"{OUT}/landscape.png")
        res["errors"] = errs; res["viewport"] = vp
        b.close()
    print(json.dumps(res, indent=1))
run()
