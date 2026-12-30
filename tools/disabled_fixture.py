"""Browser regression fixture for disabled and already-dark pages."""
import asyncio, json, os, shutil, sys, threading, ssl, subprocess, tempfile
from http.server import ThreadingHTTPServer, BaseHTTPRequestHandler
from urllib.parse import urlparse, parse_qs

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
try:
    from playwright.async_api import async_playwright
except Exception:
    sys.exit(3)

HERE = os.path.dirname(os.path.abspath(__file__))
PHOTO = "data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' width='200' height='120'%3E%3Crect width='200' height='120' fill='orange'/%3E%3C/svg%3E"

MOCK = r"""
(() => {
 const q = new URLSearchParams(location.search);
 const host = location.hostname;
 const cfg = JSON.parse(q.get("cfg") || "{}");
 const sync = {};
 sync["darkWrider:meta"] = cfg.meta || {};
 if (cfg.site) sync["darkWrider:site:" + host] = cfg.site;
 const local = {["darkWrider:flash:" + host]: !!cfg.flash};
 const listeners = [];
 window.__t = {sync, local, observers: new Set(), createdObservers: 0,
               hover: new Set(), messages: [], idle: [], holdIdle: !!cfg.holdIdle};

 const NativeObserver = window.MutationObserver;
 window.MutationObserver = class extends NativeObserver {
   observe(t, o) { if ((new Error().stack || "").includes("/content.js")) { window.__t.observers.add(this); window.__t.createdObservers++; } return super.observe(t,o); }
   disconnect() { window.__t.observers.delete(this); return super.disconnect(); }
 };
 const add = document.addEventListener.bind(document);
 const rem = document.removeEventListener.bind(document);
 document.addEventListener = (type, fn, opt) => {
   if (type === "mouseover" || type === "mouseout") window.__t.hover.add(fn);
   return add(type,fn,opt);
 };
 document.removeEventListener = (type, fn, opt) => {
   if (type === "mouseover" || type === "mouseout") window.__t.hover.delete(fn);
   return rem(type,fn,opt);
 };
 const nativeIdle = window.requestIdleCallback.bind(window);
 window.requestIdleCallback = (fn, opt) => {
   if (window.__t.holdIdle) { window.__t.idle.push(fn); return 1; }
   return nativeIdle(fn,opt);
 };
 const pick = (s,k) => {
   if (k == null) return {...s};
   const out = {};
   for (const key of (Array.isArray(k) ? k : [k])) if (key in s) out[key] = s[key];
   return out;
 };
 let release;
 const gate = cfg.delay ? new Promise(r => release = r) : Promise.resolve();
 window.__release = () => release && release();
 window.chrome = {
   storage: {
     sync: {get: async k => { await gate; return pick(sync,k); }, set: async () => {}, remove: async () => {}},
     local: {get: async k => pick(local,k), set: async v => Object.assign(local,v)},
     onChanged: {addListener: f => listeners.push(f)}
   },
   runtime: {
     sendMessage: async m => {
       window.__t.messages.push(m);
       if (m && m.type === "dw-fetch-css") return {text: "#reading{--unused:1} #cross:hover{background-color:ivory !important}"};
     },
     onMessage: {addListener: f => window.__message = f}
   }
 };
 window.__set = (site, meta) => {
   const changes = {};
   if (site !== null && site !== undefined) {
     sync["darkWrider:site:" + host] = site;
     changes["darkWrider:site:" + host] = {};
   }
   if (meta !== undefined) {
     sync["darkWrider:meta"] = meta;
     changes["darkWrider:meta"] = {};
   }
   for (const f of listeners) f(changes,"sync");
 };
 window.__state = () => {
   let state;
   if (window.__message) window.__message({type:"dw-get-state"},{},v => state=v);
   return {...state, observers:window.__t.observers.size,
           createdObservers:window.__t.createdObservers, hoverListeners:window.__t.hover.size};
 };
})();
"""

gates = {}
heads = {}

