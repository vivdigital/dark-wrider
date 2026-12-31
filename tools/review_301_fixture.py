#!/usr/bin/env python3
"""Browser fixture for tests/review-301.test.js.

Exercises Dark Wrider review fixes in headless Chrome and prints one JSON line.
Exit code 3 means Chrome/Playwright is unavailable.
"""
import asyncio, json, os, shutil, sys

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
try:
    from playwright.async_api import async_playwright
except Exception:
    sys.exit(3)

CHROME = shutil.which("google-chrome") or shutil.which("chromium") or shutil.which("chromium-browser")

MOCK = """
(() => {
  window.__store = window.__store || {"darkWrider:meta": {defaults: {mode: "dynamic"}}};
  window.__local = window.__local || {};
  window.chrome = { storage: {
    sync: {
      get: async (k) => { const s = window.__store; if (k == null) return {...s}; const l = Array.isArray(k) ? k : [k]; const o = {}; for (const x of l) if (x in s) o[x] = s[x]; return o; },
      set: async (items) => { Object.assign(window.__store, items); },
      remove: async (ks) => { for (const k of [].concat(ks)) delete window.__store[k]; }
    },
    local: {
      get: async () => ({...window.__local}),
      set: async (o) => { Object.assign(window.__local, o); },
      remove: async (ks) => { for (const k of [].concat(ks)) delete window.__local[k]; }
    },
    onChanged: { addListener(f) { window.__chg = f; } }
  }, runtime: { sendMessage: async () => {}, onMessage: { addListener() {} } } };
})();
"""

COLOR = """
window.__cv = document.createElement('canvas'); __cv.width = __cv.height = 1;
window.__cx = __cv.getContext('2d', {willReadFrequently: true});
window.toRGB = (c) => { __cx.clearRect(0,0,1,1); __cx.fillStyle = '#000'; __cx.fillStyle = c; __cx.fillRect(0,0,1,1); const d = __cx.getImageData(0,0,1,1).data; return [d[0], d[1], d[2], d[3]/255]; };
window.lum = (c) => { const [r,g,b] = toRGB(c).map(v => { v /= 255; return v <= 0.03928 ? v/12.92 : Math.pow((v+0.055)/1.055, 2.4); }); return 0.2126*r + 0.7152*g + 0.0722*b; };
window.contrast = (a, b) => { const x = lum(a), y = lum(b); return Math.round(((Math.max(x,y)+0.05)/(Math.min(x,y)+0.05))*100)/100; };
window.effBg = (el) => { for (let n = el; n; n = n.parentElement) { const c = getComputedStyle(n).backgroundColor; if (toRGB(c)[3] > 0.5) return c; } return 'rgb(255,255,255)'; };
window.info = (sel) => { const el = document.querySelector(sel); const cs = getComputedStyle(el); const bg = effBg(el); return { color: cs.color, bg, contrast: contrast(cs.color, bg) }; };
"""

OKLCH = """<!doctype html><html><head><style>
:root{--bg: oklch(1 0 0); --fg: oklch(0.21 0.03 260); --card: oklch(0.97 0.01 260)}
body{background:var(--bg);color:var(--fg);font:16px sans-serif}
h1{color:oklch(0.25 0.05 250)}
.card{background:var(--card);padding:20px}
.card p{color:oklch(0.3 0.02 260)}
.lab{color:lab(20% 5 -10)}
.lch{color:lch(25% 20 250)}
.oklab{color:oklab(0.25 0.01 -0.03)}
.cs{color:color(display-p3 0.1 0.1 0.2)}
</style></head><body>
<h1 id=h1>Heading</h1>
<div class=card id=card><p id=cp>Card text</p></div>
<p class=lab id=lab>lab</p><p class=lch id=lch>lch</p><p class=oklab id=oklab>oklab</p><p class=cs id=cs>p3</p>
</body></html>"""

TABS = """<!doctype html><html><head><style>
body{background:#fff;color:#222}
.tab{display:inline-block;padding:8px 16px;background:#eee;color:#333;cursor:pointer}
.tab.selected{background:rgb(30, 90, 220);color:#fff}
</style></head><body>
<div id=t1 class="tab selected">One</div><div id=t2 class="tab">Two</div>
</body></html>"""

LINKS = """<!doctype html><html><head><style>
body{background:#fff;color:#222}
a.cart{display:inline-block;background:#ffd814;color:#0f1111;padding:8px 16px;border-radius:8px}
a.plain{color:#1a0dab}
.yellow{background:#ffe680;padding:10px}
</style></head><body>
<a id=cart class=cart href="#">Add to cart</a>
<p><a id=plain class=plain href="#">plain link</a></p>
<div class=yellow><a id=inyellow href="#">link on yellow panel</a></div>
</body></html>"""

BUDGET = """<!doctype html><html><body style="background:#fff;color:#111">
<div id=host></div>
<p id=late style="background:#ffffff;color:#111111">late row</p>
</body></html>"""

