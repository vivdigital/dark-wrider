"""Browser fixture for the simplified Dark Wrider popup."""
import asyncio, json, os, shutil, sys, threading
from http.server import ThreadingHTTPServer, BaseHTTPRequestHandler
from urllib.parse import urlparse, urlencode

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
try:
    from playwright.async_api import async_playwright
except Exception:
    sys.exit(3)

MOCK = r"""
(() => {
 const clone = v => v === undefined ? undefined : JSON.parse(JSON.stringify(v));
 const params = new URLSearchParams(location.search);
 const load = name => JSON.parse(sessionStorage.getItem(name) || "{}");
 const data = {sync: load("sync"), local: load("local")};
 if (!sessionStorage.getItem("initialized")) {
   data.sync = JSON.parse(params.get("initial") || "{}");
   sessionStorage.setItem("initialized", "1");
 }
 const listeners = [];
 const persist = area => sessionStorage.setItem(area, JSON.stringify(data[area]));
 persist("sync");
 const area = name => ({
   async get(keys) {
     if (keys == null) return clone(data[name]);
     const out = {};
     for (const k of Array.isArray(keys) ? keys : [keys]) if (k in data[name]) out[k] = clone(data[name][k]);
     return out;
   },
   async set(items) {
     const changes = {};
     for (const [k,v] of Object.entries(items)) { changes[k] = {newValue: clone(v)}; data[name][k] = clone(v); }
     persist(name);
     setTimeout(() => listeners.forEach(f => f(changes, name)), 0);
   },
   async remove(keys) {
     const changes = {};
     for (const k of Array.isArray(keys) ? keys : [keys]) { delete data[name][k]; changes[k] = {}; }
     persist(name);
     setTimeout(() => listeners.forEach(f => f(changes, name)), 0);
   }
 });
 const opened = [];
 const host = params.get("host") || "example.com";
 window.__opened = opened;
 window.__data = data;
 window.chrome = {
   storage: {sync: area("sync"), local: area("local"), onChanged: {addListener: f => listeners.push(f)}},
   runtime: {onMessage: {addListener() {}}},
   tabs: {
     query: async () => [{id: 1, url: host === "none" ? "chrome://settings" : "https://" + host + "/private?q=1"}],
     sendMessage: async () => ({active: true}),
     create: async o => { opened.push(o.url); }
   }
 };
})();
"""
class Handler(BaseHTTPRequestHandler):
    def log_message(self, *args): pass
    def do_GET(self):
        name = urlparse(self.path).path.lstrip("/")
        if name not in ("popup.html", "popup.js", "popup.css", "shared.js"):
            self.send_error(404); return
        data = open(os.path.join(ROOT, name), "rb").read()
        if name == "popup.html":
            data = data.replace(b'<script src="review-prompt.js">' + b'</script>', b"")
        ct = {"html": "text/html; charset=utf-8", "css": "text/css", "js": "application/javascript"}[name.split(".")[-1]]
        self.send_response(200)
        self.send_header("Content-Type", ct)
        self.send_header("Content-Length", str(len(data)))
        self.end_headers()
        self.wfile.write(data)

STATE = """() => {
 const $ = id => document.getElementById(id);
 return {
   site: window.__data.sync["darkWrider:site:example.com"] || null,
   other: window.__data.sync["darkWrider:site:other.com"] || null,
   meta: window.__data.sync["darkWrider:meta"] || {},
   selected: [...document.querySelectorAll("#looks button")].filter(b => b.classList.contains("active")).map(b => b.dataset.look),
   pressed: [...document.querySelectorAll("#looks button")].filter(b => b.getAttribute("aria-pressed") === "true").map(b => b.dataset.look),
   custom: !$("looks-custom").hidden,
   brightness: Number($("brightness").value),
   contrast: Number($("contrast").value),
   warmth: Number($("warmth").value),
   dim: Number($("dim").value)
 };
}"""

