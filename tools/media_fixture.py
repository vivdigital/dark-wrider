#!/usr/bin/env python3
"""Filter-mode media fixture: checks that photos, video, canvas, embeds,
player frames, background images and shadow-DOM media are not left as
negatives, and that nested media is not inverted twice."""
import asyncio, io, json, os, shutil, sys, threading, http.server, functools
from playwright.async_api import async_playwright
from PIL import Image

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
CHROME = shutil.which("google-chrome") or shutil.which("chromium") or shutil.which("chromium-browser")

MOCK = """
window.__store = {"darkWrider:meta": {defaults: {mode: "filter"}}};
window.chrome = { storage: { sync: {
  get: async (k) => { const s = window.__store; if (k == null) return {...s}; const l = Array.isArray(k) ? k : [k]; const o = {}; for (const x of l) if (x in s) o[x] = s[x]; return o; },
  set: async () => {}, remove: async () => {} },
  local: { get: async () => ({}), set: async () => {} },
  onChanged: { addListener(f) { window.__chg = f; } } },
  runtime: { sendMessage: async () => {}, onMessage: { addListener() {} } } };
"""

# Solid orange block, easy to tell apart from its negative (blue).
def svg(color):
    return ("data:image/svg+xml;utf8,<svg xmlns='http://www.w3.org/2000/svg' width='200' height='120'>"
            "<rect width='200' height='120' fill='" + color + "'/></svg>")
ORANGE = svg("%23f28c28")

FRAME = """<!doctype html><html><body style="margin:0;background:#f28c28;height:100vh"></body></html>"""

PAGE = """<!doctype html><html><head><style>
body{background:#fff;color:#222;margin:0;font-family:sans-serif}
.box{width:200px;height:120px;display:inline-block;margin:4px;vertical-align:top}
iframe,object,embed{border:0}
.bg{background-image:url("__ORANGE__");background-size:cover}
.bgfig{background-image:url("__ORANGE__");background-size:cover}
.grad{background-image:linear-gradient(#ffffff,#eeeeee)}
</style></head><body>
<img class=box id=img src="__ORANGE__">
<picture id=pic><source srcset="__ORANGE__"><img class=box id=picimg src="__ORANGE__"></picture>
<video class=box id=vid></video>
<canvas class=box id=cv width=200 height=120></canvas>
<embed class=box id=emb type="image/svg+xml" src="__ORANGE__">
<object class=box id=obj type="image/svg+xml" data="__ORANGE__"></object>
<img class=box id=lazy data-src="__ORANGE__">
<iframe class=box id=samevideo src="/embed/video/player.html"></iframe>
<iframe class=box id=cross src="__CROSS__/frame.html"></iframe>
<iframe class=box id=samepage src="/plain.html"></iframe>
<div class="box bg" id=bg></div>
<figure class="box bgfig" id=bgfig></figure>
<div class="box grad" id=grad></div>
<div class="box bg" id=nestedbg><img id=nestedimg src="__ORANGE__" style="width:100px;height:60px"></div>
<div class=box id=shadowhost></div>
<div id=later></div>
</body></html>""".replace("__ORANGE__", ORANGE)

SETUP = """(() => {
  const cv = document.getElementById('cv');
  const c = cv.getContext('2d'); c.fillStyle = '#f28c28'; c.fillRect(0, 0, 200, 120);
  const host = document.getElementById('shadowhost');
  const sr = host.attachShadow({mode: 'open'});
  sr.innerHTML = '<video id=sv style="width:200px;height:120px;background:#f28c28"></video>';
})()"""

LATE = """(() => {
  const later = document.getElementById('later');
  later.innerHTML = '<iframe class=box id=lateframe src="/embed/video/player.html"></iframe>' +
    '<figure class="box bgfig" id=latebg></figure>';
  const lazy = document.getElementById('lazy');
  lazy.src = lazy.getAttribute('data-src');
  const sr = document.getElementById('shadowhost').shadowRoot;
  const v = document.createElement('canvas'); v.id = 'sc'; v.width = 200; v.height = 60;
  const c = v.getContext('2d'); c.fillStyle = '#f28c28'; c.fillRect(0, 0, 200, 60);
  sr.appendChild(v);
})()"""

