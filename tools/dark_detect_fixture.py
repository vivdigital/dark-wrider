#!/usr/bin/env python3
"""Already-dark detection fixture: transparent body with a dark wrapper,
a covered light card background, content painted late, and light pages
(including one with a dark header) that must still be themed."""
import asyncio, json, os, shutil, sys, threading
from http.server import ThreadingHTTPServer, BaseHTTPRequestHandler
from urllib.parse import urlparse, parse_qs

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
try:
    from playwright.async_api import async_playwright
except Exception:
    sys.exit(3)

PHOTO = "data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' width='400' height='300'%3E%3Crect width='400' height='300' fill='%23b5651d'/%3E%3C/svg%3E"

MOCK = """
window.__store = {"darkWrider:meta": {defaults: {mode: "__MODE__"}}};
window.chrome = { storage: { sync: {
  get: async (k) => { const s = window.__store; if (k == null) return {...s}; const l = Array.isArray(k) ? k : [k]; const o = {}; for (const x of l) if (x in s) o[x] = s[x]; return o; },
  set: async () => {}, remove: async () => {} },
  local: { get: async () => ({}), set: async () => {}, remove: async () => {} },
  onChanged: { addListener(f) {} } },
  runtime: { sendMessage: async () => {}, onMessage: { addListener(f) { window.__msg = f; } } } };
"""

BASE = "html,body{margin:0;background:transparent;color:#000;font:16px sans-serif}"

def cards(bg):
    out = ""
    for i in range(3):
        out += ("<article class=card style='background:%s;position:relative;height:220px;margin:20px 140px'>"
                "<span class=photo style='position:absolute;inset:0;background-image:url(\"%s\");background-size:cover'></span>"
                "<a href='#' style='position:relative'>Story %d</a></article>" % (bg, PHOTO, i))
    return out

PAGES = {
  # Transparent html/body, black wrapper, white card backgrounds hidden under photos.
  "dark_wrapper": "<style>" + BASE + "</style><header style='height:60px;background:#fff'>Menu</header>"
     "<div class=wrap style='background:#000;color:#fff;min-height:100vh;padding-top:10px'>" + cards("#fff") + "</div>",
  # Same layout, but the wrapper is white: a light page that must be themed.
  "light_wrapper": "<style>" + BASE + "</style><header style='height:60px;background:#fff'>Menu</header>"
     "<div class=wrap style='background:#fff;color:#000;min-height:100vh;padding-top:10px'>" + cards("#fff") + "</div>",
  # Plain light page.
  "light": "<style>body{margin:0;background:#fff;color:#222;font:16px sans-serif}</style><h1>News</h1>"
     "<p>Some text on a light page.</p><div style='background:#f4f4f4;height:400px'>Panel</div>",
  # Light page with a dark header and dark footer band.
  "light_dark_header": "<style>body{margin:0;background:#fff;color:#222;font:16px sans-serif}</style>"
     "<header style='height:120px;background:#111;color:#fff'>Header</header><main style='height:600px'><p>Article text</p></main>"
     "<footer style='height:100px;background:#1a1a1a;color:#fff'>Footer</footer>",
  # Light at first; the dark wrapper is rendered by script after load.
  "late_paint": "<style>" + BASE + "</style><div id=root></div>"
     "<script>setTimeout(() => { document.getElementById('root').innerHTML = " + json.dumps(
       "<div class=wrap style='background:#000;color:#fff;min-height:100vh;padding-top:10px'>" + cards("#fff") + "</div>") + "; }, 1500)</script>",
  # Light at first; a late stylesheet turns the wrapper dark.
  "late_style": "<style>" + BASE + "</style><div class=wrap style='min-height:100vh;padding-top:10px'>" + cards("#fff") + "</div>"
     "<script>setTimeout(() => { const s = document.createElement('style'); s.textContent = '.wrap{background:#000;color:#fff}'; document.head.appendChild(s); }, 1500)</script>",
}

class Handler(BaseHTTPRequestHandler):
    def log_message(self, *args): pass
    def do_GET(self):
        u = urlparse(self.path)
        q = parse_qs(u.query)
        name = q.get("page", ["light"])[0]
        html = "<!doctype html><html><head><meta charset=utf-8></head><body>" + PAGES[name] + "</body></html>"
        data = html.encode()
        self.send_response(200)
        self.send_header("Content-Type", "text/html; charset=utf-8")
        self.send_header("Content-Length", str(len(data)))
        self.end_headers()
        self.wfile.write(data)

STATE = """() => { let st = null; if (window.__msg) window.__msg({type:'dw-get-state'}, {}, v => st = v);
  return { style: !!document.getElementById('dark-wrider-style'), filter: getComputedStyle(document.documentElement).filter,
           skipped: st && st.skippedDark, active: st && st.active }; }"""

async def main():
    server = ThreadingHTTPServer(("127.0.0.1", 0), Handler)
    threading.Thread(target=server.serve_forever, daemon=True).start()
    port = server.server_address[1]
    out = {}
    async with async_playwright() as p:
        browser = None
        chrome = shutil.which("google-chrome") or shutil.which("chromium") or shutil.which("chromium-browser")
        for kw in ([{"headless": True, "executable_path": chrome}] if chrome else []) + [{"headless": True}]:
            try:
                browser = await p.chromium.launch(**kw); break
            except Exception as e:
                print("launch failed:", e, file=sys.stderr)
        if browser is None:
            sys.exit(3)
        for mode in ("filter", "dynamic"):
            for name in PAGES:
                pg = await browser.new_page(viewport={"width": 1200, "height": 800})
                errors = []
                pg.on("pageerror", lambda e: errors.append(str(e)))
                await pg.add_init_script(MOCK.replace("__MODE__", mode))
                await pg.goto(f"http://127.0.0.1:{port}/?page={name}")
                await pg.add_script_tag(path=os.path.join(ROOT, "shared.js"))
                await pg.add_script_tag(path=os.path.join(ROOT, "content.js"))
                await pg.wait_for_timeout(1200)
                early = await pg.evaluate(STATE)
                await pg.wait_for_timeout(2500)
                late = await pg.evaluate(STATE)
                out[f"{name}_{mode}"] = {"early": early, "late": late, "errors": errors}
                await pg.close()
        await browser.close()
    server.shutdown()
    print(json.dumps(out))

asyncio.run(main())
