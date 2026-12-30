// Dark Wrider content script v2.4.18 — performance-first.
// Fixes for Gmail-class heavy apps:
//  - Slider changes update ONLY the stylesheet text, never a rescan.
//  - Scanning is chunked across idle frames (no long blocking task).
//  - Elements are scanned at most once (WeakSet), even across rescans.
//  - The MutationObserver ignores our own style writes (no feedback loop)
//    and only watches childList, not attributes.
//  - mail.google.com gets a lite profile: smaller scan budget.
// Shared defaults/presets/storage live in shared.js (loaded before this).
(() => {
  "use strict";
  const IS_TOP = window.top === window;
  // Embedded frames follow the top page's settings, not the embed's host:
  // a comments/payment iframe inside a themed page should match the page.
  let HOST = location.hostname;
  if (!IS_TOP) {
    try {
      const origins = location.ancestorOrigins;
      if (origins && origins.length) HOST = new URL(origins[origins.length - 1]).hostname;
    } catch (e) {}
  }
  const STYLE_ID = "dark-wrider-style";
  const CUSTOM_ID = "dark-wrider-custom";
  const PDF_ID = "dark-wrider-pdf";
  const ATTR = "data-dw-fixed";
  const FLASH_KEY = "darkWrider:flash:" + HOST;
  const LITE = HOST === "mail.google.com" || HOST === "calendar.google.com";

  // Follow system: read the OS/browser colour scheme synchronously.
  const schemeQuery = window.matchMedia ? window.matchMedia("(prefers-color-scheme: dark)") : null;
  function systemDark() { return schemeQuery ? schemeQuery.matches : true; }
  const MAX_FIX = LITE ? 2500 : 9000;
  const CHUNK = LITE ? 250 : 600;

  // ---------- colors ----------
  function parseRGB(str) {
    const m = /rgba?\(([^)]+)\)/.exec(str || "");
    if (!m) return null;
    const p = m[1].split(",").map(s => parseFloat(s));
    if (p.length < 3 || p.some(isNaN)) return null;
    return { r: p[0], g: p[1], b: p[2], a: p.length > 3 ? p[3] : 1 };
  }
  function rgbToHsl(r, g, b) {
    r /= 255; g /= 255; b /= 255;
    const mx = Math.max(r, g, b), mn = Math.min(r, g, b);
    let h = 0; const l = (mx + mn) / 2, d = mx - mn;
    const s = d === 0 ? 0 : d / (1 - Math.abs(2 * l - 1));
    if (d !== 0) {
      if (mx === r) h = ((g - b) / d) % 6;
      else if (mx === g) h = (b - r) / d + 2;
      else h = (r - g) / d + 4;
      h *= 60; if (h < 0) h += 360;
    }
    return { h, s, l };
  }
  const hslCss = (h, s, l, a) =>
    a !== undefined && a < 1
      ? `hsla(${Math.round(h)},${Math.round(s * 100)}%,${Math.round(l * 100)}%,${a})`
      : `hsl(${Math.round(h)},${Math.round(s * 100)}%,${Math.round(l * 100)}%)`;
  // Obsidian palette sampled from Grok Bot: canvas #121212, elevated
  // surfaces #1f1f1f/#202020, hairlines ~#2e2e30, text #f5f5f5.
  let BASE_L = 18 / 255; // #121212; 0 with OLED true black
  function syncOledBase() { BASE_L = oledOn() ? 0 : 18 / 255; }
  // Pale blue/blue-grey UI chrome (Google #f0f4f9, #edf2fa, #e8f0fe ...)
  // is very light with little actual chroma. Kept blue it turns into dark
  // navy slabs, so it is neutralised to graphite. Stronger tints (pale
  // red alerts, yellow warnings, saturated badges) keep their hue.
  function isPaleCoolChrome(h, l, chroma) {
    return l >= 0.86 && chroma <= 0.12 && h >= 180 && h <= 265;
  }
  function chromaOf(c) { return (Math.max(c.r, c.g, c.b) - Math.min(c.r, c.g, c.b)) / 255; }
  function surfaceL(l) {
    // White -> #121212; slightly darker light greys step up to elevated
    // graphite (#f5f5f5 -> ~#1f1f1f, #eee -> ~#282828), capped at #383838.
    return Math.min(0.22, BASE_L + (1 - l) * 1.3);
  }
  function darkenBg(c) {
    const { h, s, l } = rgbToHsl(c.r, c.g, c.b);
    const sat = isPaleCoolChrome(h, l, chromaOf(c)) ? 0 : Math.min(s, 0.45);
    return hslCss(h, sat, surfaceL(l), c.a);
  }
  // Filter mode inverts the rendered page, so a pale blue chrome that is
  // repainted neutral light grey ends up neutral dark graphite.
  function neutralLightFor(c) {
    const { l } = rgbToHsl(c.r, c.g, c.b);
    const v = Math.round(l * 255);
    return `rgb(${v}, ${v}, ${v})`;
  }
  function lightenText(c) {
    const { h, s, l } = rgbToHsl(c.r, c.g, c.b);
    return hslCss(h, Math.min(s, 0.6), 0.90 - l * 0.35, c.a);
  }
  const luminance = c => (0.2126 * c.r + 0.7152 * c.g + 0.0722 * c.b) / 255;

  // Google Sheets paints its cell grid on <canvas>. Filter mode re-inverts
  // every canvas (so photos drawn on canvas stay normal), which left the
  // grid white; Dynamic mode never touches canvas at all. Scope the grid
  // rules to Sheets so other canvas apps (Docs, games, charts) keep the
  // existing behaviour.
  const IS_SHEETS = /(^|\.)docs\.google\.com$/.test(HOST) && location.pathname.startsWith("/spreadsheets");
  const GRID_CANVAS = ".grid-container canvas, #waffle-grid-container canvas";
  // Sheets grid canvas. Dynamic mode: invert(0.914) maps a white cell to
  // ~rgb(22,22,22), close to the #121212 obsidian base, and black text to ~233.
  // Filter mode: <html> already applies invert(1) hue-rotate(180deg), so
  // the grid canvas gets a small invert(0.086) that lands white cells on
  // the same obsidian while keeping hues (no hue-rotate here).
  const SHEETS_CANVAS_DYNAMIC = "invert(0.914) hue-rotate(180deg)";
  const SHEETS_CANVAS_FILTER = "invert(0.086)";

  function effectiveBg(el) {
    for (let n = el; n && n.nodeType === 1; n = n.parentElement || (n.getRootNode() && n.getRootNode().host)) {
      const c = parseRGB(getComputedStyle(n).backgroundColor);
      if (c && c.a > 0.5) return c;
    }
    return oledOn() ? { r: 0, g: 0, b: 0, a: 1 } : { r: 18, g: 18, b: 18, a: 1 }; // base
  }
  function isButtonLike(el) {
    const tag = el.tagName;
    if (tag === "BUTTON") return true;
    if (tag === "INPUT") return /^(submit|button|reset)$/i.test(el.type || "");
    if (el.getAttribute("role") === "button") return true;
    if (tag === "A") {
      const d = getComputedStyle(el).display;
      return d === "inline-block" || d === "block" || d === "flex" || d === "inline-flex";
    }
    return false;
  }

  // ---------- sheets ----------
  function baseSheet(s) {
    syncOledBase();
    const base = oledOn() ? "#000000" : "#121212";
    const adj = nrSliderFilterValue(s);
    const filterRule = adj ? `filter: ${adj} !important;` : "";
    return `
      html { background: ${base} !important; color-scheme: dark !important;
             ${filterRule} }
      body { background-color: ${base} !important; color: #f5f5f5 !important; }
      /* Hyperlinks are bright white (Fred, v2.4.5) instead of lightened
         blue/lavender; underlines/decorations are left to the site so
         links stay distinguishable from body text. */
      a:any-link, a:any-link * { color: #ffffff !important; }
      input, textarea, select, button { color-scheme: dark !important; }
      input::placeholder, textarea::placeholder { color: #8a8a8a !important; }
      ::selection { background: #3c5a99 !important; color: #fff !important; }
      html { scrollbar-color: #3e3e40 ${oledOn() ? "#000000" : "#181819"}; }
      ::-webkit-scrollbar { width: 12px; height: 12px; }
      ::-webkit-scrollbar-thumb { background: #3e3e40 !important; border-radius: 6px; }
      ::-webkit-scrollbar-track { background: ${oledOn() ? "#000000" : "#181819"} !important; }
      hr { border-color: #2e2e30 !important; }${IS_SHEETS ? `
      ${GRID_CANVAS} { filter: ${SHEETS_CANVAS_DYNAMIC} !important; }` : ""}
      /* Rows/items whose :hover background lives in a stylesheet are not
         seen by the resting scan, so hovering flashed them white under
         light text. Keep table rows on elevated graphite while hovered. */
      tr:hover, tr:hover > td, tr:hover > th { background-color: #242424 !important; }
      /* Retail product photos (Lowe's, Target, Home Depot, ...) use
         mix-blend-mode: multiply/darken/color-burn so a white photo
         background disappears into a light-gray card. Once the card is
         darkened, multiplying the photo against dark gray crushes it to
         near-black. Paint media normally; removing this sheet restores
         the site's own blend mode. Inline !important blend modes and
         wrapper-level blend modes are handled by the dynamic scan. */
      img, picture, canvas, video, svg { mix-blend-mode: normal !important; }
      ${hoverOverrides}`;
  }
  function filterSheet(s) {
    const adj = nrSliderFilterValue(s);
    // Plain CSS inversion only. v2.4.3 appended an SVG reference filter
    // here to lift black to charcoal; Chromium mis-painted Google Sheets
    // with it (menu bar/toolbar vanished, sheet tab bar drawn twice), so
    // <html> must keep a CSS-only filter.
    const inv = `invert(1) hue-rotate(180deg)${adj ? " " + adj : ""}`;
    return `
      html { filter: ${inv} !important; background: #ffffff !important; color-scheme: dark !important; }
      /* Dark scrollbars. The page inversion also flips scrollbar colours,
         so these are the inverse of the dark thumb/track. */
      html { scrollbar-color: #c1c1bf #e7e7e6; }
      ::-webkit-scrollbar { width: 12px; height: 12px; }
      ::-webkit-scrollbar-thumb { background: #c1c1bf !important; border-radius: 6px; }
      ::-webkit-scrollbar-track { background: #e7e7e6 !important; }
      /* iframes are NOT re-inverted: embedded light content should darken
         with the page, and subframes skip theming in Filter mode so
         nothing double-inverts. Photos/video are re-inverted to normal. */
      img, video, canvas, picture { filter: invert(1) hue-rotate(180deg) !important; }${IS_SHEETS ? `
      /* Sheets grid: the page inversion darkens the cells; a slight
         invert on the canvas lifts white cells from black to the
         #121212 obsidian base without touching hues. */
      ${GRID_CANVAS} { filter: ${SHEETS_CANVAS_FILTER} !important; }` : ""}
      /* Hyperlinks: black before inversion renders as white after it. */
      a:any-link, a:any-link * { color: #000000 !important; }
      .dw-photo-bg { filter: invert(1) hue-rotate(180deg) !important; }
      .dw-photo-bg img, .dw-photo-bg video { filter: none !important; }`;
  }

  // ---------- hover backgrounds ----------
  const HOVER_BG = "#242424";
  let hoverOverrides = "";
  function parseCssColor(str) {
    if (!str) return null;
    str = str.trim().toLowerCase();
    if (str === "white") return { r: 255, g: 255, b: 255, a: 1 };
    let m = /^#([0-9a-f]{3,8})$/.exec(str);
    if (m) {
      let h = m[1];
      if (h.length === 3 || h.length === 4) h = h.split("").map(ch => ch + ch).join("");
      if (h.length !== 6 && h.length !== 8) return null;
      return { r: parseInt(h.slice(0, 2), 16), g: parseInt(h.slice(2, 4), 16), b: parseInt(h.slice(4, 6), 16), a: h.length === 8 ? parseInt(h.slice(6, 8), 16) / 255 : 1 };
    }
    const rgb = parseRGB(str);
    if (rgb) return rgb;
    // Named colours / hsl(): resolve through the browser.
    try {
      const probe = document.createElement("span");
      probe.style.color = str;
      if (!probe.style.color) return null;
      probe.style.display = "none";
      (document.body || document.documentElement).appendChild(probe);
      const c = parseRGB(getComputedStyle(probe).color);
      probe.remove();
      return c;
    } catch (e) { return null; }
  }
  function lightOpaque(c) {
    if (!c || c.a < 0.5) return false;
    return rgbToHsl(c.r, c.g, c.b).l > 0.6;
  }
  function bgFromStyle(st) {
    const bc = st.getPropertyValue("background-color");
    if (bc) return parseCssColor(bc);
    const b = st.getPropertyValue("background");
    if (!b || /url\(|gradient/i.test(b)) return null;
    // First colour token in the shorthand.
    const m = /(#[0-9a-f]{3,8}|rgba?\([^)]*\)|hsla?\([^)]*\)|\b[a-z]+\b)/i.exec(b);
    return m ? parseCssColor(m[1]) : null;
  }
  // Stylesheet rules with :hover that paint a light background are
  // rewritten with the same selector and a graphite background.
  function collectHoverRules(rules, out) {
    for (const rule of rules) {
      if (rule.selectorText && rule.style) {
        if (!rule.selectorText.includes(":hover")) continue;
        const c = bgFromStyle(rule.style);
        if (!lightOpaque(c)) continue;
        const sels = rule.selectorText.split(",").map(x => x.trim()).filter(x => x.includes(":hover"));
        if (sels.length) out.push(`${sels.join(", ")} { background-color: ${HOVER_BG} !important; background-image: none !important; }`);
      } else if (rule.cssRules && !(rule instanceof CSSKeyframesRule)) {
        try { collectHoverRules(rule.cssRules, out); } catch (e) {}
      }
    }
  }
  function buildHoverOverrides() {
    const out = [];
    for (const sheet of document.styleSheets) {
      let rules;
      try { rules = sheet.cssRules; } catch (e) { continue; } // cross-origin
      if (!rules) continue;
      try { collectHoverRules(rules, out); } catch (e) {}
    }
    for (const sheet of document.adoptedStyleSheets || []) {
      try { collectHoverRules(sheet.cssRules, out); } catch (e) {}
    }
    hoverOverrides = out.join("\n      ");
  }
  function dynamicActive() {
    return isActive && !!currentKey && currentKey.startsWith("dynamic|");
  }
  function refreshHoverOverrides() {
    if (!dynamicActive()) return;
    const before = hoverOverrides;
    buildHoverOverrides();
    if (before === hoverOverrides || !lastState) return;
    const el = injectedStyles.find(n => n.id === STYLE_ID);
    if (el) el.textContent = baseSheet(nrSettingsFor(lastState, HOST));
  }
  // Late-loaded stylesheets (SPAs) can add :hover rules after start.
  let hoverRefreshTimer = null;
  function scheduleHoverRefresh() {
    if (!dynamicActive() || hoverRefreshTimer) return;
    hoverRefreshTimer = setTimeout(() => { hoverRefreshTimer = null; refreshHoverOverrides(); }, 500);
  }

  // Cross-origin stylesheets can't be read, so also watch the hovered
  // element chain: if :hover paints a light background there, pin it to
  // graphite inline (restored on mouseout / when theming turns off).
  const hoverFixed = new Map();
  function hoverChain(target) {
    const chain = [];
    for (let n = target; n && n.nodeType === 1 && chain.length < 6; n = n.parentElement) {
      chain.push(n);
      if (n.tagName === "TR" || n.tagName === "TABLE") break;
    }
    // A hovered row paints its cells too (tr:hover td).
    const tr = target && target.closest ? target.closest("tr") : null;
    if (tr) for (const cell of tr.children) if (cell.tagName === "TD" || cell.tagName === "TH") chain.push(cell);
    return chain;
  }
  function onHoverOver(e) {
    if (!dynamicActive()) return;
    for (const el of hoverChain(e.target)) {
      if (hoverFixed.has(el)) continue;
      const c = parseRGB(getComputedStyle(el).backgroundColor);
      if (!lightOpaque(c)) continue;
      beginStyleWrite(el);
      hoverFixed.set(el, { value: el.style.getPropertyValue("background-color"), priority: el.style.getPropertyPriority("background-color") });
      el.style.setProperty("background-color", HOVER_BG, "important");
      endStyleWrite(el);
    }
  }
  function releaseHover(el) {
    const o = hoverFixed.get(el);
    if (!o) return;
    hoverFixed.delete(el);
    beginStyleWrite(el);
    if (o.value) el.style.setProperty("background-color", o.value, o.priority);
    else el.style.removeProperty("background-color");
    endStyleWrite(el);
    // A hover-only element has no other overrides.
    if (!originals.has(el)) restoreStyle(el);
    // Let the resting scan re-evaluate this element.
    scanned.delete(el);
    enqueue([el]);
  }
  function onHoverOut(e) {
    if (!hoverFixed.size) return;
    const to = e.relatedTarget;
    for (const el of [...hoverFixed.keys()]) {
      if (to && (el === to || el.contains(to) || (el.parentElement && el.parentElement.contains(to) && el.tagName === "TD"))) continue;
      releaseHover(el);
    }
  }
  let hoverListening = false;
  function startHoverWatch() {
    if (hoverListening) return;
    hoverListening = true;
    document.addEventListener("mouseover", onHoverOver, true);
    document.addEventListener("mouseout", onHoverOut, true);
  }
  function stopHoverWatch() {
    // Hover overrides are restored with all other inline styles.
    hoverFixed.clear();
    if (!hoverListening) return;
    hoverListening = false;
    document.removeEventListener("mouseover", onHoverOver, true);
    document.removeEventListener("mouseout", onHoverOut, true);
  }

  // ---------- filter mode: neutralise pale blue chrome ----------
  // Pale blue chrome inverted with hue kept turns dark navy. Repaint it
  // neutral light grey before inversion so it comes out graphite.
  let chromeObserver = null;
  const chromeFixed = [];
  function neutralizeChrome(nodes) {
    for (const el of nodes) {
      if (!el || el.nodeType !== 1 || el.hasAttribute("data-dw-chrome")) continue;
      if (SKIP.has(el.tagName)) continue;
      const c = parseRGB(getComputedStyle(el).backgroundColor);
      if (!c || c.a < 0.5) continue;
      const { h, l } = rgbToHsl(c.r, c.g, c.b);
      if (!isPaleCoolChrome(h, l, chromaOf(c))) continue;
      el.setAttribute("data-dw-chrome", "1");
      setProp(el, "background-color", neutralLightFor(c));
      chromeFixed.push(new WeakRef(el));
    }
  }
  function startChromeNeutralize() {
    const all = () => { if (document.body) neutralizeChrome([document.body, ...document.body.querySelectorAll("*")]); };
    all();
    if (chromeObserver) return;
    let pending = false;
    const own = new MutationObserver(mutations => {
      if (chromeObserver !== own || !isActive) return;
      noteDarkThemeMutations(mutations);
      if (pending) return;
      pending = true;
      scheduleIdle(() => { pending = false; if (chromeObserver === own && isActive) all(); });
    });
    chromeObserver = own;
    chromeObserver.observe(document.documentElement, { childList: true, subtree: true, attributes: true, attributeFilter: ["class", "style"] });
  }
  function clearChromeNeutralize() {
    if (chromeObserver) { chromeObserver.disconnect(); chromeObserver = null; }
    for (const ref of chromeFixed) {
      const el = ref.deref();
      if (!el) continue;
      restoreStyle(el);
      el.removeAttribute("data-dw-chrome");
    }
    chromeFixed.length = 0;
  }

  // ---------- dynamic engine (chunked, scan-once) ----------
  const SKIP = new Set(["IMG","VIDEO","CANVAS","PICTURE","IFRAME","SOURCE","TRACK","EMBED","OBJECT","SCRIPT","STYLE","LINK","META","HEAD","TITLE"]);
  let scanned = new WeakSet();
  let fixedCount = 0;
  let observer = null;
  let queue = [];
  let pumping = false;
  let scanToken = 0;
  let photoToken = 0;
  // Original inline styles, so toggling off restores the page exactly
  // instead of deleting styles the site itself set. WeakRefs so detached
  // nodes (Gmail churn) can still be garbage-collected.
  const originals = new WeakMap();
  let fixedRefs = [];
  // Last style attribute WE wrote on each element, so the attribute
  // observer can ignore our own writes (see startObserver).
  const ownStyles = new WeakMap();
  const counted = new WeakSet();

  function scheduleIdle(fn) {
    (window.requestIdleCallback || (cb => requestAnimationFrame(() => cb())))(fn, { timeout: 200 });
  }

  // Saving the whole attribute preserves shorthand declarations and
  // distinguishes an absent style attribute from an empty one.
  const styleSnapshots = new WeakMap();
  let styleRefs = [];

  function restoreAttribute(el, name, value) {
    if (value === null) {
      if (el.hasAttribute(name)) el.removeAttribute(name);
    } else if (el.getAttribute(name) !== value) {
      el.setAttribute(name, value);
    }
  }

  function styleElement(attr) {
    const d = document.createElement("span");
    if (attr !== null) d.setAttribute("style", attr);
    return d;
  }

  function declarations(d) {
    const m = new Map();
    for (let i = 0; i < d.style.length; i++) {
      const prop = d.style[i];
      m.set(prop, { value: d.style.getPropertyValue(prop), priority: d.style.getPropertyPriority(prop) });
    }
    return m;
  }

  // Preserve edits the site itself made while the page was themed.
  function syncSiteStyle(el) {
    const snap = styleSnapshots.get(el);
    if (!snap) return;
    const now = el.getAttribute("style");
    if (now === snap.last) return;
    const before = declarations(styleElement(snap.last));
    const after = declarations(styleElement(now));
    const base = styleElement(snap.original);
    let changed = false;
    for (const prop of new Set([...before.keys(), ...after.keys()])) {
      const a = before.get(prop), b = after.get(prop);
      if (a && b && a.value === b.value && a.priority === b.priority) continue;
      changed = true;
      if (b) base.style.setProperty(prop, b.value, b.priority);
      else base.style.removeProperty(prop);
    }
    if (changed) {
      snap.original = base.getAttribute("style");
      if (!base.style.length && (now === null || snap.wasAbsent)) snap.original = null;
    }
    snap.last = now;
  }

  function beginStyleWrite(el) {
    if (styleSnapshots.has(el)) {
      syncSiteStyle(el);
      return;
    }
    const attr = el.getAttribute("style");
    styleSnapshots.set(el, { original: attr, last: attr, wasAbsent: attr === null });
    styleRefs.push(new WeakRef(el));
  }

  function endStyleWrite(el) {
    const attr = el.getAttribute("style");
    const snap = styleSnapshots.get(el);
    if (snap) snap.last = attr;
    ownStyles.set(el, el.getAttribute("style"));
  }

  function restoreStyle(el) {
    const snap = styleSnapshots.get(el);
    if (snap) {
      syncSiteStyle(el);
      restoreAttribute(el, "style", snap.original);
      styleSnapshots.delete(el);
    }
    originals.delete(el);
    ownStyles.delete(el);
  }

  function setProp(el, prop, value) {
    beginStyleWrite(el);
    let o = originals.get(el);
    if (!o) { o = {}; originals.set(el, o); }
    if (!(prop in o)) {
      const h = prop === "background-color" && hoverFixed.get(el);
      o[prop] = h ? { value: h.value, priority: h.priority } :
        { value: el.style.getPropertyValue(prop), priority: el.style.getPropertyPriority(prop) };
    }
    el.style.setProperty(prop, value, "important");
    endStyleWrite(el);
  }

  // Blend modes that multiply/darken a photo against the surface behind
  // it. Harmless on a light card, but they crush the photo once Dark
  // Wrider darkens that surface.
  const CRUSH_BLEND = new Set(["multiply", "darken", "color-burn"]);
  const MEDIA_TAGS = new Set(["IMG", "PICTURE", "CANVAS", "VIDEO", "SVG"]);
  function markFixed(el) {
    if (!el.hasAttribute(ATTR)) { el.setAttribute(ATTR, "1"); fixedRefs.push(new WeakRef(el)); }
    if (!counted.has(el)) { counted.add(el); fixedCount++; }
  }
  // Media elements are skipped by the colour scan, but an inline
  // mix-blend-mode: multiply !important on the <img> itself beats the
  // stylesheet reset, so pin those to normal inline (restored on disable).
  function fixMediaBlend(el) {
    const mb = (getComputedStyle(el).mixBlendMode || "").trim();
    if (!CRUSH_BLEND.has(mb)) return;
    setProp(el, "mix-blend-mode", "normal");
    markFixed(el);
  }
  // Wrapper (<div>/<a>/<figure>) carrying the blend mode around a photo,
  // and photo background images blended with a darkened background colour.
  function fixWrapperBlend(el, cs) {
    let touched = false;
    const mb = (cs.mixBlendMode || "").trim();
    const selfMedia = MEDIA_TAGS.has(el.tagName) || el.tagName === "svg";
    if (CRUSH_BLEND.has(mb) && (selfMedia || (el.querySelector && el.querySelector("img, picture, video, canvas, svg")))) {
      setProp(el, "mix-blend-mode", "normal");
      touched = true;
    }
    const bb = cs.backgroundBlendMode || "";
    if (bb.split(",").some(x => CRUSH_BLEND.has(x.trim())) && cs.backgroundImage && cs.backgroundImage.includes("url(")) {
      setProp(el, "background-blend-mode", "normal");
      touched = true;
    }
    return touched;
  }

  function fixElement(el) {
    if (!el || el.nodeType !== 1 || scanned.has(el)) return;
    if (SKIP.has(el.tagName)) {
      scanned.add(el);
      if (MEDIA_TAGS.has(el.tagName) && fixedCount < MAX_FIX) fixMediaBlend(el);
      return;
    }
    scanned.add(el);
    if (fixedCount >= MAX_FIX) return;
    const cs = getComputedStyle(el);
    let touched = false;
    // The site may have rewritten its style attribute since our last
    // visit; our recorded write is stale if so.
    if (ownStyles.has(el) && ownStyles.get(el) !== el.getAttribute("style")) ownStyles.delete(el);
    const bg = parseRGB(cs.backgroundColor);
    if (bg && bg.a > 0.05) {
      const { s, l } = rgbToHsl(bg.r, bg.g, bg.b);
      // Darken light backgrounds; very light saturated ones too (pale
      // yellow banners), but leave saturated mid-tone brand buttons.
      if (l > 0.45 && (s < 0.6 || l > 0.68)) { setProp(el, "background-color", darkenBg(bg)); touched = true; }
    }
    if (cs.backgroundImage && cs.backgroundImage.includes("gradient")) {
      const stop = parseRGB(cs.backgroundImage);
      if (stop && rgbToHsl(stop.r, stop.g, stop.b).l > 0.45) {
        setProp(el, "background-image", "none");
        setProp(el, "background-color", darkenBg(stop));
        touched = true;
      }
    }
    const fg = parseRGB(cs.color);
    if (fg) {
      const { l } = rgbToHsl(fg.r, fg.g, fg.b);
      if (l < 0.5) {
        // Lighten dark text, saturated included (dark blue links, red
        // errors) — hue is preserved, saturation capped in lightenText.
        // Hyperlinks are forced white by the stylesheet; don't pin a
        // lightened hue inline (inline !important would beat it).
        const link = el.closest ? el.closest("a:any-link") : null;
        if (!link) { setProp(el, "color", lightenText(fg)); touched = true; }
      }
    }
    const bc = parseRGB(cs.borderTopColor);
    if (bc && bc.a > 0.05) {
      const { s, l } = rgbToHsl(bc.r, bc.g, bc.b);
      if (l > 0.6 && s < 0.4) { setProp(el, "border-color", "#2e2e30"); touched = true; }
    }
    if (el.namespaceURI === "http://www.w3.org/2000/svg") {
      for (const prop of ["fill", "stroke"]) {
        const c = parseRGB(cs.getPropertyValue(prop));
        if (c && c.a > 0.05) {
          const { s, l } = rgbToHsl(c.r, c.g, c.b);
          if (l < 0.4 && s < 0.35) { setProp(el, prop, "#d8d8d8"); touched = true; }
        }
      }
    }
    if (fixButtonOutline(el, cs)) touched = true;
    if (fixWrapperBlend(el, cs)) touched = true;
    if (touched) markFixed(el);
    if (el.shadowRoot) enqueue(el.shadowRoot.querySelectorAll("*"));
  }

  // Luminance gap below which a dark fill/border is treated as blending
  // into the surface behind. Black on the #121212 base differs by ~0.07
  // yet is only ~1.2:1 contrast, so the old 0.1 cut-off is raised.
  const BTN_BLEND = 0.16;

  // Dark buttons (black CTAs) on a dark card lose their shape: their
  // border is usually the same dark colour as the fill. Give them a
  // subtle light outline when neither fill nor border separates them
  // from the surface behind. Outline never changes layout.
  function fixButtonOutline(el, cs) {
    if (!isButtonLike(el)) return false;
    const r = el.getBoundingClientRect();
    if (r.width < 24 || r.height < 16) return false;
    const bg = parseRGB(cs.backgroundColor);
    if (!bg || bg.a < 0.5) return false;
    if (luminance(bg) > 0.12) return false;
    const behind = effectiveBg(el.parentElement || el);
    // Contrast ratios exaggerate tiny differences between near-black
    // colours (black on #121212 is ~1.1:1 yet invisible), so compare
    // luminance directly for the fill-vs-surface check.
    if (Math.abs(luminance(bg) - luminance(behind)) >= BTN_BLEND) return false;
    const bw = parseFloat(cs.borderTopWidth) || 0;
    const bc = parseRGB(cs.borderTopColor);
    if (bw >= 1 && cs.borderTopStyle !== "none" && bc && bc.a > 0.3 &&
        (Math.abs(luminance(bc) - luminance(behind)) >= BTN_BLEND ||
         Math.abs(luminance(bc) - luminance(bg)) >= BTN_BLEND)) return false;
    if (cs.outlineStyle !== "none" && (parseFloat(cs.outlineWidth) || 0) > 0) return false;
    setProp(el, "outline", "1px solid rgba(255, 255, 255, 0.55)");
    setProp(el, "outline-offset", "-1px");
    return true;
  }

  function enqueue(nodes) {
    if (!dynamicActive()) return;
    for (const n of nodes) if (n.nodeType === 1 && !scanned.has(n)) queue.push(n);
    pump();
  }
  function pump() {
    if (pumping || queue.length === 0) return;
    pumping = true;
    const token = scanToken;
    const step = () => {
      if (token !== scanToken) return;
      if (!dynamicActive()) { queue = []; pumping = false; return; }
      const batch = queue.splice(0, CHUNK);
      for (const el of batch) fixElement(el);
      if (token !== scanToken) return;
      if (queue.length) scheduleIdle(step);
      else pumping = false;
    };
    scheduleIdle(step);
  }

  function startObserver() {
    if (observer || !dynamicActive()) return;
    const own = new MutationObserver(mutations => {
      if (observer !== own || !dynamicActive()) return;
      noteDarkThemeMutations(mutations);
      const fresh = [];
      const restyle = new Set();
      for (const m of mutations) {
        if (m.type === "attributes") {
          const t = m.target;
          if (m.attributeName === "style" && ownStyles.has(t) && ownStyles.get(t) === t.getAttribute("style")) continue;
          // Sites toggle classes/styles/disabled on existing nodes (error
          // banners appearing, inputs becoming disabled). Those nodes were
          // scanned once already, so re-check them and their subtree.
          if (t.nodeType === 1) restyle.add(t);
          continue;
        }
        for (const node of m.addedNodes) {
          if (node.nodeType !== 1) continue;
          fresh.push(node);
          if (node.querySelectorAll) fresh.push(...node.querySelectorAll("*"));
        }
      }
      if (mutations.some(m => m.type === "childList" && [...m.addedNodes].some(n =>
          n.nodeType === 1 && (n.tagName === "STYLE" || n.tagName === "LINK" || (n.querySelector && n.querySelector("style,link")))))) {
        scheduleHoverRefresh();
      }
      if (restyle.size) {
        const redo = [];
        for (const el of restyle) {
          redo.push(el);
          if (el.querySelectorAll) redo.push(...el.querySelectorAll("*"));
          // A parent's class can change a child's background.
          if (el.parentElement && el.parentElement !== document.documentElement) redo.push(el.parentElement);
        }
        for (const el of redo) scanned.delete(el);
        fresh.push(...redo);
      }
      if (fresh.length) enqueue(fresh);
      // PDFs embedded after load (SPA viewers) still get the PDF sheet.
      if (lastState && fresh.length && !injectedStyles.some(n => n.id === PDF_ID)) {
        syncPdfSheet(lastState, nrSettingsFor(lastState, HOST), isActive);
      }
    });
    observer = own;
    // Attribute changes are watched too, but our own inline-style writes
    // are recognised via ownStyles so they can't cause a feedback loop.
    observer.observe(document.documentElement, {
      childList: true, subtree: true, attributes: true,
      attributeFilter: ["class", "style", "disabled", "hidden", "readonly", "aria-disabled"]
    });
  }

  function clearDynamic() {
    scanToken++;
    if (observer) { observer.disconnect(); observer = null; }
    queue = []; pumping = false; fixedCount = 0; scanned = new WeakSet();
    for (const ref of fixedRefs) {
      const el = ref.deref();
      if (!el) continue;
      restoreStyle(el);
      el.removeAttribute(ATTR);
    }
    fixedRefs = [];
    // Include hover-only elements that the resting scan did not mark.
    for (const ref of styleRefs) {
      const el = ref.deref();
      if (el && styleSnapshots.has(el)) restoreStyle(el);
    }
    styleRefs = [];
  }

  let photoRefs = [];
  function tagPhotoBackgrounds() {
    const token = ++photoToken;
    const els = document.querySelectorAll("div,section,article,header,footer,li,a,span");
    let i = 0;
    const step = () => {
      if (token !== photoToken || !isActive) return;
      const end = Math.min(i + CHUNK, els.length);
      for (; i < end; i++) {
        const el = els[i];
        if (el.classList.contains("dw-photo-bg")) continue;
        const cs = getComputedStyle(el);
        if (cs.backgroundImage && cs.backgroundImage.includes("url(")) {
          const r = el.getBoundingClientRect();
          if (r.width > 120 && r.height > 80) {
            const original = el.getAttribute("class");
            el.classList.add("dw-photo-bg");
            photoRefs.push({ ref: new WeakRef(el), original, last: el.getAttribute("class") });
          }
        }
      }
      if (token !== photoToken) return;
      if (i < els.length) scheduleIdle(step);
    };
    step();
  }

  // ---------- apply ----------
  let currentKey = null; // signature of structural settings (not sliders)
  let isActive = false;
  let skippedDark = false;
  let applySeq = 0;
  let appliedOnce = false;

  let engaged = false;
  let injectedStyles = [];
  let cancelPendingRun = null;
  let cancelBodyWait = null;

  function remove() {
    isActive = false;
    stopDarkChecks();
    photoToken++;
    if (hoverRefreshTimer) { clearTimeout(hoverRefreshTimer); hoverRefreshTimer = null; }
    if (cancelPendingRun) { cancelPendingRun(); cancelPendingRun = null; }
    if (cancelBodyWait) cancelBodyWait();
    if (!engaged) {
      currentKey = null;
      return;
    }
    for (const el of injectedStyles) el.remove();
    injectedStyles = [];
    for (const item of photoRefs) {
      const el = item.ref.deref();
      if (!el) continue;
      if (el.getAttribute("class") === item.last) restoreAttribute(el, "class", item.original);
      else el.classList.remove("dw-photo-bg");
    }
    photoRefs = [];
    stopHoverWatch();
    clearChromeNeutralize();
    hoverOverrides = "";
    clearDynamic();
    engaged = false;
    currentKey = null;
  }

  // A native dark theme can appear after the first decision, for example
  // when the body is still empty or a mail app finishes rendering.
  let darkCheckTimer = null;
  // ---------- PDF dark ----------
  // Chrome's built-in PDF viewer is a privileged page extensions cannot
  // script, so a bare .pdf tab cannot be themed from here. What can be
  // themed: PDFs embedded in a page (<embed>/<object>/<iframe>), PDF
  // documents the browser renders as a page, and pdf.js-style viewers
  // whose pages are canvases. In Filter mode the page inversion already
  // darkens embedded PDFs, so this sheet is Dynamic-only. The sheet is
  // only added when the page actually contains a PDF, and it is tracked
  // with the other injected styles so turning off removes it.
  const PDF_SELECTOR = 'embed[type="application/pdf"], object[type="application/pdf"], ' +
    'iframe[src$=".pdf"], iframe[src*=".pdf?"], iframe[src*=".pdf#"], ' +
    '#viewerContainer .page canvas, .pdfViewer .page canvas';
  function pageHasPdf() {
    if (document.contentType === "application/pdf") return true;
    try { return !!document.querySelector(PDF_SELECTOR); } catch (e) { return false; }
  }
  function pdfSheet(s) {
    const adj = nrSliderFilterValue(s);
    const inv = "invert(0.9) hue-rotate(180deg)" + (adj ? " " + adj : "");
    const wholeDoc = document.contentType === "application/pdf";
    const bg = oledOn() ? "#000000" : "#121212";
    return "\n      embed[type=\"application/pdf\"], object[type=\"application/pdf\"],\n" +
      "      iframe[src$=\".pdf\"], iframe[src*=\".pdf?\"], iframe[src*=\".pdf#\"]\n" +
      "        { filter: " + inv + " !important; background: " + bg + " !important; }\n" +
      "      #viewerContainer .page canvas, .pdfViewer .page canvas\n" +
      "        { filter: " + inv + " !important; }" + (wholeDoc ? "\n      html { filter: " + inv + " !important; background: " + bg + " !important; }" : "");
  }
  function syncPdfSheet(state, s, active) {
    const eligible = !!(active && state.pdfDark !== false && s.mode === "dynamic" && IS_TOP);
    if (eligible && !document.body) schedulePdfRecheck();
    const want = eligible && pageHasPdf();
    const el = injectedStyles.find(n => n.id === PDF_ID);
    if (!want) {
      if (el) { el.remove(); injectedStyles = injectedStyles.filter(n => n !== el); }
      return;
    }
    if (el) el.textContent = pdfSheet(s);
    else addStyle(PDF_ID, pdfSheet(s));
  }
  // At document_start the body (and any embedded PDF) does not exist yet,
  // so check again once the document has been parsed.
  let pdfRecheckPending = false;
  function schedulePdfRecheck() {
    if (pdfRecheckPending || document.readyState !== "loading") return;
    pdfRecheckPending = true;
    document.addEventListener("DOMContentLoaded", () => {
      pdfRecheckPending = false;
      if (lastState && isActive) syncPdfSheet(lastState, nrSettingsFor(lastState, HOST), isActive);
    }, { once: true });
  }

  let stopDarkLifecycle = null;

  function stopDarkChecks() {
    if (darkCheckTimer) { clearTimeout(darkCheckTimer); darkCheckTimer = null; }
    if (stopDarkLifecycle) { stopDarkLifecycle(); stopDarkLifecycle = null; }
  }

  function automaticSkipAllowed() {
    return !!(isActive && document.body && lastState && lastState.autoSkipDark &&
      !nrExplicitOn(lastState, HOST));
  }

  function underlyingPageIsDark() {
    const elements = new Set([document.documentElement, document.body]);
    for (const [fx, fy] of [[0.5, 0.5], [0.65, 0.4], [0.35, 0.6], [0.5, 0.25], [0.75, 0.65]]) {
      let el = document.elementFromPoint(innerWidth * fx, innerHeight * fy);
      while (el) { elements.add(el); el = el.parentElement; }
    }
    const saved = [], sheets = [];
    try {
      // Synchronous inspection only: the browser does not paint this state.
      for (const node of injectedStyles) {
        if (node.sheet) {
          sheets.push([node.sheet, node.sheet.disabled]);
          node.sheet.disabled = true;
        }
      }
      for (const el of elements) {
        const snap = el && styleSnapshots.get(el);
        if (!snap) continue;
        syncSiteStyle(el);
        saved.push([el, el.getAttribute("style")]);
        restoreAttribute(el, "style", snap.original);
      }
      return pageIsAlreadyDark();
    } finally {
      for (const [el, attr] of saved) restoreAttribute(el, "style", attr);
      for (const [sheet, disabled] of sheets) sheet.disabled = disabled;
    }
  }

  function checkLateDark() {
    if (!automaticSkipAllowed() || !underlyingPageIsDark()) return;
    remove();
    currentKey = "off";
    isActive = false;
    skippedDark = true;
    writeFlashFlag(false);
    if (IS_TOP) {
      try { chrome.runtime.sendMessage({ type: "dw-state", active: false }).catch(() => {}); } catch (e) {}
    }
  }

  function scheduleDarkCheck() {
    if (darkCheckTimer || !automaticSkipAllowed()) return;
    darkCheckTimer = setTimeout(() => {
      darkCheckTimer = null;
      checkLateDark();
    }, 300);
  }

  function startDarkChecks() {
    const listener = () => scheduleDarkCheck();
    if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", listener, { once: true });
    if (document.readyState !== "complete") window.addEventListener("load", listener, { once: true });
    stopDarkLifecycle = () => {
      document.removeEventListener("DOMContentLoaded", listener);
      window.removeEventListener("load", listener);
    };
  }

  function noteDarkThemeMutations(mutations) {
    if (!automaticSkipAllowed() || darkCheckTimer) return;
    for (const m of mutations) {
      if (m.type === "attributes") {
        const t = m.target;
        if (t !== document.documentElement && t !== document.body) continue;
        if (m.attributeName === "style" && ownStyles.has(t) && ownStyles.get(t) === t.getAttribute("style")) continue;
        scheduleDarkCheck();
        return;
      }
      // Stylesheets added late can switch the whole page to a native theme.
      if (m.type === "childList") {
        for (const n of m.addedNodes) {
          if (n.nodeType === 1 && (n.tagName === "STYLE" || n.tagName === "LINK") && !injectedStyles.includes(n)) {
            scheduleDarkCheck();
            return;
          }
        }
      }
    }
  }

  // Curated native-dark registry, checked before the sampler.
  function curatedNativeDark() {
    return nrCuratedNativeDark(HOST);
  }

  function oledOn() { return !!(lastState && nrOledFor(lastState, nrSettingsFor(lastState, HOST))); }

  function pageIsAlreadyDark() {
    if (!document.body) return false;
    // Sample what is actually on screen, not just <body>: dashboards like
    // SMTP2GO have a dark sidebar/body but a white main area, which fooled
    // the old body-only check into skipping the page entirely.
    const pts = [[0.5, 0.5], [0.65, 0.4], [0.35, 0.6], [0.5, 0.25], [0.75, 0.65]];
    let dark = 0, light = 0;
    for (const [fx, fy] of pts) {
      let el = document.elementFromPoint(innerWidth * fx, innerHeight * fy);
      while (el && el !== document.documentElement) {
        const bg = parseRGB(getComputedStyle(el).backgroundColor);
        if (bg && bg.a > 0.05) {
          if (luminance(bg) < 0.3) dark++; else light++;
          break;
        }
        el = el.parentElement;
      }
    }
    if (dark + light === 0) {
      const bg = parseRGB(getComputedStyle(document.body).backgroundColor);
      return !!(bg && bg.a > 0.05 && luminance(bg) < 0.25);
    }
    return dark > light;
  }

  function waitForBody() {
    if (document.body) return Promise.resolve();
    if (cancelBodyWait) cancelBodyWait();
    return new Promise(resolve => {
      let done = false;
      const finish = () => {
        if (done) return;
        done = true;
        obs.disconnect();
        clearTimeout(timer);
        document.removeEventListener("DOMContentLoaded", finish);
        if (cancelBodyWait === finish) cancelBodyWait = null;
        resolve();
      };
      const obs = new MutationObserver(() => { if (document.body) finish(); });
      obs.observe(document.documentElement || document, { childList: true, subtree: true });
      document.addEventListener("DOMContentLoaded", finish, { once: true });
      const timer = setTimeout(finish, 4000);
      cancelBodyWait = finish;
    });
  }

  function addStyle(id, text) {
    const el = document.createElement("style");
    el.id = id;
    el.textContent = text;
    (document.head || document.documentElement).appendChild(el);
    injectedStyles.push(el);
    engaged = true;
    return el;
  }

  function injectPreStyle() {
    if (injectedStyles.some(el => el.id === STYLE_ID)) return;
    addStyle(STYLE_ID, "html{background:" + (oledOn() ? "#000000" : "#121212") + "!important;color-scheme:dark!important}");
    currentKey = "pre";
  }

  function writeFlashFlag(on) {
    if (!IS_TOP || !HOST) return;
    try { chrome.storage.local.set({ [FLASH_KEY]: !!on }); } catch (e) {}
  }

  function apply(state) {
    appliedOnce = true;
    const s = nrSettingsFor(state, HOST);
    // Already-dark detection must not run on a page WE darkened: sampling
    // our own output reads "dark" and used to switch the theme off on the
    // next slider move or storage change. Only judge an unthemed page.
    // An explicit per-site "on" also overrides the skip, so toggling a
    // site on in the popup always does something. Filter mode skips dark
    // pages too — inverting one turns it light.
    const alreadyActive = currentKey && currentKey !== "off" && currentKey !== "pre";
    const explicitOn = nrExplicitOn(state, HOST);
    const permitted = state.globalEnabled && s.enabled && nrWithinSchedule(state) &&
      nrSystemAllows(state, systemDark()) &&
      // Subframes in Filter mode: the top page's inversion darkens the
      // frame; theming inside it as well would double-invert.
      (IS_TOP || s.mode !== "filter");
    // The curated registry is checked before the sampler.
    const skipDark = state.autoSkipDark && !alreadyActive && !explicitOn &&
      (curatedNativeDark() || pageIsAlreadyDark());
    skippedDark = !!skipDark;
    const active = permitted && !skipDark;
    const key = active ? s.mode + "|" + (s.customCss || "") + (nrOledFor(state, s) ? "|oled" : "") : "off";
    isActive = !!active;

    if (key === currentKey) {
      // Only sliders moved: update the sheet text, no rescan. This was
      // the big Gmail slowdown — every slider tick used to rescan the page.
      const el = injectedStyles.find(n => n.id === STYLE_ID);
      if (el && active) el.textContent = s.mode === "filter" ? filterSheet(s) : baseSheet(s);
      syncPdfSheet(state, s, active);
      writeFlashFlag(isActive);
      return;
    }
    remove();
    isActive = !!active;
    currentKey = key;
    writeFlashFlag(isActive);
    syncPdfSheet(state, s, active);
    if (!active) return;

    addStyle(STYLE_ID, s.mode === "filter" ? filterSheet(s) : baseSheet(s));
    if (s.customCss) addStyle(CUSTOM_ID, s.customCss);
    const run = () => {
      cancelPendingRun = null;
      if (!isActive || currentKey !== key) return;
      if (s.mode === "dynamic") {
        buildHoverOverrides();
        const st = injectedStyles.find(n => n.id === STYLE_ID);
        if (st) st.textContent = baseSheet(s);
        enqueue(document.body.querySelectorAll("*")); startObserver(); startHoverWatch();
      }
      else { tagPhotoBackgrounds(); startChromeNeutralize(); }
      startDarkChecks();
    };
    if (document.body) run();
    else {
      document.addEventListener("DOMContentLoaded", run, { once: true });
      cancelPendingRun = () => document.removeEventListener("DOMContentLoaded", run);
    }
  }

  if (schemeQuery && schemeQuery.addEventListener) {
    schemeQuery.addEventListener("change", () => {
      if (!lastState) return;
      // Follow-system reacts to live OS changes.
      if (lastState.followSystem) loadAndApply();
    });
  }

  let lastState = null;
  async function loadAndApply() {
    const seq = ++applySeq;
    try {
      const loaded = await nrLoadForHost(HOST);
      if (seq !== applySeq) return;
      lastState = loaded;
      // A newer settings load supersedes any earlier wait for the body.
      if (cancelBodyWait) cancelBodyWait();
      const s = nrSettingsFor(lastState, HOST);
      const explicitOn = nrExplicitOn(lastState, HOST);
      const maySkipDark = lastState.autoSkipDark && !explicitOn;
      const permitted = !!(lastState.globalEnabled && s.enabled && nrWithinSchedule(lastState) &&
        nrSystemAllows(lastState, systemDark()) &&
        (IS_TOP || s.mode !== "filter"));
      // Disabled, off-schedule and inherited Filter-mode frames leave the
      // page alone immediately, without waiting or observing the document.
      // document_start has no <body> yet, so already-dark sampling would
      // always miss. Keep flash-prevention up, then judge once body exists.
      if (permitted && maySkipDark && !document.body) {
        injectPreStyle();
        await waitForBody();
        if (seq !== applySeq) return;
      }
      apply(lastState);
      if (IS_TOP) {
        // Truthful toolbar badge: reflects schedule and already-dark
        // skips, which the background script can't see on its own.
        chrome.runtime.sendMessage({ type: "dw-state", active: isActive }).catch(() => {});
      }
    } catch (e) {}
  }

  // Anti-flash now uses the current settings above. The old cached flag
  // could be stale (for example after disabling a site with no tab open),
  // and must not inject anything before those settings have been checked.
  loadAndApply();
  chrome.storage.onChanged.addListener((changes, area) => {
    if (area !== "sync") return;
    // Only react to the meta item or this page's own site item — moving a
    // slider for another site shouldn't touch this page.
    if (changes[NR_META_KEY] || nrHostChain(HOST).some(h => changes[NR_SITE_PREFIX + h])) loadAndApply();
  });
  chrome.runtime.onMessage.addListener((msg, _sender, sendResponse) => {
    if (msg && msg.type === "dw-get-state") {
      sendResponse({ active: isActive, skippedDark, systemDark: systemDark(), inSchedule: lastState ? nrWithinSchedule(lastState) : true });
    }
  });
  // Schedule windows are time-based, so every frame must re-check — not
  // just the top frame — or iframes stay themed after hours.
  setInterval(() => { if (lastState && lastState.schedule && lastState.schedule.enabled) loadAndApply(); }, 5 * 60 * 1000);
})();