async def main():
    server = ThreadingHTTPServer(("127.0.0.1", 0), Handler)
    threading.Thread(target=server.serve_forever, daemon=True).start()
    base = "http://127.0.0.1:%d/popup.html" % server.server_address[1]
    out = {}
    errors = []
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

        async def open_popup(host="example.com", initial=None):
            ctx = await browser.new_context(viewport={"width": 340, "height": 1000}, reduced_motion="reduce")
            await ctx.add_init_script(MOCK)
            pg = await ctx.new_page()
            pg.set_default_timeout(5000)
            pg.on("pageerror", lambda e: errors.append(str(e)))
            await pg.goto(base + "?" + urlencode({"host": host, "initial": json.dumps(initial or {})}))
            await pg.wait_for_function("document.getElementById('site-name').textContent !== '—'")
            await pg.wait_for_timeout(100)
            return ctx, pg

        initial = {
            "darkWrider:site:example.com": {"enabled": True, "mode": "filter", "customCss": "body { color: red; }"},
            "darkWrider:site:other.com": {"enabled": True, "mode": "dynamic", "brightness": 80}
        }
        ctx, pg = await open_popup(initial=initial)
        state = lambda: pg.evaluate(STATE)
        settle = lambda: pg.wait_for_timeout(120)

        out["default"] = await state()
        out["layout"] = await pg.evaluate("""() => {
          const $ = id => document.getElementById(id);
          const visible = el => !!(el && el.checkVisibility());
          const buttons = [...document.querySelectorAll("#looks button")];
          const active = getComputedStyle(document.querySelector("#looks button.active"));
          return {
            top: ["site-enabled","site-status","tabs"].every(id => visible($(id))),
            sliders: [...document.querySelectorAll("input[type=range]")].filter(visible).map(e => e.id),
            fineOpen: $("fine-tune").open,
            fine: [...$("fine-tune").querySelectorAll("input[id], #mode, button[id]")].map(e => e.id),
            looks: buttons.map(b => b.textContent),
            tops: buttons.map(b => Math.round(b.getBoundingClientRect().top)),
            fits: buttons.every(b => b.scrollWidth <= b.clientWidth + 1 && b.getBoundingClientRect().right <= 320),
            radius: getComputedStyle($("looks")).borderRadius,
            activeBg: active.backgroundColor,
            activeShadow: active.textShadow,
            cssInSettings: !!$("tab-settings").querySelector("#custom-css") && !!$("tab-settings").querySelector("#save-css"),
            reportInFooter: !!document.querySelector("body > footer #report-box"),
            reportVisible: visible(document.querySelector("#report-box > summary")),
            reportFont: parseFloat(getComputedStyle(document.querySelector("#report-box > summary")).fontSize),
            reportTop: document.querySelector("#report-box").getBoundingClientRect().top,
            controlsBottom: $("controls").getBoundingClientRect().bottom
          };
        }""")

        out["looks"] = {}
        for name in ["soft", "deep", "black", "balanced"]:
            await pg.click('[data-look="%s"]' % name)
            await settle()
            out["looks"][name] = await state()

        await pg.evaluate("""() => {
          const el = document.getElementById("brightness");
          el.value = 120;
          el.dispatchEvent(new Event("input", {bubbles: true}));
        }""")
        out["custom"] = await state()
        # Choosing a look immediately after a pending slider change must win.
        await pg.click('[data-look="soft"]')
        await pg.wait_for_timeout(450)
        out["after_pending"] = await state()

        await pg.click("#fine-tune > summary")
        await settle()
        out["fine"] = await pg.evaluate("""() => ({
          open: document.getElementById("fine-tune").open,
          visible: ["contrast","grayscale","sepia","warmth","saturation","dim","reset-site","apply-all"]
            .filter(id => document.getElementById(id).getClientRects().length),
          engine: document.getElementById("mode").getClientRects().length > 0,
          saved: window.__data.local["darkWrider:fineTuneOpen"]
        })""")
        await pg.reload()
        await settle()
        out["fine_restored"] = await pg.evaluate("document.getElementById('fine-tune').open")

        await pg.click('[data-mode="dynamic"]')
        await settle()
        out["engine"] = await state()
        await pg.click('[data-look="black"]')
        await settle()

        await pg.click('[data-tab="settings"]')
        out["css_before"] = await pg.evaluate("""() => ({
          visible: document.getElementById("custom-css").getClientRects().length > 0,
          value: document.getElementById("custom-css").value,
          site: document.getElementById("custom-css-site").textContent
        })""")
        await pg.fill("#custom-css", "main { outline: 0; }")
        await pg.click("#save-css")
        await settle()
        out["css_after"] = await state()

        await pg.click('[data-tab="site"]')
        await pg.click("#apply-all")
        await settle()
        out["defaults"] = await state()

        await pg.click('[data-tab="settings"]')
        await pg.check("#oled")
        await settle()
        out["global_on"] = await state()
        await pg.uncheck("#oled")
        await settle()
        out["global_off"] = await state()

        await pg.click('[data-tab="sites"]')
        await pg.click("#report-box > summary")
        out["reports_before_send"] = await pg.evaluate("window.__opened.length")
        await pg.fill("#report-note", "Too dark here")
        await pg.click("#report-send")
        out["reports"] = await pg.evaluate("window.__opened")

        await pg.click('[data-tab="site"]')
        await pg.click('[data-look="black"]')
        await settle()
        await pg.click("#reset-site")
        await settle()
        out["reset"] = await state()

        await pg.click("#fine-tune > summary")
        await settle()
        await pg.reload()
        await settle()
        out["fine_closed"] = await pg.evaluate("!document.getElementById('fine-tune').open")
        await ctx.close()

        engine = lambda page: page.evaluate("document.querySelector('#mode button.active').dataset.mode")
        fresh = {"darkWrider:meta": {"filterDefault": True, "defaults": {"mode": "filter"}}}
        out["engines"] = {}
        cases = {
            "empty": {},
            "fresh": fresh,
            "legacy": {"darkWrider:meta": {"defaults": {"mode": "dynamic"}}},
            "legacy_missing": {"darkWrider:meta": {"globalEnabled": True}},
            "legacy_filter": {"darkWrider:meta": {"defaults": {"mode": "filter"}}},
            "explicit": {**fresh, "darkWrider:site:example.com": {"enabled": True, "mode": "dynamic", "engineChosen": True}},
            "global_choice": {"darkWrider:meta": {"filterDefault": True, "defaults": {"mode": "dynamic", "engineChosen": True}}}
        }
        for name, data in cases.items():
            ctx, pg = await open_popup(initial=data)
            before = await engine(pg)
            await pg.click('[data-look="balanced"]')
            await pg.wait_for_timeout(200)
            out["engines"][name] = {"before": before, "balanced": await engine(pg)}
            if name == "fresh":
                await pg.click("#fine-tune > summary")
                await pg.click('[data-mode="dynamic"]')
                await pg.wait_for_timeout(200)
                await pg.click('[data-look="balanced"]')
                await pg.wait_for_timeout(200)
                out["engines"][name]["chosen"] = await engine(pg)
                await pg.reload()
                await pg.wait_for_function("document.getElementById('site-name').textContent !== '—'")
                await pg.wait_for_timeout(100)
                out["engines"][name]["reloaded"] = await engine(pg)
            await ctx.close()

        ctx, pg = await open_popup(host="none")
        await pg.click('[data-tab="settings"]')
        out["restricted"] = await pg.evaluate("""() => ({
          css: document.getElementById("custom-css").disabled,
          save: document.getElementById("save-css").disabled,
          looks: [...document.querySelectorAll("#looks button")].every(b => b.disabled),
          report: document.getElementById("report-send").disabled
        })""")
        await ctx.close()
        await browser.close()
    server.shutdown()
    out["errors"] = errors
    print(json.dumps(out))

asyncio.run(main())
