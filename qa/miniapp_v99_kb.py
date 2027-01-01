# v99 keyboard-guard QA (WebKit = iOS engine), local only. Real focus + typing into every real input while an iOS-style
# keyboard is simulated (the viewport shrinks by 300 px after focus, which fires visualViewport resize like iOS does).
# Usage: miniapp_v99_kb.py [screen_dir]   (default: docs/screen; pass /tmp/oldscreen to reproduce the bug on v92.2)
import json, os, sys
from playwright.sync_api import sync_playwright
HERE = "/workspace/work/alienus_browser"
SCREEN = sys.argv[1] if len(sys.argv) > 1 else f"{HERE}/docs/screen"
OUT = f"{HERE}/qa/v99kb"; os.makedirs(OUT, exist_ok=True)
sys.argv = sys.argv[:1]
src = open(f"{HERE}/qa/miniapp_v95.py").read()
TG = src.split('TG = """', 1)[1].split('"""', 1)[0]
RFB = open(f"{HERE}/qa/miniapp_webkit.py").read().split('RFB = """', 1)[1].split('"""', 1)[0]
HOME = {"engines": [{"id": "chrome", "label": "Google Chrome", "note": ""}, {"id": "webkit", "label": "WebKit (Safari engine)", "note": ""}],
  "exits": [{"id": "actions-direct", "health": "ok", "last_ip": "1.2.3.4", "health_at": None, "login": True}],
  "default": {"engine": "chrome", "exit": "actions-direct", "profile": "personal", "start": None}, "sessions": [],
  "limits": {"pool": 16, "minutes": 45, "text": "Up to 16 browsers at once (GitHub's free plan runs 20 jobs at a time; 16 are for browsers, shared with my own tasks). Each one is its own cloud machine (about a minute to start), a desktop lasts 45 min, and the machine is killed at 90 min."}}
W, H, KB = 390, 760, 300
def typed(page, sel, text, label, res):
    page.set_viewport_size({"width": W, "height": H}); page.wait_for_timeout(150)
    page.tap(sel); page.wait_for_timeout(120)
    page.keyboard.type(text[:2], delay=40)
    page.set_viewport_size({"width": W, "height": H - KB}); page.wait_for_timeout(500)   # the keyboard comes up
    page.keyboard.type(text[2:], delay=40); page.wait_for_timeout(400)
    v = page.evaluate(f"[document.querySelector('{sel}').value, document.activeElement === document.querySelector('{sel}')]")
    res[label] = {"value": v[0], "still_focused": v[1], "ok": v[0] == text and v[1]}
    page.screenshot(path=f"{OUT}/{label}.png")
    page.set_viewport_size({"width": W, "height": H}); page.wait_for_timeout(150)
