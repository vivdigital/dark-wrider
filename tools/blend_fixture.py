#!/usr/bin/env python3
"""Browser fixture for tests/blend.test.js.

Loads shared.js + content.js into headless Chromium on a retail-style
product card page (light-gray #f5f5f5 cards, bright product photos with
mix-blend-mode multiply/darken/color-burn on the <img>, on a wrapper
<div>, inline !important, and a background-image), measures computed
blend modes and rendered pixels, toggles Dark Wrider off, and prints one
JSON line. Exit code 3 means Chromium/Playwright is unavailable.
"""
import asyncio, io, json, os, shutil, sys

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))

try:
    from playwright.async_api import async_playwright
    from PIL import Image
except Exception:
    sys.exit(3)

CHROME = shutil.which("google-chrome") or shutil.which("chromium") or shutil.which("chromium-browser")

MOCK = """
// These fixtures exercise Dynamic mode, as stored by an existing user.
window.__store = {"darkWrider:meta": {defaults: {mode: "dynamic"}}};
window.chrome = { storage: { sync: {
  get: async (k) => { const s = window.__store; if (k == null) return {...s}; const l = Array.isArray(k) ? k : [k]; const o = {}; for (const x of l) if (x in s) o[x] = s[x]; return o; },
  set: async () => {}, remove: async () => {} },
  local: { get: async () => ({}), set: async () => {} },
  onChanged: { addListener(f) { window.__chg = f; } } },
  runtime: { sendMessage: async () => {}, onMessage: { addListener() {} } } };
"""

# Bright product photo: orange/blue product on a white background (SVG data URI).
PHOTO = ("data:image/svg+xml;utf8,<svg xmlns='http://www.w3.org/2000/svg' width='160' height='120'>"
         "<rect width='160' height='120' fill='white'/>"
         "<rect x='30' y='20' width='100' height='80' fill='%23f28c28'/>"
         "<rect x='55' y='40' width='50' height='40' fill='%232a6fdb'/></svg>")

PAGE = """<!doctype html><html><head><style>
body{background:#fff;color:#222;font-family:sans-serif;margin:0;padding:16px}
.card{background:#f5f5f5;padding:12px;width:184px;display:inline-block;vertical-align:top;margin:6px}
.card img{width:160px;height:120px;display:block}
.blend-img img{mix-blend-mode:multiply}
.blend-wrap .wrap{mix-blend-mode:multiply}
.blend-darken .wrap{mix-blend-mode:darken}
.blend-burn img{mix-blend-mode:color-burn}
.bgphoto{width:160px;height:120px;background-image:url("__PHOTO__");background-size:cover;background-color:#f5f5f5;background-blend-mode:multiply}
</style></head><body>
<div class="card blend-img" id="c1"><img id="img1" src="__PHOTO__" alt=""><p>Multiply on img</p></div>
<div class="card blend-wrap" id="c2"><div class="wrap" id="wrap2"><img id="img2" src="__PHOTO__" alt=""></div><p>Multiply on wrapper</p></div>
<div class="card" id="c3"><img id="img3" src="__PHOTO__" alt="" style="mix-blend-mode:multiply !important"><p>Inline important</p></div>
<div class="card blend-darken" id="c4"><a class="wrap" id="wrap4" href="#"><img id="img4" src="__PHOTO__" alt=""></a><p>Darken on link wrapper</p></div>
<div class="card blend-burn" id="c5"><img id="img5" src="__PHOTO__" alt=""><p>Color-burn on img</p></div>
<div class="card" id="c6"><div class="bgphoto" id="bg6"></div><p>Background multiply</p></div>
<div class="card" id="c7"><img id="img7" src="__PHOTO__" alt=""><p>Plain image</p></div>
</body></html>""".replace("__PHOTO__", PHOTO)

MEASURE = """(() => {
  const ids = ['img1','wrap2','img2','img3','wrap4','img5','bg6','img7','c1','c2'];
  const o = {};
  for (const id of ids) {
    const el = document.getElementById(id);
    const cs = getComputedStyle(el);
    o[id] = { mix: cs.mixBlendMode, bgBlend: cs.backgroundBlendMode, inline: el.getAttribute('style'), bg: cs.backgroundColor };
  }
  o.styleTag = !!document.getElementById('dark-wrider-style');
  o.fixed = [...document.querySelectorAll('[data-dw-fixed]')].map(e => e.id);
  return o;
})()"""

def sample(png, box, fx, fy):
    im = Image.open(io.BytesIO(png)).convert("RGB")
    x = int(box["x"] + box["width"] * fx)
    y = int(box["y"] + box["height"] * fy)
    return list(im.getpixel((x, y)))

async def pixels(pg):
    out = {}
    for id in ["img1", "img2", "img3", "img4", "img5", "bg6", "img7"]:
        box = await pg.locator("#" + id).bounding_box()
        shot = await pg.screenshot()
        out[id] = {
            "product": sample(shot, box, 0.30, 0.5),   # orange product body
            "photoBg": sample(shot, box, 0.08, 0.5),   # white photo background
        }
    return out

async def main():
    async with async_playwright() as p:
        browser = None
        attempts = []
        if CHROME:
            attempts.append({"headless": True, "executable_path": CHROME})
        attempts.append({"headless": True})
        for kw in attempts:
            try:
                browser = await p.chromium.launch(**kw)
                break
            except Exception as e:
                print(f"launch failed: {e}", file=sys.stderr)
        if browser is None:
            sys.exit(3)
        ctx = await browser.new_context(viewport={"width": 1500, "height": 500})
        await ctx.add_init_script(MOCK)
        pg = await ctx.new_page()
        await pg.set_content(PAGE)
        await pg.wait_for_timeout(300)
        out = {"before": await pg.evaluate(MEASURE), "beforePx": await pixels(pg)}
        await pg.add_script_tag(path=os.path.join(ROOT, "shared.js"))
        await pg.add_script_tag(path=os.path.join(ROOT, "content.js"))
        await pg.wait_for_timeout(1500)
        out["dynamic"] = await pg.evaluate(MEASURE)
        out["dynamicPx"] = await pixels(pg)
        await pg.evaluate("window.__store['darkWrider:meta'] = { globalEnabled: false }; window.__chg({'darkWrider:meta': {}}, 'sync')")
        await pg.wait_for_timeout(800)
        out["off"] = await pg.evaluate(MEASURE)
        out["offPx"] = await pixels(pg)
        await browser.close()
    print(json.dumps(out))

asyncio.run(main())