INFO = """(() => {
  const f = (sel, root) => { const el = (root || document).querySelector(sel); return el ? getComputedStyle(el).filter : null; };
  const sr = document.getElementById('shadowhost').shadowRoot;
  return {
    html: f('html'), img: f('#img'), pic: f('#pic'), picimg: f('#picimg'), vid: f('#vid'), cv: f('#cv'),
    emb: f('#emb'), obj: f('#obj'), lazy: f('#lazy'), samevideo: f('#samevideo'), cross: f('#cross'), samepage: f('#samepage'),
    bg: f('#bg'), bgfig: f('#bgfig'), grad: f('#grad'), nestedbg: f('#nestedbg'), nestedimg: f('#nestedimg'),
    lateframe: document.getElementById('lateframe') ? f('#lateframe') : null,
    latebg: document.getElementById('latebg') ? f('#latebg') : null,
    shadowVideo: f('#sv', sr), shadowCanvas: document.getElementById('sc') ? f('#sc', sr) : null,
    shadowStyle: !!sr.querySelector('style[data-dw-shadow-media]'),
    classes: {
      samevideo: document.getElementById('samevideo').className, cross: document.getElementById('cross').className,
      samepage: document.getElementById('samepage').className, bgfig: document.getElementById('bgfig').className,
      nestedimg: document.getElementById('nestedimg').className
    }
  };
})()"""

class Quiet(http.server.SimpleHTTPRequestHandler):
    def log_message(self, *a): pass
    def do_GET(self):
        if self.path.startswith("/embed/video/"):
            body = FRAME.encode()
        elif self.path.startswith("/plain"):
            body = b"<!doctype html><html><body style='margin:0;background:#ffffff;height:100vh'>text</body></html>"
        else:
            body = FRAME.encode()
        self.send_response(200)
        self.send_header("Content-Type", "text/html")
        self.send_header("Content-Length", str(len(body)))
        self.end_headers()
        self.wfile.write(body)

def serve():
    srv = http.server.ThreadingHTTPServer(("127.0.0.1", 0), Quiet)
    threading.Thread(target=srv.serve_forever, daemon=True).start()
    return srv

def px(png, box):
    im = Image.open(io.BytesIO(png)).convert("RGB")
    x = int(box["x"] + box["width"] * 0.5)
    y = int(box["y"] + box["height"] * 0.5)
    return list(im.getpixel((x, y)))

async def pixels(pg, ids):
    shot = await pg.screenshot(full_page=True)
    out = {}
    for i in ids:
        loc = pg.locator("#" + i)
        if await loc.count() == 0:
            continue
        box = await loc.bounding_box()
        if box:
            out[i] = px(shot, box)
    # shadow video
    box = await pg.locator("#shadowhost").bounding_box()
    if box:
        out["shadowVideo"] = px(shot, {"x": box["x"], "y": box["y"], "width": box["width"], "height": 120})
    nb = await pg.locator("#nestedimg").bounding_box()
    if nb:
        out["nestedimg"] = px(shot, nb)
    return out

IDS = ["img", "picimg", "cv", "emb", "obj", "lazy", "samevideo", "cross", "samepage", "bg", "bgfig", "grad", "nestedbg", "lateframe", "latebg"]

async def main():
    a = serve(); b = serve()
    port, cross = a.server_address[1], b.server_address[1]
    page = PAGE.replace("__CROSS__", "http://localhost:%d" % cross)
    async with async_playwright() as p:
        browser = None
        for kw in ([{"headless": True, "executable_path": CHROME}] if CHROME else []) + [{"headless": True}]:
            try:
                browser = await p.chromium.launch(**kw); break
            except Exception as e:
                print("launch failed: %s" % e, file=sys.stderr)
        if browser is None:
            sys.exit(3)
        ctx = await browser.new_context(viewport={"width": 1200, "height": 900})
        await ctx.add_init_script(MOCK)
        pg = await ctx.new_page()
        await pg.goto("http://127.0.0.1:%d/page.html" % port)
        await pg.set_content(page)
        await pg.evaluate(SETUP)
        await pg.wait_for_timeout(500)
        out = {"beforePx": await pixels(pg, IDS)}
        await pg.add_script_tag(path=os.path.join(ROOT, "shared.js"))
        await pg.add_script_tag(path=os.path.join(ROOT, "content.js"))
        await pg.wait_for_timeout(1500)
        await pg.evaluate(LATE)
        await pg.wait_for_timeout(1500)
        out["filter"] = await pg.evaluate(INFO)
        out["filterPx"] = await pixels(pg, IDS)
        # Turn the extension off: classes and shadow styles must be removed.
        await pg.evaluate("window.__store['darkWrider:meta'] = { globalEnabled: false }; window.__chg({'darkWrider:meta': {}}, 'sync')")
        await pg.wait_for_timeout(800)
        out["off"] = await pg.evaluate(INFO)
        out["offPx"] = await pixels(pg, IDS)
        await browser.close()
    print(json.dumps(out))

asyncio.run(main())