def run():
    res = {}
    with sync_playwright() as p:
        b = p.webkit.launch()
        ctx = b.new_context(viewport={"width": W, "height": H}, device_scale_factor=2, is_mobile=True, has_touch=True)
        def route(r):
            u = r.request.url; Hh = {"access-control-allow-origin": "*"}
            j = lambda o, st=200: r.fulfill(status=st, body=json.dumps(o), content_type="application/json", headers=Hh)
            if "telegram-web-app.js" in u: return r.fulfill(body=TG, content_type="application/javascript")
            if "route=screen-auth" in u: return j({"task": "t1", "wss": "wss://x", "full": "F", "view": "V", "mode": "control", "expires_at": "2099-01-01T00:00:00Z", "started_at": "2027-01-01T09:00:00Z", "desktop": True, "nav": True})
            if "route=screen-tabs" in u: return j({"tabs": [{"i": 0, "title": "Home", "url": "about:blank", "active": True}], "url": ""})
            if "route=desk-home" in u: return j(HOME)
            if "route=vault-list" in u: return j({"logins": [], "keys": [], "signed": []})
            if "route=" in u: return j({"ok": True})
            if u.endswith("/novnc/core/rfb.js"): return r.fulfill(body=RFB, content_type="application/javascript")
            for base, root in (("https://app.test/screen/", SCREEN), ("https://app.test/vault/", f"{HERE}/docs/vault")):
                if u.startswith(base):
                    rel = u.split(base, 1)[1].split("?")[0] or "index.html"
                    f = os.path.join(root, rel)
                    if not os.path.isfile(f): f = os.path.join(f"{HERE}/docs/screen", rel)
                    if os.path.isfile(f): return r.fulfill(path=f, content_type="application/javascript" if f.endswith(".js") else "text/css" if f.endswith(".css") else "text/html")
            return r.fulfill(status=404, body="")
        ctx.route("**/*", route)
        page = ctx.new_page(); errs = []; page.on("pageerror", lambda e: errs.append(str(e)))
        page.goto("https://app.test/screen/index.html?launch=1"); page.wait_for_timeout(800)
        typed(page, "#startUrl", "quick.example.com/path", "launcher_start_page", res)
        page.tap("#profiles [data-profile=site]"); page.wait_for_timeout(200)
        typed(page, "#profSite", "itch.io", "launcher_site_field", res)
        res["limits_text"] = page.evaluate("document.getElementById('limits').textContent")
        # open the screen, then the address bar sheet
        page.fill("#startUrl", ""); page.tap("#launchBtn"); page.wait_for_timeout(1200)
        page.tap("#orb"); page.wait_for_timeout(300); page.tap("#menu [data-act=nav]"); page.wait_for_timeout(500)
        typed(page, "#url", "flow arena", "address_bar", res)
        # the remote keyboard (screen view) still works: Keyboard shows it, typing reaches the remote browser, Keyboard hides it
        page.evaluate("document.getElementById('navSheet').hidden = true"); page.wait_for_timeout(100)
        page.tap("#orb"); page.wait_for_timeout(250); page.tap("#menu [data-act=kb]"); page.wait_for_timeout(300)
        shown = page.evaluate("document.activeElement === document.getElementById('kb')")
        page.evaluate("__calls.length = 0"); page.keyboard.type("hi", delay=40); page.wait_for_timeout(200)
        keys = page.evaluate("__calls.filter(c => c[0] === 'key').length")
        page.tap("#orb"); page.wait_for_timeout(250); page.tap("#menu [data-act=kb]"); page.wait_for_timeout(400)
        hidden = page.evaluate("document.activeElement !== document.getElementById('kb') && document.getElementById('kb').readOnly")
        # iOS re-focusing the remote field unasked (in screen view) is still put away
        page.evaluate("const k = document.getElementById('kb'); k.readOnly = false; k.focus()"); page.wait_for_timeout(200)
        refocus_blocked = page.evaluate("document.activeElement !== document.getElementById('kb')")
        res["remote_keyboard"] = {"shown": shown, "keys_sent": keys, "hidden_after_toggle": hidden, "unasked_refocus_blocked": refocus_blocked, "ok": bool(shown and keys >= 2 and hidden and refocus_blocked)}
        # vault: login form + code form
        v = ctx.new_page(); v.on("pageerror", lambda e: errs.append("vault: " + str(e)))
        v.goto("https://app.test/vault/index.html"); v.wait_for_timeout(700); v.tap("#addLogin"); v.wait_for_timeout(300)
        typed(v, "#site", "itch.io", "vault_site", res); typed(v, "#username", "david@example.com", "vault_username", res); typed(v, "#password", "correct horse 9", "vault_password", res)
        c = ctx.new_page(); c.on("pageerror", lambda e: errs.append("code: " + str(e)))
        c.goto("https://app.test/vault/index.html?code=1&task=x&site=itch.io"); c.wait_for_timeout(700)
        typed(c, "#code", "482913", "code_form", res)
        res["errors"] = errs
        b.close()
    res["ALL_OK"] = all(x.get("ok") for k, x in res.items() if isinstance(x, dict))
    print(json.dumps(res, indent=1))
run()
