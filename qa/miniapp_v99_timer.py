# v99 timer QA (WebKit, local only): elapsed chip counts up and never shows a countdown, hides after 3 s, the orb shows it;
# a migrated desktop is followed automatically (screen-ping -> moved_to); session tiles show elapsed; launcher Resume.
import json, os, sys, time
from playwright.sync_api import sync_playwright
HERE = "/workspace/work/alienus_browser"; OUT = f"{HERE}/qa/v99timer"; os.makedirs(OUT, exist_ok=True)
src = open(f"{HERE}/qa/miniapp_v95.py").read()
TG = src.split('TG = """', 1)[1].split('"""', 1)[0]
RFB = open(f"{HERE}/qa/miniapp_webkit.py").read().split('RFB = """', 1)[1].split('"""', 1)[0]
iso = lambda s: time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime(time.time() - s))
HOME = {"engines": [{"id": "chrome", "label": "Google Chrome", "note": ""}], "exits": [{"id": "actions-direct", "health": "ok", "last_ip": "1.2.3.4", "health_at": None, "login": True}],
  "default": {"engine": "chrome", "exit": "actions-direct", "profile": "personal", "start": None}, "sessions": [],
  "limits": {"pool": 16, "text": "Up to 16 browsers at once (GitHub's free plan runs 20 jobs at a time; 16 are for browsers, shared with my own tasks). Each one is its own cloud machine (about a minute to start). It stays open as long as you use it."},
  "resume": {"tabs": 3, "at": iso(3600), "first": "https://itch.io/jams"}}
state = {"pings": 0, "auth": []}
def run():
    res = {}
    with sync_playwright() as p:
        b = p.webkit.launch()
        ctx = b.new_context(viewport={"width": 390, "height": 760}, device_scale_factor=2, is_mobile=True, has_touch=True)
        def route(r):
            u = r.request.url; H = {"access-control-allow-origin": "*"}
            j = lambda o, st=200: r.fulfill(status=st, body=json.dumps(o), content_type="application/json", headers=H)
            body = json.loads(r.request.post_data or "{}") if r.request.method == "POST" else {}
            if "telegram-web-app.js" in u: return r.fulfill(body=TG, content_type="application/javascript")
            if "route=screen-auth" in u:
                state["auth"].append(body.get("task"))
                return j({"task": body.get("task") or "t1", "wss": "wss://x", "full": "F", "view": "V", "mode": "control", "expires_at": iso(-20000), "started_at": iso(64 * 60 + 5), "desktop": True, "nav": True})
            if "route=screen-ping" in u:
                state["pings"] += 1
                return j({"ok": True, "moved_to": "t2" if state.get("move") and body.get("task") == "t1" else None})
            if "route=desk-home" in u:
                h = dict(HOME); h["sessions"] = [{"id": "t1", "label": "Google Chrome · Actions direct · my profile", "state": "open", "title": "itch.io", "url": "https://itch.io", "ip": "1.2.3.4", "thumb": None, "started_at": iso(64 * 60 + 5)}] if state.get("sess") else []
                return j(h)
            if "route=desk-launch" in u: state["launch"] = body; return j({"task": "t1", "label": "Google Chrome · Actions direct · my profile"})
            if "route=screen-tabs" in u: return j({"tabs": [], "url": ""})
            if "route=" in u: return j({"ok": True})
            if u.endswith("/novnc/core/rfb.js"): return r.fulfill(body=RFB, content_type="application/javascript")
            if u.startswith("https://app.test/screen/"):
                f = os.path.join(f"{HERE}/docs/screen", u.split("/screen/", 1)[1].split("?")[0] or "index.html")
                if os.path.isfile(f): return r.fulfill(path=f, content_type="application/javascript" if f.endswith(".js") else "text/css" if f.endswith(".css") else "text/html")
            return r.fulfill(status=404, body="")
        ctx.route("**/*", route)
        page = ctx.new_page(); errs = []; page.on("pageerror", lambda e: errs.append(str(e)))
        page.goto("https://app.test/screen/index.html?launch=1"); page.wait_for_timeout(800)
        res["launcher_limits"] = page.evaluate("document.getElementById('limits').textContent")
        res["resume_visible"] = page.evaluate("!document.getElementById('resumeBox').hidden && document.getElementById('resumeHint').textContent")
        page.screenshot(path=f"{OUT}/1_launcher_resume.png", full_page=True)
        page.tap("#resumeBtn"); page.wait_for_timeout(1200)
        res["resume_sent"] = state.get("launch")
        chip = page.evaluate("[document.getElementById('chip').textContent, document.getElementById('chip').className]")
        res["chip_on_open"] = chip
        page.screenshot(path=f"{OUT}/2_chip.png")
        page.wait_for_timeout(3400)
        res["chip_after_3s"] = page.evaluate("document.getElementById('chip').className")
        page.touchscreen.tap(200, 400); page.wait_for_timeout(300)  # a touch on the screen wakes the idle orb (by design)
        page.evaluate("document.getElementById('chip').classList.add('gone')")
        page.tap("#orb"); page.wait_for_timeout(300)
        res["chip_after_orb_tap"] = page.evaluate("[document.getElementById('chip').textContent, document.getElementById('chip').className]")
        page.screenshot(path=f"{OUT}/3_orb_tap.png")
        # sessions switcher shows elapsed
        state["sess"] = True
        page.tap("#menu [data-act=sess]"); page.wait_for_timeout(500)
        res["session_tile"] = page.evaluate("document.querySelector('#sessList .cap')?.textContent")
        page.screenshot(path=f"{OUT}/4_sessions.png")
        page.evaluate("document.getElementById('sessSheet').hidden = true")
        # migration: the next ping says moved_to t2 -> the app switches by itself
        state["move"] = True
        page.evaluate("document.dispatchEvent(new Event('visibilitychange'))"); page.wait_for_timeout(1500)
        res["auth_calls"] = state["auth"]; res["toast"] = page.evaluate("document.getElementById('toast').textContent")
        res["countdown_text_anywhere"] = page.evaluate("/\\d+:\\d\\d|Time is up|left/.test(document.body.innerText)")
        res["errors"] = errs
        b.close()
    ok = (not res["countdown_text_anywhere"] and "on Alienus Computer" in res["chip_on_open"][0] and res["chip_on_open"][0].split()[1:3] == ["1h", "04m"]
          and "gone" in res["chip_after_3s"] and "gone" not in res["chip_after_orb_tap"][1] and "⏱ 1h 04m" in (res["session_tile"] or "")
          and res["auth_calls"][-1] == "t2" and res["resume_sent"] == {"initData": res["resume_sent"]["initData"], "ticket": "", "resume": True} and not res["errors"] and not __import__("re").search(r"\d+ min\b", res["launcher_limits"]))
    res["ALL_OK"] = ok
    print(json.dumps(res, indent=1, ensure_ascii=False))
run()
