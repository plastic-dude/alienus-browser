# v95 Mini App QA (WebKit = iOS engine) at 390x664 portrait and 664x390 landscape, with a fake Telegram + fake noVNC. Local only.
import json, os, time, sys
from playwright.sync_api import sync_playwright
ROOT = "/workspace/work/alienus_browser/docs/screen"; OUT = "/workspace/work/alienus_browser/qa/v95"
os.makedirs(OUT, exist_ok=True)
TG = """window.__tg = { back: null, settings: null, popup: null, backShown: false, settingsShown: false, main: 0 };
window.Telegram = { WebApp: { initData: 'query_id=x&user=%7B%22id%22%3A1%7D&auth_date=1&hash=' + 'a'.repeat(64), version: '8.0', ready(){}, expand(){}, close(){ window.__closed = true; },
  themeParams: { bg_color: '#17212b', text_color: '#f5f5f5', hint_color: '#708499', button_color: '#5288c1', button_text_color: '#ffffff', secondary_bg_color: '#232e3c' },
  safeAreaInset: { top: 0 }, contentSafeAreaInset: { top: 0 },
  isVersionAtLeast(){ return true; }, onEvent(){}, HapticFeedback: { impactOccurred(){}, notificationOccurred(){} }, CloudStorage: { setItem(){}, getItems(k, cb){ cb(null, {}); } },
  BackButton: { show(){ __tg.backShown = true; }, hide(){}, onClick(f){ __tg.back = f; } }, SettingsButton: { show(){ __tg.settingsShown = true; }, hide(){}, onClick(f){ __tg.settings = f; } },
  MainButton: { setParams(){ __tg.main++; }, onClick(){}, show(){ __tg.main++; } }, showPopup(p, cb){ __tg.popup = p; }, showConfirm(t, cb){ cb(true); } } };"""
RFB = open("/workspace/work/alienus_browser/qa/miniapp_webkit.py").read().split('RFB = """',1)[1].split('"""',1)[0]
RFB = RFB.replace("c.style.background = '#0a7'", "c.style.background = 'linear-gradient(135deg,#1d2b45,#3a5f8f)'")
exp = lambda: time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime(time.time() + 1800))
HOME = {"engines": [{"id": "chrome", "label": "Google Chrome", "note": ""}, {"id": "chromium", "label": "Chromium", "note": ""}, {"id": "firefox", "label": "Firefox", "note": ""}, {"id": "webkit", "label": "WebKit (Safari engine)", "note": ""}],
  "exits": [{"id": "actions-direct", "health": "ok", "last_ip": "20.55.12.7", "health_at": "2027-01-01T07:10:00Z", "login": True}, {"id": "actions-warp", "health": "ok", "last_ip": "104.28.9.3", "health_at": "2027-01-01T07:10:00Z", "login": True}, {"id": "actions-tor", "health": "down", "last_ip": None, "health_at": "2027-01-01T07:10:00Z", "login": False}],
  "default": {"engine": "chrome", "exit": "actions-direct", "profile": "personal", "start": None},
  "sessions": [{"id": "t1", "label": "Google Chrome · Actions direct · personal profile", "state": "open", "title": "itch.io", "url": "https://itch.io/", "ip": "20.55.12.7", "thumb": None}, {"id": "t2", "label": "Firefox · WARP · fresh profile", "state": "booting", "title": "", "url": "", "ip": None, "thumb": None}],
  "limits": {"pool": 16, "minutes": 45, "text": "Up to 16 browsers at once (GitHub's free plan runs 20 jobs at a time; 16 are for browsers, shared with my own tasks). Each one is its own cloud machine (about a minute to start), a desktop lasts 45 min, and the machine is killed at 90 min."}}
NAV = []
def mk(page_url, size, name, land=False):
    pass
