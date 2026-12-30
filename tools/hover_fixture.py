"""Dynamic mode: interactive colours of divs and cards."""
import asyncio, json, os, shutil, sys, threading
from http.server import ThreadingHTTPServer, BaseHTTPRequestHandler

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
try:
    from playwright.async_api import async_playwright
except Exception:
    sys.exit(3)

MOCK = r"""
(() => {
 const sync = {"darkWrider:meta": {autoSkipDark: false, defaults: {mode: "dynamic"}}};
 window.chrome = {
   storage: {
     sync: {get: async k => {
       if (k == null) return {...sync};
       const out = {};
       for (const key of (Array.isArray(k) ? k : [k])) if (key in sync) out[key] = sync[key];
       return out;
     }, set: async () => {}, remove: async () => {}},
     local: {get: async () => ({}), set: async () => {}},
     onChanged: {addListener() {}}
   },
   runtime: {sendMessage: async () => {}, onMessage: {addListener() {}}}
 };
})();
"""

PAGE = r"""<!doctype html><html><head><meta charset="utf-8"><style>
:root { --hover-surface: #f0f4f9; }
html,body { margin:0; background:#fff; color:#222; font:14px Arial; }
#away { position:fixed; right:0; bottom:0; width:40px; height:40px; }
.card,.plain,.inline,.ref,.nested,.js { display:block; margin:3px; padding:4px; }
.card { background:#ffffff; color:#222222; border:1px solid #dddddd; transition:all .6s; }
.card:hover { background:#f0f4f9; color:#444444; border-color:#eeeeee; }
.card:focus { background:#eeeeee; color:#333333; }
.card:active { background:#f5f5f5; }
.card:hover .title { color:#111111; }
.title { color:#222222; }
.inner { background:#f5f5f5; color:#222222; }
.plain { background:transparent; color:#222; transition:background-color .6s,color .6s; }
.plain:hover { background:var(--hover-surface); }
.plain.is-hovered { background:var(--hover-surface); }
.js { background:#ffffff; }
.js.selected { background:#eeeeee; }
.ref { background:#f0f4f9; color:#444444; border:1px solid #eeeeee; }
.ref-focus { background:#eeeeee; color:#333333; }
.ref-active { background:#f5f5f5; }
.nested { background:#fff; }
@media (min-width: 1px) {
 @layer utilities {
   .nested { &:hover { background-color:#eeeeee; } }
 }
}
</style></head>
<body>
<main id="ancestor">
 <div id="card" class="card" tabindex="0"><span id="title" class="title">Card title</span><div id="inner" class="inner">Inner</div></div>
 <div id="plain" class="plain">Hover only</div>
 <div id="js" class="js">Class driven</div>
 <div id="inline" class="inline" style="background:#fff;color:#222">Inline</div>
 <div id="nested" class="nested">Nested rule</div>
</main>
<div id="ref" class="ref">Reference</div>
<div id="ref-focus" class="ref ref-focus">Focus reference</div>
<div id="ref-active" class="ref ref-active">Active reference</div>
<div id="away"></div>
<script src="/shared.js"></script><script src="/content.js"></script>
<script>
for (const id of ["card","js"]) {
 const el=document.getElementById(id);
 el.addEventListener("mouseenter",()=>{el.classList.add("entered"); document.getElementById("ancestor").setAttribute("aria-disabled","false"); el.classList.add("selected");});
 el.addEventListener("mouseleave",()=>{el.classList.remove("entered"); el.classList.remove("selected");});
}
document.getElementById("plain").addEventListener("mouseenter",e=>e.currentTarget.classList.add("is-hovered"));
document.getElementById("plain").addEventListener("mouseleave",e=>e.currentTarget.classList.remove("is-hovered"));
</script>
</body></html>"""

class Handler(BaseHTTPRequestHandler):
 def log_message(self,*a): pass
 def do_GET(self):
  path=self.path.split("?")[0]
  if path in ("/shared.js","/content.js"):
   data=open(os.path.join(ROOT,path[1:]),"rb").read(); ct="application/javascript"
  else:
   data=PAGE.encode(); ct="text/html; charset=utf-8"
  self.send_response(200); self.send_header("Content-Type",ct)
  self.send_header("Content-Length",str(len(data))); self.end_headers(); self.wfile.write(data)