def page_html(port, query):
    dark = query.get("theme", ["dark"])[0] == "dark"
    bg = "#131314" if dark else "#ffffff"
    fg = "#e3e3e3" if dark else "#222222"
    chrome = "" if dark else """<div id="chrome" style="background:#f0f4f9; padding:4px">Mail chrome</div>"""
    return f"""<nav id="nav">Inbox</nav>
<main id="main" role="main">
<table><tbody><tr class="zA" id="thread"><td id="cell"><span id="sender">Jordan Lee</span> Project meeting notes</td></tr></tbody></table>
<div class="h7" id="reading" style="padding: 8px">Monday's schedule is attached.</div>
<div class="a3s" id="message">Here are the notes from today's meeting.</div>
<div id="empty-attrs" style="" class="">Empty attributes</div>
<div id="mixed" style="border-style: solid; border-top-color: #fff; border-right-color: #eee; border-bottom-color: #ddd; border-left-color: #ccc; padding: 2px">Mixed borders</div>
<div id="editable" style="color:#333;background-color:#fff">Site editable</div>
<div id="replacement" style="color:#333">Replaced style</div>
<div id="photo" style="width:220px;height:120px;background-image:url('{PHOTO}')"></div>
<img id="image" width="30" height="30" style="mix-blend-mode:multiply !important" src="{PHOTO}">
<div id="shadow-host"></div>
{chrome}
</main>
<section role="dialog" id="compose">
<input id="recipient" value="jordan@example.com">
<div id="editor" contenteditable="true" role="textbox" aria-label="Message Body">Thanks, I'll review the notes.</div>
</section>
<script>
const root=document.getElementById("shadow-host").attachShadow({{mode:"open"}});
root.innerHTML='<div id="inner" style="color:#222; background:#fff">Shadow content</div>';
</script>
""" , f"""<!doctype html><html lang="en"><head><meta charset="utf-8"><title>Mail</title>
<link rel="stylesheet" href="https://127.0.0.1:{port}/cross.css">
<style>
html,body{{margin:0;min-height:100%;background:{bg};color:{fg};font:14px Arial}}
nav,main,section,#reading,#mixed,#editable{{padding:5px}}
tr.zA td{{background:{bg}}}
tr.zA:hover td{{background:{'#292a2d' if dark else '#f1f3f4'}}}
.h7:hover{{background:{'#292a2d' if dark else '#f1f3f4'}}}
#editor{{background:{bg};color:{fg}}}
#editor:hover,#recipient:hover{{background:{'#292a2d' if dark else '#f1f3f4'}}}
</style>
"""

class Handler(BaseHTTPRequestHandler):
    protocol_version = "HTTP/1.0"
    def log_message(self, *args): pass
    def do_GET(self):
        u = urlparse(self.path)
        q = parse_qs(u.query)
        port = self.server.server_address[1]
        if u.path in ("/shared.js", "/content.js"):
            data = open(os.path.join(ROOT, u.path[1:]), "rb").read()
            self.reply(data, "application/javascript")
            return
        if u.path == "/cross.css":
            self.reply(b"#reading{--unused:1} #cross:hover{background-color:ivory !important}", "text/css")
            return
        body, head = page_html(port,q)
        ident = q.get("id",["0"])[0]
        self.send_response(200)
        self.send_header("Content-Type","text/html; charset=utf-8")
        self.send_header("Cache-Control","no-store")
        self.end_headers()
        try:
            start = head + '<script src="/shared.js"></script><script src="/content.js"></script></head>'
            self.wfile.write(start.encode()); self.wfile.flush()
            if ident in gates:
                heads[ident].set()
                gates[ident].wait(10)
            self.wfile.write(("<body>" + body + '<div id="cross" style="background:#181818;color:#eee;border-color:#181818">Cross-origin hover</div></body></html>').encode())
            self.wfile.flush()
        except (BrokenPipeError, ConnectionResetError):
            pass

    def reply(self,data,ct):
        self.send_response(200)
        self.send_header("Content-Type",ct)
        self.send_header("Content-Length",str(len(data)))
        self.end_headers()
        self.wfile.write(data)

SNAP = """() => {
 const clone=document.documentElement.cloneNode(true);
 const shadow=document.getElementById('shadow-host');
 return clone.outerHTML + '\\n' + (shadow && shadow.shadowRoot ? shadow.shadowRoot.innerHTML : '');
}"""