def run():
    res = {}
    with sync_playwright() as p:
        b = p.webkit.launch()
        for label, vp in [("portrait", {"width": 390, "height": 664}), ("landscape", {"width": 664, "height": 390})]:
            ctx = b.new_context(viewport=vp, device_scale_factor=2, is_mobile=True, has_touch=True)
            def route(r):
                u = r.request.url; H = {"access-control-allow-origin": "*"}
                j = lambda o, st=200: r.fulfill(status=st, body=json.dumps(o), content_type="application/json", headers=H)
                if "telegram-web-app.js" in u: return r.fulfill(body=TG, content_type="application/javascript")
                if "route=screen-auth" in u: return j({"task": "t1", "wss": "wss://x.trycloudflare.com", "full": "FULL", "view": "VIEW", "mode": "control", "expires_at": exp(), "desktop": True, "nav": True})
                if "route=screen-tabs" in u: return j({"tabs": [{"i": 0, "title": "itch.io - indie games", "url": "https://itch.io/", "active": True}, {"i": 1, "title": "GitHub", "url": "https://github.com/", "active": False}], "url": "https://itch.io/"})
                if "route=screen-nav" in u: NAV.append(json.loads(r.request.post_data)); return j({"ok": True})
                if "route=desk-home" in u: return j(HOME)
                if "route=desk-launch" in u: return j({"task": "t1", "label": "Firefox · Tor · fresh profile"})
                if "route=screen-done" in u or "route=screen-mode" in u or "route=desk-close" in u: return j({"ok": True})
                if u.endswith("/novnc/core/rfb.js"): return r.fulfill(body=RFB, content_type="application/javascript")
                if u.startswith("https://app.test/screen/"):
                    f = os.path.join(ROOT, u.split("/screen/", 1)[1].split("?")[0] or "index.html")
                    if os.path.isfile(f): return r.fulfill(path=f, content_type="application/javascript" if f.endswith(".js") else "text/css" if f.endswith(".css") else "text/html")
                return r.fulfill(status=404, body="")
            ctx.route("**/*", route)
            page = ctx.new_page(); errs = []; page.on("pageerror", lambda e: errs.append(str(e)))
            # 1. launcher
            page.goto("https://app.test/screen/index.html?launch=1"); page.wait_for_timeout(700)
            page.screenshot(path=f"{OUT}/{label}_1_launcher.png")
            page.click("#engines button[data-id=firefox]"); page.click("#exits .exit[data-id=actions-tor]"); page.click("#profiles [data-profile=fresh]")
            page.screenshot(path=f"{OUT}/{label}_1b_launcher_picked.png", full_page=True)
            page.click("#launchBtn"); page.wait_for_timeout(900)
            r = page.evaluate("""(() => { const w = document.getElementById('wrap').getBoundingClientRect(); const o = document.getElementById('orb').getBoundingClientRect();
              return { wrap: [w.top, w.height, innerHeight], orb: [Math.round(o.x), Math.round(o.y), o.width], chip: document.getElementById('chip').className, back: __tg.backShown, settings: __tg.settingsShown, main: __tg.main, launcher: document.getElementById('launcher').hidden }; })()""")
            res[label + "_screen"] = r
            page.screenshot(path=f"{OUT}/{label}_2_screen_chip.png")
            page.wait_for_timeout(3400)
            res[label + "_idle"] = page.evaluate("[document.getElementById('orb').className, document.getElementById('chip').className]")
            page.screenshot(path=f"{OUT}/{label}_3_screen_idle.png")
            # tap next to the orb -> it slides away
            o = page.evaluate("(() => { const r = document.getElementById('orb').getBoundingClientRect(); return [r.x + 20, r.y + 20]; })()")
            page.touchscreen.tap(o[0] - 30, o[1]); page.wait_for_timeout(400)
            o2 = page.evaluate("(() => { const r = document.getElementById('orb').getBoundingClientRect(); return [r.x + 20, r.y + 20]; })()")
            res[label + "_dodge"] = [o, o2]
            page.tap("#orb"); page.wait_for_timeout(300)
            res[label + "_menu"] = page.evaluate("(() => { const m = document.getElementById('menu').getBoundingClientRect(); return [m.x, m.y, m.width, m.height, innerWidth]; })()")
            page.screenshot(path=f"{OUT}/{label}_4_menu.png")
            page.tap("#menu [data-act=nav]"); page.wait_for_timeout(500)
            page.screenshot(path=f"{OUT}/{label}_5_address_tabs.png")
            page.fill("#url", "flow arena"); page.press("#url", "Enter"); page.wait_for_timeout(300)
            res[label + "_nav"] = NAV[-1] if NAV else None
            page.tap("#orb"); page.wait_for_timeout(200); page.tap("#menu [data-act=sess]"); page.wait_for_timeout(500)
            page.screenshot(path=f"{OUT}/{label}_6_sessions.png")
            page.evaluate("__tg.settings && __tg.settings()"); res[label + "_popup"] = page.evaluate("__tg.popup && __tg.popup.buttons.map(b => b.text)")
            res[label + "_errors"] = errs
            ctx.close()
        b.close()
    print(json.dumps(res, indent=1))
run()
