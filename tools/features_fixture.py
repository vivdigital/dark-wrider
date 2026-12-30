"""Browser fixture for Dark Wrider 3.0.0 features."""
import asyncio, json, os, shutil, sys, threading, ssl, subprocess, tempfile
from http.server import ThreadingHTTPServer, BaseHTTPRequestHandler
from urllib.parse import urlparse, parse_qs, urlencode

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
try:
    from playwright.async_api import async_playwright
except Exception:
    sys.exit(3)

MOCK = r"""
(() => {
 const q = new URLSearchParams(location.search);
 const host = location.hostname;
 const cfg = JSON.parse(q.get("cfg") || "{}");
 const sync = {};
 sync["darkWrider:meta"] = cfg.meta || {};
 for (const [h, v] of Object.entries(cfg.sites || {})) sync["darkWrider:site:" + h] = v;
 if (cfg.site) sync["darkWrider:site:" + host] = cfg.site;
 const listeners = [];
 window.chrome = {
   storage: {
     sync: {get: async k => {
       if (k == null) return {...sync};
       const out = {};
       for (const key of (Array.isArray(k) ? k : [k])) if (key in sync) out[key] = sync[key];
       return out;
     }, set: async () => {}, remove: async () => {}},
     local: {get: async () => ({}), set: async () => {}},
     onChanged: {addListener: f => listeners.push(f)}
   },
   runtime: { sendMessage: async () => {}, onMessage: {addListener: f => window.__message = f} }
 };
 window.__set = (sites, meta) => {
   const changes = {};
   for (const [h, v] of Object.entries(sites || {})) { sync["darkWrider:site:" + h] = v; changes["darkWrider:site:" + h] = {}; }
   if (meta !== undefined) { sync["darkWrider:meta"] = meta; changes["darkWrider:meta"] = {}; }
   for (const f of listeners) f(changes, "sync");
 };
 window.__state = () => { let s; if (window.__message) window.__message({type:"dw-get-state"},{},v => s=v); return s; };
})();
"""

PAGE = """<!doctype html><html><head><meta charset="utf-8"><title>Fixture</title>
<style>html,body{margin:0;min-height:100%;background:#ffffff;color:#222;font:16px Arial}
main{padding:20px} .card{background:#f3f3f3;padding:20px;margin-top:10px}</style>
<script src="/shared.js"></script><script src="/content.js"></script></head>
<body><main><h1>Light fixture page</h1><p>Some text with a <a href="https://example.org/">link</a>.</p>
<div class="card" id="card">Card surface</div>PDFEMBED</main></body></html>"""

class Handler(BaseHTTPRequestHandler):
    protocol_version = "HTTP/1.0"
    def log_message(self, *a): pass
    def do_GET(self):
        u = urlparse(self.path)
        if u.path in ("/shared.js", "/content.js"):
            data = open(os.path.join(ROOT, u.path[1:]), "rb").read()
            ct = "application/javascript"
        else:
            q = parse_qs(u.query)
            pdf = '<iframe id="pdf" src="/doc.pdf" width="300" height="200"></iframe>' if q.get("pdf") else ""
            data = PAGE.replace("PDFEMBED", pdf).encode()
            ct = "text/html; charset=utf-8"
        self.send_response(200)
        self.send_header("Content-Type", ct)
        self.send_header("Content-Length", str(len(data)))
        self.end_headers()
        self.wfile.write(data)

INFO = """() => ({
  state: window.__state(),
  styles: [...document.querySelectorAll('[id^="dark-wrider"]')].map(e => e.id).sort(),
  htmlBg: getComputedStyle(document.documentElement).backgroundColor,
  bodyBg: getComputedStyle(document.body).backgroundColor,
  sheet: [...document.querySelectorAll('style[id^="dark-wrider"]')].map(e => e.textContent).join(" "),
  cardBg: getComputedStyle(document.getElementById('card')).backgroundColor,
  htmlFilter: getComputedStyle(document.documentElement).filter,
  scrollbar: getComputedStyle(document.documentElement).scrollbarColor,
  pdfFilter: document.getElementById('pdf') ? getComputedStyle(document.getElementById('pdf')).filter : null
})"""