async def inject(pg):
    await pg.add_script_tag(path=os.path.join(ROOT, "shared.js"))
    await pg.add_script_tag(path=os.path.join(ROOT, "content.js"))
    await pg.wait_for_timeout(1400)

async def main():
    out = {}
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
                print(e, file=sys.stderr)
        if browser is None:
            sys.exit(3)
        ctx = await browser.new_context(viewport={"width": 1000, "height": 800})
        await ctx.add_init_script(MOCK)

        pg = await ctx.new_page()
        await pg.set_content(OKLCH)
        await inject(pg)
        out["oklch"] = await pg.evaluate(COLOR + "Object.fromEntries(['#h1','#cp','#card','#lab','#lch','#oklab','#cs'].map(s => [s, info(s)]))")
        await pg.close()

        t = await ctx.new_page()
        await t.set_content(TABS)
        await inject(t)
        # Select the other tab while the pointer is over it, as a click does.
        await t.hover("#t2")
        await t.evaluate("document.getElementById('t1').classList.remove('selected'); document.getElementById('t2').classList.add('selected');")
        await t.wait_for_timeout(300)
        out["tabsWhileHovered"] = await t.evaluate(COLOR + "({t2: info('#t2')})")
        await t.mouse.move(900, 700)
        await t.wait_for_timeout(1100)
        out["tabsAfter"] = await t.evaluate(COLOR + "({t1: info('#t1'), t2: info('#t2')})")
        await t.close()

        for mode in ("dynamic", "filter"):
            l = await ctx.new_page()
            await l.set_content(LINKS)
            await l.evaluate("m => window.__store['darkWrider:site:' + location.hostname] = { enabled: true, mode: m }", mode)
            await inject(l)
            out["links_" + mode] = await l.evaluate(COLOR + "Object.fromEntries(['#cart','#plain','#inyellow'].map(s => [s, info(s)]))")
            out["linksMarked_" + mode] = await l.evaluate("({cart: document.getElementById('cart').hasAttribute('data-dw-link-bg'), plain: document.getElementById('plain').hasAttribute('data-dw-link-bg')})")
            await l.evaluate("window.__store['darkWrider:meta'] = { globalEnabled: false, defaults: {mode: 'dynamic'} }; window.__chg({'darkWrider:meta': {}}, 'sync')")
            await l.wait_for_timeout(500)
            out["linksOff_" + mode] = await l.evaluate("document.querySelectorAll('[data-dw-link-bg]').length")
            await l.close()

        # Flash flag: unthemed visit stores nothing; themed visit stores true; turning off removes it.
        f = await ctx.new_page()
        await f.route("https://flash-off.example/**", lambda route: route.fulfill(status=200, content_type="text/html", body="<html><body style='background:#fff;color:#111'>off</body></html>"))
        await f.goto("https://flash-off.example/")
        await f.evaluate("window.__store['darkWrider:site:flash-off.example'] = { enabled: false }")
        await inject(f)
        out["flashOff"] = await f.evaluate("Object.keys(window.__local)")
        await f.close()

        f = await ctx.new_page()
        await f.route("https://flash-on.example/**", lambda route: route.fulfill(status=200, content_type="text/html", body="<html><body style='background:#fff;color:#111'>on</body></html>"))
        await f.goto("https://flash-on.example/")
        await inject(f)
        out["flashOn"] = await f.evaluate("({...window.__local})")
        await f.evaluate("window.__store['darkWrider:meta'] = { globalEnabled: false, defaults: {mode: 'dynamic'} }; window.__chg({'darkWrider:meta': {}}, 'sync')")
        await f.wait_for_timeout(500)
        out["flashAfterOff"] = await f.evaluate("Object.keys(window.__local)")
        await f.close()

        # Budget: theme many rows, remove them, then add a late light row.
        b = await ctx.new_page()
        await b.set_content(BUDGET)
        await inject(b)
        await b.evaluate("""(() => {
          const host = document.getElementById('host');
          const frag = document.createDocumentFragment();
          for (let i = 0; i < 9200; i++) {
            const d = document.createElement('div');
            d.style.background = '#ffffff';
            d.style.color = '#111111';
            d.textContent = 'row ' + i;
            frag.appendChild(d);
          }
          host.appendChild(frag);
        })()""")
        await b.wait_for_timeout(6000)
        await b.evaluate("document.getElementById('host').replaceChildren()")
        await b.wait_for_timeout(800)
        await b.evaluate("""(() => {
          const d = document.createElement('div');
          d.id = 'after';
          d.style.background = '#ffffff';
          d.style.color = '#111111';
          d.textContent = 'after churn';
          document.body.appendChild(d);
        })()""")
        await b.wait_for_timeout(2000)
        out["budget"] = await b.evaluate(COLOR + "info('#after')")
        await b.close()

        await browser.close()
    print(json.dumps(out))

asyncio.run(main())