SNAP = r"""() => {
 const out={};
 for (const id of ["ancestor","card","title","inner","plain","js","inline","nested","ref","ref-focus","ref-active"]) {
   const el=document.getElementById(id), cs=getComputedStyle(el);
   out[id]={bg:cs.backgroundColor,color:cs.color,border:cs.borderTopColor};
 }
 return out;
}"""

async def main():
 server=ThreadingHTTPServer(("127.0.0.1",0),Handler)
 threading.Thread(target=server.serve_forever,daemon=True).start()
 base="http://127.0.0.1:%d/"%server.server_address[1]
 out={}
 async with async_playwright() as p:
  browser=None
  chrome=shutil.which("google-chrome") or shutil.which("chromium") or shutil.which("chromium-browser")
  for kw in ([{"headless":True,"executable_path":chrome}] if chrome else [])+[{"headless":True}]:
   try:
    browser=await p.chromium.launch(**kw); break
   except Exception as e: print(e,file=sys.stderr)
  if browser is None: sys.exit(3)
  ctx=await browser.new_context(viewport={"width":900,"height":800},color_scheme="light")
  await ctx.add_init_script(MOCK)
  pg=await ctx.new_page()
  errors=[]
  pg.on("pageerror",lambda e: errors.append(str(e)))
  await pg.goto(base)
  await pg.mouse.move(890,790)
  await pg.wait_for_timeout(700)
  out["before"]=await pg.evaluate(SNAP)
  await pg.evaluate("""() => {
   window.__writes=[];
   new MutationObserver(ms=>{for(const m of ms) if(m.attributeName==='style') window.__writes.push(m.target.id||m.target.tagName);})
    .observe(document.documentElement,{subtree:true,attributes:true,attributeFilter:['style']});
  }""")

  async def hover(id):
   await pg.locator("#"+id).hover(position={"x":2,"y":2})
   immediate=await pg.evaluate(SNAP)
   await pg.wait_for_timeout(450)
   settled=await pg.evaluate(SNAP)
   await pg.mouse.move(890,790)
   await pg.wait_for_timeout(450)
   after=await pg.evaluate(SNAP)
   return {"immediate":immediate,"settled":settled,"after":after}

  for id in ["card","plain","js","inline","nested"]:
   out[id]=await hover(id)

  await pg.locator("#card").focus()
  await pg.wait_for_timeout(100)
  out["focus"]=await pg.evaluate(SNAP)
  await pg.evaluate("document.activeElement.blur()")
  await pg.wait_for_timeout(100)
  out["blur"]=await pg.evaluate(SNAP)

  box=await pg.locator("#card").bounding_box()
  await pg.mouse.move(box["x"]+2,box["y"]+2)
  await pg.mouse.down()
  await pg.wait_for_timeout(100)
  out["active"]=await pg.evaluate(SNAP)
  await pg.mouse.up()
  await pg.evaluate("document.activeElement.blur()")
  await pg.mouse.move(890,790)
  await pg.wait_for_timeout(450)
  out["final"]=await pg.evaluate(SNAP)
  out["writes"]=await pg.evaluate("window.__writes")

  await pg.evaluate("""() => {
   const s=document.createElement('style');
   s.textContent='#inline:hover{background:#f0f4f9;color:#444444}';
   document.head.appendChild(s);
  }""")
  await pg.wait_for_timeout(400)
  out["late"]=await hover("inline")

  await pg.evaluate("""() => {
   const s=[...document.querySelectorAll('style')].find(x=>!x.id && x.textContent.includes('#inline:hover'));
   s.textContent='#inline:hover{background:#eeeeee}';
  }""")
  await pg.wait_for_timeout(400)
  out["edited"]=await hover("inline")
  out["errors"]=errors
  await browser.close()
 server.shutdown()
 print(json.dumps(out))

asyncio.run(main())