async def main():
    server = ThreadingHTTPServer(("127.0.0.1", 0), Handler)
    tls_dir = tempfile.TemporaryDirectory(prefix="dw-tls-")
    if not shutil.which("openssl"):
        sys.exit(3)
    key = os.path.join(tls_dir.name, "key.pem"); cert = os.path.join(tls_dir.name, "cert.pem")
    subprocess.run(["openssl", "req", "-x509", "-newkey", "rsa:2048", "-nodes", "-keyout", key, "-out", cert,
                    "-days", "1", "-subj", "/CN=example.com"], check=True, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
    tls = ssl.SSLContext(ssl.PROTOCOL_TLS_SERVER); tls.load_cert_chain(cert, key)
    server.socket = tls.wrap_socket(server.socket, server_side=True)
    threading.Thread(target=server.serve_forever, daemon=True).start()
    port = server.server_address[1]
    hosts = ["example.com", "app.example.com", "netflix.com", "localhost"]
    args = ["--host-resolver-rules=" + ",".join(f"MAP {h} 127.0.0.1" for h in hosts), "--no-proxy-server", "--ignore-certificate-errors"]
    out = {}
    async with async_playwright() as p:
        browser = None
        chrome = shutil.which("google-chrome") or shutil.which("chromium") or shutil.which("chromium-browser")
        for kw in ([{"headless": True, "executable_path": chrome, "args": args}] if chrome else []) + [{"headless": True, "args": args}]:
            try:
                browser = await p.chromium.launch(**kw); break
            except Exception as e:
                print("launch failed:", e, file=sys.stderr)
        if browser is None:
            sys.exit(3)
        ctx = await browser.new_context(viewport={"width": 1000, "height": 700}, ignore_https_errors=True, color_scheme="light")
        await ctx.add_init_script(MOCK)

        async def open_page(host="example.com", cfg=None, scheme="light", pdf=False):
            pg = await ctx.new_page()
            await pg.emulate_media(color_scheme=scheme)
            errs = []; pg.on("pageerror", lambda e: errs.append(str(e)))
            pg._errs = errs
            qs = {"cfg": json.dumps(cfg or {})}
            if pdf: qs["pdf"] = "1"
            await pg.goto(f"https://{host}:{port}/?" + urlencode(qs), wait_until="load")
            await pg.wait_for_timeout(500)
            return pg

        async def info(pg):
            d = await pg.evaluate(INFO); d["errors"] = pg._errs; return d

        # follow system
        pg = await open_page(cfg={"meta": {"followSystem": True}}, scheme="light")
        out["follow_light"] = await info(pg)
        await pg.emulate_media(color_scheme="dark"); await pg.wait_for_timeout(500)
        out["follow_light_to_dark"] = await info(pg)
        await pg.emulate_media(color_scheme="light"); await pg.wait_for_timeout(500)
        out["follow_dark_to_light"] = await info(pg)
        await pg.close()
        pg = await open_page(cfg={"meta": {"followSystem": True}}, scheme="dark")
        out["follow_dark"] = await info(pg); await pg.close()
        pg = await open_page(cfg={}, scheme="light")
        out["nofollow_light"] = await info(pg); await pg.close()
        pg = await open_page(cfg={"meta": {"followSystem": True, "globalEnabled": False}}, scheme="dark")
        out["follow_global_off"] = await info(pg); await pg.close()
        pg = await open_page(cfg={"meta": {"followSystem": True}, "site": {"enabled": False}}, scheme="dark")
        out["follow_site_off"] = await info(pg); await pg.close()
        pg = await open_page(cfg={"meta": {"followSystem": True, "schedule": {"enabled": True, "start": "00:00", "end": "00:00"}}}, scheme="dark")
        out["follow_outside_schedule"] = await info(pg); await pg.close()

        # sliders
        pg = await open_page(cfg={"site": {"enabled": True, "mode": "dynamic"}})
        out["slider_neutral"] = await info(pg)
        await pg.evaluate("window.__set({'example.com': {enabled: true, mode: 'dynamic', warmth: 60, saturation: 50, dim: 40}})")
        await pg.wait_for_timeout(400)
        out["slider_adjusted"] = await info(pg)
        await pg.close()

        # OLED
        for mode in ("dynamic", "filter"):
            pg = await open_page(cfg={"meta": {"oled": True}, "site": {"enabled": True, "mode": mode}})
            out["oled_" + mode] = await info(pg)
            await pg.evaluate("m => window.__set(null, {oled: false})", mode)
            await pg.wait_for_timeout(500)
            out["oled_off_" + mode] = await info(pg)
            await pg.close()
            pg = await open_page(cfg={"site": {"enabled": True, "mode": mode}})
            out["plain_" + mode] = await info(pg); await pg.close()

        # per-site quick look OLED choices override the global option
        for mode in ("dynamic", "filter"):
            pg = await open_page(cfg={"site": {"enabled": True, "mode": mode, "oled": True}})
            out["site_oled_" + mode] = await info(pg)
            await pg.close()
            pg = await open_page(cfg={"site": {"enabled": True, "mode": mode, "oled": True}})
            await pg.evaluate("m => window.__set({'example.com': {enabled: true, mode: m, oled: false}}, {oled: true})", mode)
            await pg.wait_for_timeout(500)
            out["site_oled_off_" + mode] = await info(pg)
            await pg.close()

        # scrollbars on skipped / disabled
        pg = await open_page(cfg={"site": {"enabled": False}})
        out["scrollbar_disabled"] = await info(pg); await pg.close()

        # registry
        pg = await open_page(host="netflix.com", cfg={"meta": {"defaults": {"enabled": True}, "autoSkipDark": True}})
        out["registry_netflix"] = await info(pg); await pg.close()
        pg = await open_page(host="netflix.com", cfg={"site": {"enabled": True}})
        out["registry_netflix_explicit"] = await info(pg); await pg.close()

        # subdomain inheritance
        pg = await open_page(host="app.example.com", cfg={"sites": {"example.com": {"enabled": False}}})
        out["subdomain_inherit_off"] = await info(pg); await pg.close()
        pg = await open_page(host="app.example.com", cfg={"sites": {"example.com": {"enabled": False}, "app.example.com": {"enabled": True}}})
        out["subdomain_override_on"] = await info(pg); await pg.close()
        pg = await open_page(host="app.example.com", cfg={"meta": {"disallowList": ["example.com"]}})
        out["subdomain_disallow"] = await info(pg); await pg.close()

        # localhost per-site settings
        pg = await open_page(host="localhost", cfg={"site": {"enabled": True, "mode": "filter"}})
        out["localhost_filter"] = await info(pg); await pg.close()

        # PDF
        pg = await open_page(cfg={"site": {"enabled": True, "mode": "dynamic"}}, pdf=True)
        out["pdf_page"] = await info(pg)
        await pg.evaluate("window.__set({'example.com': {enabled: false, mode: 'dynamic'}})")
        await pg.wait_for_timeout(500)
        out["pdf_page_off"] = await info(pg)
        await pg.close()
        pg = await open_page(cfg={"site": {"enabled": True, "mode": "dynamic"}})
        out["no_pdf_page"] = await info(pg); await pg.close()
        pg = await open_page(cfg={"site": {"enabled": False, "mode": "dynamic"}}, pdf=True)
        out["pdf_disabled"] = await info(pg); await pg.close()

        await browser.close()
    server.shutdown()
    print(json.dumps(out))

asyncio.run(main())