async def main():
  server=ThreadingHTTPServer(("127.0.0.1",0),Handler)
  server.daemon_threads=True
  tls_dir=tempfile.TemporaryDirectory(prefix='dw-tls-')
  if not shutil.which('openssl'):
    server.server_close()
    sys.exit(3)
  key=os.path.join(tls_dir.name,"key.pem")
  cert=os.path.join(tls_dir.name,'cert.pem')
  subprocess.run(["openssl","req","-x509","-newkey","rsa:2048","-nodes","-keyout",key,"-out",cert,"-days","1","-subj","/CN=mail.google.com"],check=True,stdout=subprocess.DEVNULL,stderr=subprocess.DEVNULL)
  tls=ssl.SSLContext(ssl.PROTOCOL_TLS_SERVER)
  tls.load_cert_chain(cert,key)
  server.socket=tls.wrap_socket(server.socket,server_side=True)
  threading.Thread(target=server.serve_forever,daemon=True).start()
  port=server.server_address[1]
  from urllib.parse import urlencode
  counter=0
  out={}
  async with async_playwright() as p:
    browser=None
    attempts=[]
    chrome=shutil.which("google-chrome") or shutil.which("chromium") or shutil.which("chromium-browser")
    args=["--host-resolver-rules=MAP mail.google.com 127.0.0.1","--no-proxy-server","--ignore-certificate-errors"]
    if chrome: attempts.append({"headless":True,"executable_path":chrome,"args":args})
    attempts.append({"headless":True,"args":args})
    for kw in attempts:
      try:
        browser=await p.chromium.launch(**kw);break
      except Exception as e:
        print("launch failed:",e,file=sys.stderr)
    if browser is None:
      server.shutdown();sys.exit(3)
    ctx=await browser.new_context(viewport={"width":1100,"height":850},ignore_https_errors=True)
    await ctx.add_init_script(MOCK)

    async def open_page(cfg=None,theme="dark",early=False):
      nonlocal counter
      counter+=1
      ident=str(counter)
      pg=await ctx.new_page()
      errors=[]
      pg.on("pageerror",lambda e:errors.append(str(e)))
      pg._errors=errors
      if early:
        gates[ident]=threading.Event();heads[ident]=threading.Event()
      url=f"https://mail.google.com:{port}/mail/u/0/?"+urlencode({"cfg":json.dumps(cfg or {}),"theme":theme,"id":ident})
      await pg.goto(url,wait_until="commit" if early else "load")
      if early:
        await pg.wait_for_function("typeof window.__message === 'function'",polling=50)
      await pg.wait_for_timeout(250 if early else 450)
      async def finish():
        if early:
          gates[ident].set()
          await pg.wait_for_load_state("load")
          await pg.wait_for_timeout(450)
      return pg,finish

    async def settle(pg,ms=400):
      await pg.wait_for_timeout(ms)

    async def set_cfg(pg,site=None,meta=None):
      await pg.evaluate("([s,m])=>window.__set(s,m)",[site,meta]) if meta is not None else await pg.evaluate("s=>window.__set(s)",site)
      await settle(pg)

    async def start_recording(pg):
      await pg.evaluate("""() => {
        window.__records=[];
        window.__recording=true;
        window.__recorder=new MutationObserver(ms=>window.__records.push(...ms.map(m=>({type:m.type,attr:m.attributeName,target:m.target.nodeName}))));
        window.__recorder.observe(document,{subtree:true,childList:true,attributes:true,characterData:true});
        window.__recording=false;
      }""")

    async def records(pg):
      return await pg.evaluate("window.__records.concat(window.__recorder.takeRecords().map(m=>({type:m.type})))")

    async def interact(pg):
      for sel in ["#sender","#reading","#recipient","#editor","#cross"]:
        await pg.locator(sel).hover()
      await pg.evaluate("""() => {
        const s=document.createElement('style');s.id='late-site-style';
        s.textContent='.late:hover{background:white}';document.head.appendChild(s);
        const d=document.createElement('div');d.id='late-message';d.className='late';
        d.style.color='#222';d.textContent='New message';document.body.appendChild(d);
      }""")
      await pg.locator("#late-message").hover()
      await settle(pg,650)

    try:
      cases={
        "disabled":({"site":{"enabled":False,"mode":"dynamic","customCss":"body{color:red!important}"},"flash":True},"light"),
        "disabled_filter":({"site":{"enabled":False,"mode":"filter"},"flash":True},"dark"),
        "disabled_no_skip":({"site":{"enabled":False},"meta":{"autoSkipDark":False},"flash":True},"light"),
        "global_off":({"meta":{"globalEnabled":False},"flash":True},"light"),
        "defaults_off":({"meta":{"defaults":{"enabled":False}}},"light"),
        "outside_schedule":({"meta":{"schedule":{"enabled":True,"start":"00:00","end":"00:00"}},"flash":True},"light"),
        "skip_dark":({"flash":True},"dark"),
        "skip_dark_filter":({"meta":{"defaults":{"mode":"filter"}}},"dark"),
      }
      for name,(cfg,theme) in cases.items():
        for early in [False,True]:
          # Early pages are streamed before <body>, like document_start.
          # For normal pages, delay extension settings until the body exists.
          c=dict(cfg)
          if not early:c["delay"]=True
          pg,finish=await open_page(c,theme,early)
          if early:
            initial=await pg.evaluate("""() => ({...window.__state(),body:!!document.body,
              styles:document.querySelectorAll('style[id^="dark-wrider"]').length})""")
          else:
            initial=await pg.evaluate("""() => ({...window.__state(),body:!!document.body,
              styles:document.querySelectorAll('style[id^="dark-wrider"]').length})""")
            await start_recording(pg)
            await pg.evaluate("window.__release()")
            await settle(pg)
          initial_records=[] if early else await records(pg)
          if early: await finish()
          await start_recording(pg)
          await interact(pg)
          # Changes generated by the site itself are expected; only collect
          # attributes/styles written by Dark Wrider.
          rec=await records(pg)
          info=await pg.evaluate("""() => ({
            styles:[...document.querySelectorAll('[id^="dark-wrider"]')].map(e=>e.id),
            marks:document.querySelectorAll('[data-dw-fixed],[data-dw-chrome],.dw-photo-bg').length,
            late:document.getElementById('late-message').getAttribute('style'),
            state:window.__state()
          })""")
          out[name+("_early" if early else "")]={
            "initial":initial,"initialRecords":initial_records,
            "attributeRecords":[r for r in rec if r.get("type")=="attributes"],
            **info,"errors":pg._errors}
          await pg.close()

      for mode in ["dynamic","filter"]:
        pg,_=await open_page({"delay":True},theme="light")
        before=await pg.evaluate(SNAP)
        await pg.evaluate("""([mode])=>{window.__release();window.__set({enabled:true,mode,customCss:'#nav{letter-spacing:1px}'})}""",[mode])
        await settle(pg,650)
        active=await pg.evaluate("""() => ({...window.__state(),styles:[...document.querySelectorAll('style[id^="dark-wrider"]')].map(e=>e.id)})""")
        await pg.locator("#cross").hover()
        await settle(pg,150)
        hovered=await pg.evaluate("getComputedStyle(document.getElementById('cross')).backgroundColor")
        await set_cfg(pg,{"enabled":False,"mode":mode})
        after=await pg.evaluate(SNAP)
        stopped=await pg.evaluate("window.__state()")
        await start_recording(pg)
        await pg.locator("#sender").hover()
        await pg.locator("#editor").hover()
        await settle(pg,650)
        rec=await records(pg)

        # Re-enable and disable again to verify repeated cycles.
        await set_cfg(pg,{"enabled":True,"mode":mode})
        await settle(pg,300)
        again=await pg.evaluate("window.__state()")
        await set_cfg(pg,{"enabled":False,"mode":mode})
        out["cleanup_"+mode]={"before":before,"after":after,"afterAgain":await pg.evaluate(SNAP),
          "active":active,"stopped":stopped,"again":again,"hovered":hovered,"records":rec,"errors":pg._errors}
        await pg.close()

      # Leave a cross-origin hover while still active.
      pg,_=await open_page({"meta":{"autoSkipDark":False}},theme="light")
      await pg.locator("#cross").hover()
      hover_only=await pg.evaluate("getComputedStyle(document.getElementById('cross')).backgroundColor")
      await pg.mouse.move(1090,840)
      await settle(pg)
      out["hover_release"]={"hover":hover_only,"released":await pg.evaluate("document.getElementById('cross').getAttribute('style')")}

      await pg.evaluate("""() => {
        const e=document.getElementById('editable');
        e.style.display='flex';
        e.style.setProperty('color','red','important');
        document.getElementById('replacement').removeAttribute('style');
      }""")
      await settle(pg,650)
      await set_cfg(pg,{"enabled":False})
      out["site_edits"]=await pg.evaluate("""() => {
        const e=document.getElementById('editable');
        return {display:e.style.display,color:e.style.getPropertyValue('color'),
          priority:e.style.getPropertyPriority('color'),background:e.style.getPropertyValue('background-color'),
          replacement:document.getElementById('replacement').getAttribute('style')};
      }""")
      await pg.close()

      # Disable while scans, hover refresh, or deferred startup are pending.
      pg,_=await open_page({"delay":True,"holdIdle":True},theme="light")
      before=await pg.evaluate(SNAP)
      await pg.evaluate("window.__release()")
      await settle(pg,200)
      await pg.evaluate("""() => {
        const s=document.createElement('style');s.id='pending';s.textContent='.x:hover{background:white}';
        document.head.appendChild(s);
      }""")
      await pg.evaluate("window.__set({enabled:false})")
      await settle(pg,50)
      await pg.evaluate("""() => {
        document.getElementById('pending').remove();
        window.__t.holdIdle=false;
        for(const f of window.__t.idle.splice(0))f();
      }""")
      await settle(pg,700)
      out["pending"]={"before":before,"after":await pg.evaluate(SNAP),"state":await pg.evaluate("window.__state()"),"errors":pg._errors}
      await pg.close()

      pg,finish=await open_page({},theme="dark",early=True)
      early_active=await pg.evaluate("window.__state()")
      await pg.evaluate("window.__set({enabled:false})")
      await settle(pg,200)
      early_disabled=await pg.evaluate("""() => ({...window.__state(),styles:document.querySelectorAll('style[id^="dark-wrider"]').length})""")
      await finish()
      out["disable_during_startup"]={"before":early_active,"disabled":early_disabled,
        "after":await pg.evaluate("window.__state()"),
        "marks":await pg.evaluate("document.querySelectorAll('[data-dw-fixed],[data-dw-chrome],[id^=dark-wrider]').length"),
        "errors":pg._errors}
      await pg.close()

      # Skip initially, explicitly enable, then reset to automatic settings.
      pg,_=await open_page({},theme="dark")
      before=await pg.evaluate(SNAP)
      await set_cfg(pg,{"enabled":True,"mode":"dynamic"})
      enabled=await pg.evaluate("window.__state()")
      await set_cfg(pg,{"enabled":False})
      disabled=await pg.evaluate("window.__state()")
      await set_cfg(pg,{})
      reset=await pg.evaluate("window.__state()")
      out["skip_cycle"]={"enabled":enabled,"disabled":disabled,"reset":reset,"same":before==await pg.evaluate(SNAP),"errors":pg._errors}
      await pg.close()
      # The site switches to its native dark theme after loading.
      for name,cfg,theme in [
          ("late_dynamic",{},"light"),
          ("late_filter",{"meta":{"defaults":{"mode":"filter"}}},"light"),
          ("late_explicit",{"site":{"enabled":True}},"light"),
          ("late_auto_skip_off",{"meta":{"autoSkipDark":False}},"light"),
      ]:
        pg,_=await open_page(cfg,theme=theme)
        initial=await pg.evaluate("window.__state()")
        await pg.evaluate("""() => {
          const s=document.createElement('style');
          s.id='native-dark-theme';
          s.textContent='html,body,tr.zA td,#editor,#cross{background:#131314;color:#eee}'+
            ' #cross:hover{background-color:#292a2d !important}';
          document.head.appendChild(s);
          document.documentElement.classList.add('dark');
        }""")
        await settle(pg,1000)
        state=await pg.evaluate("window.__state()")
        injected=await pg.evaluate("""() => ({
          styles:document.querySelectorAll('[id^="dark-wrider"]').length,
          marks:document.querySelectorAll('[data-dw-fixed],[data-dw-chrome],.dw-photo-bg').length
        })""")
        out[name]={"initial":initial,"state":state,**injected,"errors":pg._errors}
        await pg.close()

    finally:
      for g in gates.values():g.set()
      await browser.close()
      server.shutdown()
  print(json.dumps(out))

asyncio.run(main())
