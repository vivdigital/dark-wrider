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
  const LINK_BG_ATTR = "data-dw-link-bg";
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
  // Obsidian palette: canvas #121212, elevated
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
      const c = parseCssColor(getComputedStyle(n).backgroundColor);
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
      /* Hyperlinks are bright white (v2.4.5) instead of lightened
         blue/lavender; underlines/decorations are left to the site so
         links stay distinguishable from body text. */
      a:any-link:not([data-dw-link-bg]), a:any-link:not([data-dw-link-bg]) * { color: #ffffff !important; }
      input, textarea, select, button { color-scheme: dark !important; }
      input::placeholder, textarea::placeholder { color: #8a8a8a !important; }
      ::selection { background: #3c5a99 !important; color: #fff !important; }
      html { scrollbar-color: #3e3e40 ${oledOn() ? "#000000" : "#181819"}; }
      ::-webkit-scrollbar { width: 12px; height: 12px; }
      ::-webkit-scrollbar-thumb { background: #3e3e40 !important; border-radius: 6px; }
      ::-webkit-scrollbar-track { background: ${oledOn() ? "#000000" : "#181819"} !important; }
      hr { border-color: #2e2e30 !important; }${IS_SHEETS ? `
      ${GRID_CANVAS} { filter: ${SHEETS_CANVAS_DYNAMIC} !important; }` : ""}
      /* Non-inheriting state colours: hovering a parent never changes a
         child's resting colour. Inline resting colours read these variables. */
      @property --dw-state-bg { syntax: "*"; inherits: false; }
      @property --dw-state-image { syntax: "*"; inherits: false; }
      @property --dw-state-fg { syntax: "*"; inherits: false; }
      @property --dw-state-border-top { syntax: "*"; inherits: false; }
      @property --dw-state-border-right { syntax: "*"; inherits: false; }
      @property --dw-state-border-bottom { syntax: "*"; inherits: false; }
      @property --dw-state-border-left { syntax: "*"; inherits: false; }
      /* Colour changes are immediate, so a site transition cannot interpolate
         through its original light colours. Other transitions keep running. */
      :where(html, html *, html *::before, html *::after) {
        transition-property: opacity, transform, translate, rotate, scale,
          width, height, min-width, min-height, max-width, max-height,
          top, right, bottom, left, inset, margin, padding, gap,
          flex, flex-basis, flex-grow, flex-shrink, grid-template-rows,
          grid-template-columns, visibility, z-index, clip-path, max-inline-size,
          inline-size, block-size !important;
      }
      tr:hover, tr:hover > td, tr:hover > th { background-color: #242424; }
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
      /* picture is left alone: its <img> is re-inverted, and inverting
         both would turn the image back into a negative. */
      img, video, canvas, embed:not([type="application/pdf"]), object:not([type="application/pdf"]) { filter: invert(1) hue-rotate(180deg) !important; }${IS_SHEETS ? `
      /* Sheets grid: the page inversion darkens the cells; a slight
         invert on the canvas lifts white cells from black to the
         #121212 obsidian base without touching hues. */
      ${GRID_CANVAS} { filter: ${SHEETS_CANVAS_FILTER} !important; }` : ""}
      /* Hyperlinks: black before inversion renders as white after it. */
      a:any-link:not([data-dw-link-bg]), a:any-link:not([data-dw-link-bg]) * { color: #000000 !important; }
      .dw-photo-bg { filter: invert(1) hue-rotate(180deg) !important; }
      /* Video-player frames and cross-origin frames are re-inverted whole. */
      iframe.dw-media-frame { filter: invert(1) hue-rotate(180deg) !important; }
      /* Media inside an element that is already re-inverted must not be
         inverted a second time. */
      .dw-photo-bg :is(img, video, canvas, embed, object, iframe),
      iframe.dw-media-frame :is(img, video, canvas, embed, object, iframe),
      :is(img, video, canvas, embed, object, iframe, picture).dw-media-nested { filter: none !important; }`;
  }

  // ---------- hover backgrounds ----------
  let hoverOverrides = "";
  const colorCache = new Map();
  const transformCache = new Map();
  const externalSheets = new Map();
  let cssVars = new Map();
  const STATE_VARS = {
    "background-color": "--dw-state-bg",
    "background-image": "--dw-state-image",
    "color": "--dw-state-fg",
    "border-color": "--dw-state-border"
  };

  function cachedMap(map, key, value) {
    if (map.size >= 2000) map.delete(map.keys().next().value);
    map.set(key, value);
    return value;
  }

  // The same source colour and role always produce the same result.
  function mapColor(role, c) {
    if (!c) return null;
    const key = [role, BASE_L, c.r, c.g, c.b, c.a].join("|");
    if (transformCache.has(key)) return transformCache.get(key);
    const { s, l } = rgbToHsl(c.r, c.g, c.b);
    let out = null;
    if (role === "background-color") {
      if (c.a > 0.05 && l > 0.45 && (s < 0.6 || l > 0.68)) out = darkenBg(c);
    } else if (role === "gradient") {
      if (l > 0.45) out = darkenBg(c);
    } else if (role === "color") {
      if (l < 0.5) out = lightenText(c);
    } else if (role === "border-color") {
      if (c.a > 0.05 && l > 0.6 && s < 0.4) out = "#2e2e30";
    }
    return cachedMap(transformCache, key, out);
  }

  function sourceColorString(c) {
    return c.a < 1
      ? "rgba(" + [c.r, c.g, c.b, c.a].join(",") + ")"
      : "rgb(" + [c.r, c.g, c.b].join(",") + ")";
  }

  let colorCanvas = null;
  function parseCssColor(str) {
    if (!str) return null;
    str = str.trim().toLowerCase();
    if (colorCache.has(str)) return colorCache.get(str);
    let result = null;
    const rgb = /^rgba?\(/.test(str) ? parseRGB(str) : null;
    if (rgb) result = rgb;
    else {
      let m = /^#([0-9a-f]{3,8})$/.exec(str);
      if (m) {
        let h = m[1];
        if (h.length === 3 || h.length === 4) h = h.split("").map(ch => ch + ch).join("");
        if (h.length === 6 || h.length === 8) {
          result = {
            r: parseInt(h.slice(0, 2), 16), g: parseInt(h.slice(2, 4), 16),
            b: parseInt(h.slice(4, 6), 16), a: h.length === 8 ? parseInt(h.slice(6, 8), 16) / 255 : 1
          };
        }
      } else if (!["inherit", "initial", "unset", "revert", "revert-layer", "currentcolor", "none", "transparent"].includes(str)) {
        try {
          if (CSS.supports("color", str)) {
            if (!colorCanvas) {
              let canvas = null;
              try {
                canvas = document.createElement("canvas");
                canvas.width = canvas.height = 1;
                colorCanvas = canvas.getContext("2d", { willReadFrequently: true });
              } catch (e) { colorCanvas = null; }
              if (!colorCanvas && typeof OffscreenCanvas === "function") {
                try { colorCanvas = new OffscreenCanvas(1, 1).getContext("2d", { willReadFrequently: true }); } catch (e) { colorCanvas = null; }
              }
            }
            if (colorCanvas) {
              // An unparsable value leaves fillStyle unchanged, so try two
              // different sentinel colours and require the same result.
              colorCanvas.fillStyle = "#000000";
              colorCanvas.fillStyle = str;
              const first = colorCanvas.fillStyle;
              colorCanvas.fillStyle = "#ffffff";
              colorCanvas.fillStyle = str;
              if (first === colorCanvas.fillStyle) {
                colorCanvas.clearRect(0, 0, 1, 1);
                colorCanvas.fillRect(0, 0, 1, 1);
                const d = colorCanvas.getImageData(0, 0, 1, 1).data;
                result = { r: d[0], g: d[1], b: d[2], a: d[3] / 255 };
              }
            }
          }
        } catch (e) {}
      } else if (str === "transparent") {
        result = { r: 0, g: 0, b: 0, a: 0 };
      }
    }
    return cachedMap(colorCache, str, result);
  }

  // Split on a delimiter outside parentheses, brackets and quoted strings.
  function splitCss(str, delimiter) {
    const out = [];
    let depth = 0, quote = "", start = 0;
    for (let i = 0; i < str.length; i++) {
      const ch = str[i];
      if (ch === String.fromCharCode(92)) { i++; continue; }
      if (quote) { if (ch === quote) quote = ""; continue; }
      if (ch === '"' || ch === "'") { quote = ch; continue; }
      if (ch === "(" || ch === "[") depth++;
      else if (ch === ")" || ch === "]") depth = Math.max(0, depth - 1);
      else if (!depth && (delimiter === " " ? /\s/.test(ch) : ch === delimiter)) {
        out.push(str.slice(start, i).trim());
        start = i + 1;
      }
    }
    out.push(str.slice(start).trim());
    return out.filter(Boolean);
  }

  function resolveVars(str, local, depth = 0) {
    if (!str || depth > 10 || !str.includes("var(")) return str;
    let out = "", i = 0;
    while (i < str.length) {
      const at = str.indexOf("var(", i);
      if (at < 0) { out += str.slice(i); break; }
      out += str.slice(i, at);
      let j = at + 4, level = 1;
      for (; j < str.length && level; j++) {
        if (str[j] === "(") level++;
        else if (str[j] === ")") level--;
      }
      if (level) return str;
      const inner = str.slice(at + 4, j - 1);
      const parts = splitCss(inner, ",");
      const name = parts[0];
      const comma = inner.indexOf(",");
      const fallback = comma >= 0 ? inner.slice(comma + 1).trim() : "";
      let value = local && local.has(name) ? local.get(name) : undefined;
      if (value === undefined) {
        try { value = getComputedStyle(document.documentElement).getPropertyValue(name).trim(); } catch (e) {}
      }
      if (!value || depth === 99) value = cssVars.get(name);
      if (!value) value = fallback;
      out += resolveVars(value || "", local, depth + 1);
      i = j;
    }
    return resolveVars(out, local, depth + 1);
  }

  function stateColor(str, local) {
    if (!str) return null;
    return parseCssColor(resolveVars(str, local).trim());
  }

  function gradientColor(str, local) {
    const value = resolveVars(str || "", local);
    if (!/gradient\(/i.test(value)) return null;
    const body = value.slice(value.indexOf("(") + 1);
    const tokens = body.match(/#[0-9a-fA-F]{3,8}\b|(?:rgba?|hsla?|hwb|lab|lch|oklab|oklch|color)\([^()]*\)|\b[a-zA-Z]+\b/g) || [];
    for (const t of tokens) {
      const c = parseCssColor(t);
      if (c) return c;
    }
    return null;
  }

  function backgroundFromState(st, local) {
    let bc = st.getPropertyValue("background-color");
    let image = st.getPropertyValue("background-image");
    const shorthand = st.getPropertyValue("background");
    if ((!bc || bc === "initial" || bc === "") && shorthand) {
      const resolved = resolveVars(shorthand, local);
      if (!/url\(|gradient\(/i.test(resolved)) {
        for (const token of splitCss(resolved, " ")) {
          const c = stateColor(token, local);
          if (c) { bc = token; break; }
        }
      }
      if (!image && /gradient\(/i.test(resolved)) image = resolved;
    }
    const grad = image && /gradient\(/i.test(resolveVars(image, local)) ? gradientColor(image, local) : null;
    return {
      color: bc && bc !== "initial" ? stateColor(bc, local) : null,
      gradient: grad
    };
  }

  const STATE_SELECTOR = /:(?:hover|focus|focus-visible|focus-within|active)(?![\w-])|\.(?:hover|hovered|is-hover|is-hovered|focus|focused|is-focus|is-focused)(?![\w-])/i;

  function combineSelector(parent, child) {
    const p = splitCss(parent, ",").length > 1 ? ":is(" + parent + ")" : parent;
    return child.includes("&") ? child.split("&").join(p) : p + " " + child;
  }

  function groupPrefix(rule) {
    const type = rule.constructor && rule.constructor.name;
    if (type === "CSSMediaRule") return "@media " + rule.conditionText;
    if (type === "CSSSupportsRule") return "@supports " + rule.conditionText;
    if (type === "CSSContainerRule") {
      const text = rule.cssText || "";
      return text.slice(0, text.indexOf("{")).trim();
    }
    return "";
  }

  function collectStateRules(rules, out, parent = "", parentVars = null) {
    for (const rule of rules) {
      if (rule.selectorText !== undefined && rule.style) {
        const selectors = splitCss(rule.selectorText, ",").map(x => parent ? combineSelector(parent, x) : x);
        const selector = selectors.join(", ");
        let local = parentVars;
        for (let i = 0; i < rule.style.length; i++) {
          const prop = rule.style[i];
          if (prop.startsWith("--") && !prop.startsWith("--dw-")) {
            if (local === parentVars) local = new Map(parentVars || []);
            local.set(prop, rule.style.getPropertyValue(prop).trim());
          }
        }
        const states = selectors.filter(x => STATE_SELECTOR.test(x));
        if (states.length) {
          const st = rule.style;
          const decls = [];
          const bg = backgroundFromState(st, local);
          let bgOut = null;
          if (bg.gradient) {
            bgOut = mapColor("gradient", bg.gradient) || sourceColorString(bg.gradient);
            decls.push("--dw-state-image: none !important; background-image: none !important;");
          } else if (bg.color) {
            bgOut = mapColor("background-color", bg.color) || sourceColorString(bg.color);
          }
          if (bgOut) decls.push("--dw-state-bg: " + bgOut + " !important;");

          const fg = stateColor(st.getPropertyValue("color"), local);
          if (fg) {
            const mapped = mapColor("color", fg) || sourceColorString(fg);
            decls.push("--dw-state-fg: " + mapped + " !important;");
          }

          const borders = ["top", "right", "bottom", "left"].map(side => {
            const c = stateColor(st.getPropertyValue("border-" + side + "-color"), local);
            return c ? (mapColor("border-color", c) || sourceColorString(c)) : "";
          });
          borders.forEach((c, i) => {
            if (c) decls.push("--dw-state-border-" + ["top", "right", "bottom", "left"][i] + ": " + c + " !important;");
          });
          const outline = stateColor(st.getPropertyValue("outline-color"), local);
          if (outline && mapColor("border-color", outline)) {
            decls.push("outline-color: " + mapColor("border-color", outline) + " !important;");
          }

          if (decls.length) {
            for (const sel of states) {
              const normal = [];
              const pseudo = /(::?(?:before|after|marker|placeholder|selection|first-line|first-letter)(?:\b).*)$/i.exec(sel);
              const withPseudo = extra => pseudo
                ? sel.slice(0, pseudo.index) + extra + pseudo[1]
                : sel + extra;
              // Direct declarations handle elements that had no resting override.
              if (bgOut) normal.push("background-color: " + bgOut + " !important;");
              for (const d of decls) normal.push(d);
              borders.forEach((c, i) => {
                if (c) normal.push("border-" + ["top", "right", "bottom", "left"][i] + "-color: " + c + " !important;");
              });
              const target = withPseudo(":not(html, body)");
              if (normal.length) out.push(target + " { " + normal.join(" ") + " }");
              if (fg) {
                const mapped = mapColor("color", fg) || sourceColorString(fg);
                out.push(withPseudo(":not(html, body, a:any-link, a:any-link *)") + " { color: " + mapped + " !important; }");
              }
            }
          }
        }
        if (rule.cssRules && rule.cssRules.length) collectStateRules(rule.cssRules, out, selector, local);
      } else if (rule.cssRules && !(rule instanceof CSSKeyframesRule)) {
        const inner = [];
        try { collectStateRules(rule.cssRules, inner, parent, parentVars); } catch (e) {}
        if (inner.length) {
          const prefix = groupPrefix(rule);
          if (prefix) out.push(prefix + " { " + inner.join("\n") + " }");
          else out.push(...inner);
        }
      }
    }
  }

  let readingSheets = null;
  function fetchExternalSheet(url) {
    if (externalSheets.has(url)) return;
    const entry = { sheet: null, pending: true };
    externalSheets.set(url, entry);
    let request;
    try {
      if (chrome.runtime && chrome.runtime.sendMessage) {
        request = Promise.resolve(chrome.runtime.sendMessage({ type: "dw-fetch-css", url }));
      } else request = Promise.resolve(null);
    } catch (e) { request = Promise.resolve(null); }
    request.then(async response => {
      let text = response && typeof response.text === "string" ? response.text : null;
      if (text === null) {
        try {
          const r = await fetch(url, { credentials: "omit" });
          if (r.ok) text = await r.text();
        } catch (e) {}
      }
      if (text !== null) {
        // Resolve relative @import URLs against the stylesheet that contains them.
        text = text.replace(/@import\s+(?:url\(\s*)?["']?([^"')\s;]+)["']?\s*\)?/gi, (all, ref) => {
          try { return "@import url(\"" + new URL(ref, url).href + "\")"; } catch (e) { return all; }
        });
        const sheet = new CSSStyleSheet();
        sheet.replaceSync(text);
        entry.sheet = sheet;
      }
    }).catch(() => {}).finally(() => {
      entry.pending = false;
      if (entry.sheet) refreshHoverOverrides();
    });
  }

  function readStateSheet(sheet, out) {
    if (!sheet || sheet.disabled || readingSheets.has(sheet)) return;
    readingSheets.add(sheet);
    if (sheet.ownerNode && (injectedStyles.includes(sheet.ownerNode) || String(sheet.ownerNode.id || "").startsWith("dark-wrider-"))) return;
    let rules = null;
    try { rules = sheet.cssRules; } catch (e) {
      if (sheet.href && /^https?:/i.test(sheet.href)) {
        fetchExternalSheet(sheet.href);
        const entry = externalSheets.get(sheet.href);
        if (entry && entry.sheet) { try { rules = entry.sheet.cssRules; } catch (err) {} }
      }
    }
    if (!rules) return;
    for (const rule of rules) {
      try {
        if (rule.styleSheet || (rule.href && rule.constructor.name === "CSSImportRule")) {
          const inner = [];
          if (rule.styleSheet) readStateSheet(rule.styleSheet, inner);
          else if (rule.href && /^https?:/i.test(rule.href)) {
            fetchExternalSheet(rule.href);
            const entry = externalSheets.get(rule.href);
            if (entry && entry.sheet) readStateSheet(entry.sheet, inner);
          }
          const media = rule.media && rule.media.mediaText;
          if (inner.length) {
            if (media) out.push("@media " + media + " { " + inner.join("\n") + " }");
            else out.push(...inner);
          }
        } else {
          collectStateRules([rule], out);
        }
      } catch (e) {}
    }
  }

  function buildHoverOverrides() {
    syncOledBase();
    const sheets = [...document.styleSheets, ...(document.adoptedStyleSheets || [])].filter(sheet =>
      !sheet.disabled && !(sheet.ownerNode && (injectedStyles.includes(sheet.ownerNode) ||
      String(sheet.ownerNode.id || "").startsWith("dark-wrider-"))));
    cssVars = new Map();
    const seen = new Set();
    const gather = rules => {
      if (!rules) return;
      for (const rule of rules) {
        try {
          if (rule.style) {
            for (let i = 0; i < rule.style.length; i++) {
              const p = rule.style[i];
              if (p.startsWith("--") && !p.startsWith("--dw-")) cssVars.set(p, rule.style.getPropertyValue(p).trim());
            }
          }
          if (rule.cssRules) gather(rule.cssRules);
          if (rule.styleSheet && !seen.has(rule.styleSheet)) {
            seen.add(rule.styleSheet);
            gather(rule.styleSheet.cssRules);
          }
        } catch (e) {}
      }
    };
    for (const sheet of sheets) { try { gather(sheet.cssRules); } catch (e) {} }
    for (const entry of externalSheets.values()) {
      if (entry.sheet) { try { gather(entry.sheet.cssRules); } catch (e) {} }
    }
    const out = [];
    readingSheets = new Set();
    for (const sheet of sheets) {
      const inner = [];
      readStateSheet(sheet, inner);
      const media = sheet.media && sheet.media.mediaText;
      if (inner.length && media && media !== "all") out.push("@media " + media + " { " + inner.join("\n") + " }");
      else out.push(...inner);
    }
    readingSheets = null;
    hoverOverrides = out.join("\n");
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
    hoverRefreshTimer = setTimeout(() => { hoverRefreshTimer = null; refreshHoverOverrides(); }, 100);
  }
  function sheetLoaded(e) {
    const t = e.target;
    if (t && t.tagName === "LINK") scheduleHoverRefresh();
  }
  let sheetListening = false;
  function startHoverWatch() {
    if (sheetListening) return;
    sheetListening = true;
    document.addEventListener("load", sheetLoaded, true);
  }
  function stopHoverWatch() {
    if (!sheetListening) return;
    sheetListening = false;
    document.removeEventListener("load", sheetLoaded, true);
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
      const c = parseCssColor(getComputedStyle(el).backgroundColor);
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


  // ---------- links on their own light or bright background ----------
  // Links are forced white (black before inversion in Filter mode). A link
  // that paints its own light or bright background, such as a yellow
  // "Add to cart" button, would lose contrast, so those keep the site's
  // own text colour. Links on a light parent that we darkened are not
  // affected: only the link's own background counts.
  const linkBgRefs = [];
  function relLum(c) {
    const f = v => { v /= 255; return v <= 0.04045 ? v / 12.92 : Math.pow((v + 0.055) / 1.055, 2.4); };
    return 0.2126 * f(c.r) + 0.7152 * f(c.g) + 0.0722 * f(c.b);
  }
  function contrastWith(a, b) {
    const x = relLum(a), y = relLum(b);
    return (Math.max(x, y) + 0.05) / (Math.min(x, y) + 0.05);
  }
  function linkOwnBackground(a) {
    const cs = getComputedStyle(a);
    const bg = parseCssColor(cs.backgroundColor);
    if (bg && bg.a > 0.5) return bg;
    const img = cs.backgroundImage || "";
    if (img && img !== "none" && /gradient\(/i.test(img)) {
      const g = gradientColor(img, null);
      if (g && g.a > 0.5) return g;
    }
    return null;
  }
  function markLinkBackground(a) {
    if (!a || a.nodeType !== 1 || !a.matches || !a.matches("a:any-link")) return;
    const bg = linkOwnBackground(a);
    // Both engines end up with white link text on screen (Filter mode
    // inverts the forced black), so compare white with the link's background.
    const light = !!(bg && contrastWith({ r: 255, g: 255, b: 255 }, bg) < 4.5);
    if (light && !a.hasAttribute(LINK_BG_ATTR)) {
      a.setAttribute(LINK_BG_ATTR, "1");
      linkBgRefs.push(new WeakRef(a));
    } else if (!light && a.hasAttribute(LINK_BG_ATTR)) {
      a.removeAttribute(LINK_BG_ATTR);
    }
  }
  function markLinkBackgrounds(nodes) {
    for (const n of nodes) {
      if (!n || n.nodeType !== 1) continue;
      if (n.tagName === "A") markLinkBackground(n);
      const link = n.closest ? n.closest("a:any-link") : null;
      if (link && link !== n) markLinkBackground(link);
      if (n.querySelectorAll) for (const a of n.querySelectorAll("a[href], a[xlink\\:href]")) markLinkBackground(a);
    }
  }
  let linkObserver = null;
  function startLinkBackgrounds() {
    const all = () => { if (document.body && isActive) markLinkBackgrounds([document.body]); };
    all();
    if (linkObserver) return;
    let pending = false;
    const own = new MutationObserver(() => {
      if (linkObserver !== own || !isActive || pending) return;
      pending = true;
      scheduleIdle(() => { pending = false; if (linkObserver === own) all(); });
    });
    linkObserver = own;
    linkObserver.observe(document.documentElement, { childList: true, subtree: true, attributes: true, attributeFilter: ["class", "style", "href"] });
  }
  function clearLinkBackgrounds() {
    if (linkObserver) { linkObserver.disconnect(); linkObserver = null; }
    for (const ref of linkBgRefs) {
      const el = ref.deref();
      if (el) el.removeAttribute(LINK_BG_ATTR);
    }
    linkBgRefs.length = 0;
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
      o[prop] = { value: el.style.getPropertyValue(prop), priority: el.style.getPropertyPriority(prop) };
    }
    el.style.setProperty(prop, value, "important");
    endStyleWrite(el);
  }

  // Blend modes that multiply/darken a photo against the surface behind
  // it. Harmless on a light card, but they crush the photo once Dark
  // Wrider darkens that surface.
  const CRUSH_BLEND = new Set(["multiply", "darken", "color-burn"]);
  const MEDIA_TAGS = new Set(["IMG", "PICTURE", "CANVAS", "VIDEO", "SVG"]);
  // The budget counts only elements still on the page. Removed elements
  // are released when their removal is observed, or by the registry once
  // they are garbage-collected, so long-running apps (Gmail) keep theming
  // new rows after many earlier rows have gone.
  const countTokens = new WeakMap();
  let budgetHit = false;
  let budgetRescanTimer = null;
  const countRegistry = typeof FinalizationRegistry === "function" ? new FinalizationRegistry(token => {
    if (!token.live) return;
    token.live = false;
    fixedCount = Math.max(0, fixedCount - 1);
    scheduleBudgetRescan();
  }) : null;
  function countFixed(el) {
    if (counted.has(el)) return;
    counted.add(el);
    fixedCount++;
    if (countRegistry) {
      const token = { live: true };
      countTokens.set(el, token);
      countRegistry.register(el, token);
    }
  }
  function uncountFixed(el) {
    if (!counted.has(el)) return;
    counted.delete(el);
    fixedCount = Math.max(0, fixedCount - 1);
    const token = countTokens.get(el);
    if (token) token.live = false;
  }
  function releaseRemoved(node) {
    if (!node || node.nodeType !== 1 || node.isConnected) return;
    uncountFixed(node);
    if (node.querySelectorAll) for (const child of node.querySelectorAll("*")) uncountFixed(child);
    scheduleBudgetRescan();
  }
  // Elements skipped once the budget was exhausted were still marked as
  // scanned; when room frees up, scan the page again for them.
  function scheduleBudgetRescan() {
    if (!budgetHit || budgetRescanTimer || fixedCount >= MAX_FIX) return;
    budgetRescanTimer = setTimeout(() => {
      budgetRescanTimer = null;
      if (!budgetHit || !dynamicActive() || fixedCount >= MAX_FIX || !document.body) return;
      budgetHit = false;
      scanned = new WeakSet();
      enqueue([document.body, ...document.body.querySelectorAll("*")]);
    }, 200);
  }
  function markFixed(el) {
    if (!el.hasAttribute(ATTR)) { el.setAttribute(ATTR, "1"); fixedRefs.push(new WeakRef(el)); }
    countFixed(el);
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

  const BORDER_SIDES = ["top", "right", "bottom", "left"];
  let mappedStyles = new WeakMap();

  function keepMapped(el, prop) {
    const m = mappedStyles.get(el);
    if (!m || !m[prop]) return false;
    const kept = el.style.getPropertyValue(prop) === m[prop].written &&
      el.style.getPropertyPriority(prop) === "important";
    if (!kept) delete m[prop];
    return kept;
  }

  function setMapped(el, prop, mapped) {
    let value = mapped;
    if (prop === "background-color") value = "var(--dw-state-bg, " + mapped + ")";
    else if (prop === "background-image") value = "var(--dw-state-image, " + mapped + ")";
    else if (prop === "color") value = "var(--dw-state-fg, " + mapped + ")";
    else if (prop.startsWith("border-")) {
      const side = prop.split("-")[1];
      value = "var(--dw-state-border-" + side + ", " + mapped + ")";
    }
    setProp(el, prop, value);
    let m = mappedStyles.get(el);
    if (!m) { m = {}; mappedStyles.set(el, m); }
    m[prop] = { source: mapped, written: el.style.getPropertyValue(prop) };
  }

  // An element first seen during hover/focus already shows the interactive
  // colour. Map its resting colours once that state ends.
  let deferredInteractive = new Set();
  let deferredTimer = null;
  function deferInteractive(el) {
    deferredInteractive.add(el);
    if (deferredTimer) return;
    deferredTimer = setTimeout(function check() {
      deferredTimer = null;
      if (!dynamicActive()) { deferredInteractive.clear(); return; }
      const ready = [];
      for (const n of deferredInteractive) {
        if (!n.isConnected) { deferredInteractive.delete(n); continue; }
        if (!hasInteractiveColor(getComputedStyle(n))) {
          deferredInteractive.delete(n);
          scanned.delete(n);
          ready.push(n);
        }
      }
      if (ready.length) enqueue(ready);
      if (deferredInteractive.size) deferredTimer = setTimeout(check, 400);
    }, 400);
  }
  function hasInteractiveColor(cs) {
    return ["--dw-state-bg", "--dw-state-image", "--dw-state-fg",
      "--dw-state-border-top", "--dw-state-border-right",
      "--dw-state-border-bottom", "--dw-state-border-left"]
      .some(name => cs.getPropertyValue(name).trim() !== "");
  }

  // ---------- state changes: re-check with the site's own styles ----------
  // The first scan pins inline !important colours. A later class or state
  // change (a tab becoming selected) must be judged from the site's new
  // colours, so our pinned declarations are lifted before re-checking.
  // While the element is hovered, pressed or focused, a class change may
  // be the site's own hover styling, so the re-check waits until that ends.
  const recheckRoots = new WeakSet();
  const deferredRecheck = new Set();
  let recheckListening = false;
  let pointerDown = false;
  const lastPointer = { x: -1, y: -1, known: false };

  function pointerInside(el) {
    if (!lastPointer.known || !document.elementFromPoint) return false;
    let hit = null;
    try { hit = document.elementFromPoint(lastPointer.x, lastPointer.y); } catch (e) {}
    if (!hit) return false;
    for (let n = hit; n; n = n.parentElement || (n.getRootNode && n.getRootNode().host)) {
      if (n === el) return true;
    }
    // The pointer is over an ancestor of the element, so ancestor :hover
    // rules can still be colouring it.
    if (hit !== document.body && hit !== document.documentElement && hit.contains && hit.contains(el)) return true;
    return false;
  }
  function focusInside(el) {
    const a = document.activeElement;
    if (!a || a === document.body || a === document.documentElement) return false;
    return el === a || (el.contains && el.contains(a));
  }
  function inInteractiveState(el) {
    if (pointerInside(el)) return true;
    try { if (el.matches && el.matches(":hover")) return true; } catch (e) {}
    return focusInside(el);
  }

  // A clone beside the element keeps ancestor selectors and inherited
  // colours but never matches :hover/:active itself, so it shows the
  // resting colours even while the pointer is over the element.
  function restingColours(el) {
    let clone = null;
    try {
      if (!el.parentNode || el.namespaceURI !== "http://www.w3.org/1999/xhtml") return null;
      clone = el.cloneNode(false);
      clone.removeAttribute("id");
      clone.removeAttribute("style");
      clone.removeAttribute(ATTR);
      clone.removeAttribute(LINK_BG_ATTR);
      clone.setAttribute("data-dw-probe", "");
      el.parentNode.insertBefore(clone, el.nextSibling);
      const cs = getComputedStyle(clone);
      const out = {
        backgroundColor: cs.backgroundColor,
        backgroundImage: cs.backgroundImage,
        color: cs.color,
        borderTopColor: cs.borderTopColor,
        borders: BORDER_SIDES.map(side => cs.getPropertyValue("border-" + side + "-color"))
      };
      return out;
    } catch (e) {
      return null;
    } finally {
      if (clone && clone.parentNode) clone.parentNode.removeChild(clone);
    }
  }

  // Resting colours the site showed when the element was last mapped.
  const restingSeen = new WeakMap();
  function rememberResting(el) {
    if (!styleSnapshots.has(el)) return;
    const snap = restingColours(el);
    if (snap) restingSeen.set(el, snap);
  }

  // Returns true when the element's pinned styles were lifted for a re-check.
  function prepareRecheck(el) {
    if (!el || el.nodeType !== 1) return false;
    if (!styleSnapshots.has(el)) return false;
    const now = restingColours(el);
    const before = restingSeen.get(el);
    // Nothing the site controls has changed (for example a hover class that
    // was added and removed again): keep the pinned colours and write nothing.
    if (now && before && sameColours(now, before)) return false;
    recheckRoots.add(el);
    restoreStyle(el);
    mappedStyles.delete(el);
    if (el.hasAttribute(ATTR)) el.removeAttribute(ATTR);
    return true;
  }

  function sameColours(a, b) {
    if (!a || !b) return false;
    return a.backgroundColor === b.backgroundColor && a.backgroundImage === b.backgroundImage &&
      a.color === b.color && a.borders.every((v, i) => v === b.borders[i]);
  }

  // Returns the elements to scan now; interactive ones are re-checked later.
  function queueRestyle(restyle) {
    const redo = [];
    for (const el of restyle) {
      redo.push(el);
      if (el.querySelectorAll) redo.push(...el.querySelectorAll("*"));
    }
    // Sites often animate colour changes (transition: all .6s). Re-check
    // after a short settle so a clone reads the final resting colours,
    // and so a hover class that is removed again causes no rewrite.
    for (const el of redo) deferredRecheck.add(el);
    scheduleRecheckSettle();
    return [];
  }

  let recheckSettleTimer = null;
  function scheduleRecheckSettle() {
    if (recheckSettleTimer) clearTimeout(recheckSettleTimer);
    recheckSettleTimer = setTimeout(() => {
      recheckSettleTimer = null;
      flushDeferredRecheck();
    }, 750);
  }

  function flushDeferredRecheck() {
    if (!deferredRecheck.size) return;
    if (!dynamicActive()) { deferredRecheck.clear(); return; }
    const ready = [];
    for (const el of deferredRecheck) {
      if (!el.isConnected) { deferredRecheck.delete(el); continue; }
      if (inInteractiveState(el)) continue;
      deferredRecheck.delete(el);
      prepareRecheck(el);
      scanned.delete(el);
      ready.push(el);
    }
    if (ready.length) enqueue(ready);
  }
  function onPointerTrack(e) {
    if (e.type === "pointerdown" || e.type === "mousedown") pointerDown = true;
    if (e.type === "pointerup" || e.type === "mouseup") pointerDown = false;
    if (typeof e.clientX === "number") { lastPointer.x = e.clientX; lastPointer.y = e.clientY; lastPointer.known = true; }
    if (!deferredRecheck.size) return;
    setTimeout(flushDeferredRecheck, 0);
  }
  function onPointerGone() {
    pointerDown = false;
    lastPointer.known = false;
    if (deferredRecheck.size) setTimeout(flushDeferredRecheck, 0);
  }
  function startRecheckListeners() {
    if (recheckListening) return;
    recheckListening = true;
    for (const type of ["pointermove", "pointerdown", "pointerup", "mousedown", "mouseup", "mousemove"]) {
      window.addEventListener(type, onPointerTrack, true);
    }
    window.addEventListener("pointerout", e => { if (!e.relatedTarget) onPointerGone(); }, true);
    document.documentElement.addEventListener("mouseleave", onPointerGone);
    document.addEventListener("focusout", () => setTimeout(flushDeferredRecheck, 0), true);
    document.addEventListener("keyup", () => setTimeout(flushDeferredRecheck, 0), true);
  }

  function fixElement(el) {
    if (!el || el.nodeType !== 1 || scanned.has(el)) return;
    if (SKIP.has(el.tagName)) {
      scanned.add(el);
      if (MEDIA_TAGS.has(el.tagName) && fixedCount < MAX_FIX) fixMediaBlend(el);
      return;
    }
    if (fixedCount >= MAX_FIX) { budgetHit = true; return; }
    scanned.add(el);
    const cs = getComputedStyle(el);
    let touched = false;
    // The site may have rewritten its style attribute since our last
    // visit; our recorded write is stale if so.
    if (ownStyles.has(el) && ownStyles.get(el) !== el.getAttribute("style")) ownStyles.delete(el);
    syncOledBase();

    // A class or attribute change must not turn an already mapped colour,
    // or the current interactive colour, into a new resting colour.
    if (keepMapped(el, "background-color")) {
      touched = true;
    } else {
      const stateBg = cs.getPropertyValue("--dw-state-bg").trim();
      const bg = parseCssColor(cs.backgroundColor);
      if (!stateBg && bg && bg.a > 0.05) {
        const mapped = mapColor("background-color", bg);
        if (mapped) { setMapped(el, "background-color", mapped); touched = true; }
      }
      if (!stateBg && cs.backgroundImage && cs.backgroundImage.includes("gradient")) {
        const stop = parseCssColor(cs.backgroundImage) || gradientColor(cs.backgroundImage, null);
        const mapped = stop && mapColor("gradient", stop);
        if (mapped) {
          setMapped(el, "background-image", "none");
          setMapped(el, "background-color", mapped);
          touched = true;
        }
      }
    }
    if (keepMapped(el, "background-image")) touched = true;

    if (keepMapped(el, "color")) {
      touched = true;
    } else if (!cs.getPropertyValue("--dw-state-fg").trim()) {
      const fg = parseCssColor(cs.color);
      const mapped = fg && mapColor("color", fg);
      if (mapped) {
        // Hyperlinks are forced white by the stylesheet; don't pin a
        // lightened hue inline (inline !important would beat it).
        const link = el.closest ? el.closest("a:any-link") : null;
        if (!link) { setMapped(el, "color", mapped); touched = true; }
      }
    }
    let keptBorder = false;
    for (const side of BORDER_SIDES) {
      const prop = "border-" + side + "-color";
      if (keepMapped(el, prop)) { keptBorder = true; continue; }
      if (cs.getPropertyValue("--dw-state-border-" + side).trim()) continue;
      const bc = parseCssColor(cs.getPropertyValue(prop));
      const mapped = bc && mapColor("border-color", bc);
      if (mapped) { setMapped(el, prop, mapped); keptBorder = true; }
    }
    if (keptBorder) touched = true;
    if (el.namespaceURI === "http://www.w3.org/2000/svg") {
      for (const prop of ["fill", "stroke"]) {
        const c = parseCssColor(cs.getPropertyValue(prop));
        if (c && c.a > 0.05) {
          const { s, l } = rgbToHsl(c.r, c.g, c.b);
          if (l < 0.4 && s < 0.35) { setProp(el, prop, "#d8d8d8"); touched = true; }
        }
      }
    }
    if (fixButtonOutline(el, cs)) touched = true;
    if (fixWrapperBlend(el, cs)) touched = true;
    if (touched) markFixed(el);
    if (styleSnapshots.has(el) && !inInteractiveState(el)) rememberResting(el);
    else if (styleSnapshots.has(el) && !restingSeen.has(el)) rememberResting(el);
    if (hasInteractiveColor(cs) &&
        (!mappedStyles.get(el) || !mappedStyles.get(el)["background-color"] ||
         !mappedStyles.get(el)["color"] ||
         BORDER_SIDES.some(side => !mappedStyles.get(el)["border-" + side + "-color"]))) deferInteractive(el);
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
    const bg = parseCssColor(cs.backgroundColor);
    if (!bg || bg.a < 0.5) return false;
    if (luminance(bg) > 0.12) return false;
    const behind = effectiveBg(el.parentElement || el);
    // Contrast ratios exaggerate tiny differences between near-black
    // colours (black on #121212 is ~1.1:1 yet invisible), so compare
    // luminance directly for the fill-vs-surface check.
    if (Math.abs(luminance(bg) - luminance(behind)) >= BTN_BLEND) return false;
    const bw = parseFloat(cs.borderTopWidth) || 0;
    const bc = parseCssColor(cs.borderTopColor);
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
          if (t.nodeType === 1 && t.tagName !== "STYLE" && t.tagName !== "LINK") restyle.add(t);
          continue;
        }
        for (const node of m.addedNodes) {
          if (node.nodeType !== 1) continue;
          fresh.push(node);
          if (node.querySelectorAll) fresh.push(...node.querySelectorAll("*"));
        }
        for (const node of m.removedNodes) releaseRemoved(node);
      }
      if (mutations.some(m => {
        if (injectedStyles.includes(m.target)) return false;
        if (m.target && m.target.nodeName === "STYLE") return true;
        if (m.type === "attributes") return m.target.tagName === "LINK" || m.target.tagName === "STYLE";
        return m.type === "childList" && [...m.addedNodes, ...m.removedNodes].some(n =>
          n.nodeType === 1 && !injectedStyles.includes(n) &&
          (n.tagName === "STYLE" || n.tagName === "LINK" || (n.querySelector && n.querySelector("style,link"))));
      })) {
        scheduleHoverRefresh();
      }
      if (restyle.size) {
        const redo = [];
        for (const el of restyle) {
          redo.push(el);
          if (el.querySelectorAll) redo.push(...el.querySelectorAll("*"));
        }
        fresh.push(...queueRestyle(restyle));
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
      attributeFilter: ["class", "style", "disabled", "hidden", "readonly", "aria-disabled", "href", "media"]
    });
  }

  function clearDynamic() {
    scanToken++;
    mappedStyles = new WeakMap();
    deferredInteractive.clear();
    if (deferredTimer) { clearTimeout(deferredTimer); deferredTimer = null; }
    if (observer) { observer.disconnect(); observer = null; }
    deferredRecheck.clear();
    budgetHit = false;
    if (budgetRescanTimer) { clearTimeout(budgetRescanTimer); budgetRescanTimer = null; }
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

  // ---------- filter mode: keep media looking normal ----------
  // The page inversion on <html> turns photos, video and players into
  // negatives, so media is inverted a second time to restore it. Plain
  // img/video/canvas/embed/object are handled by the stylesheet. This scan
  // handles the rest: raster background images, video-player iframes and
  // cross-origin iframes, media inside open shadow roots (document
  // stylesheets do not reach them), and media nested inside an element
  // that is already re-inverted. It re-runs when the page changes.
  let photoRefs = [];
  const MEDIA_FRAME_CLASS = "dw-media-frame";
  const MEDIA_NESTED_CLASS = "dw-media-nested";
  const MEDIA_SELECTOR = "img, video, canvas, embed, object, iframe, picture";
  const BG_SKIP_TAGS = new Set(["IMG", "VIDEO", "CANVAS", "PICTURE", "SVG", "SCRIPT", "STYLE", "IFRAME", "LINK", "HEAD"]);
  const VIDEO_FRAME_PATH = /\/(embed|embeds|video|videos|videoplayer|player|live)(\/|$|\?|#|\.)|[?&](video|player)=/i;
  const shadowRootsSeen = new Set();
  const shadowSheets = [];
  let mediaObserver = null;
  let mediaScanTimer = null;
  let mediaLoadHooked = false;

  // Rules from the Filter sheet that belong inside shadow roots: the
  // media re-inversion and the background/frame rules, without the
  // page-level html rule.
  function shadowMediaCss() {
    const css = filterSheet(lastFilterSettings || {});
    const start = css.indexOf("img, video, canvas, embed");
    return start >= 0 ? css.slice(start) : "";
  }
  let lastFilterSettings = null;

  function frameUrl(el) {
    return el.getAttribute("src") || el.getAttribute("data-src") || "";
  }
  function isVideoFrame(el) {
    if ((el.getAttribute("type") || "").toLowerCase() === "application/pdf") return false;
    const raw = frameUrl(el);
    let u = null;
    try { u = raw ? new URL(raw, location.href) : null; } catch (e) { u = null; }
    if (u && /\.pdf$/i.test(u.pathname)) return false;
    if (u && (u.protocol === "http:" || u.protocol === "https:")) {
      if (u.origin !== location.origin) return true; // cross-origin frame
      if (VIDEO_FRAME_PATH.test(u.pathname + u.search)) return true;
    }
    // Same-origin frame without a telling URL: look for a player inside.
    try {
      const doc = el.contentDocument;
      if (doc && doc.querySelector("video, canvas")) return true;
    } catch (e) {}
    const allow = (el.getAttribute("allow") || "").toLowerCase();
    if (/\bautoplay\b|\bencrypted-media\b|\bpicture-in-picture\b/.test(allow)) return true;
    return false;
  }

  function ancestorReinverted(el) {
    // Walk up through shadow hosts too.
    let n = el.parentNode;
    while (n) {
      if (n.nodeType === 1 && (n.classList.contains("dw-photo-bg") || n.classList.contains(MEDIA_FRAME_CLASS))) return true;
      if (n.nodeType === 11 && n.host) { n = n.host; continue; }
      n = n.parentNode;
    }
    return false;
  }

  function setClass(el, cls, on) {
    if (on && !el.classList.contains(cls)) {
      const original = el.getAttribute("class");
      el.classList.add(cls);
      photoRefs.push({ ref: new WeakRef(el), original, last: el.getAttribute("class") });
    } else if (!on && el.classList.contains(cls)) {
      el.classList.remove(cls);
    }
  }

  function ensureShadowMediaStyle(sr) {
    if (shadowRootsSeen.has(sr)) return;
    shadowRootsSeen.add(sr);
    try {
      const st = document.createElement("style");
      st.setAttribute("data-dw-shadow-media", "");
      st.textContent = shadowMediaCss();
      sr.appendChild(st);
      shadowSheets.push(st);
    } catch (e) {}
    if (mediaObserver) {
      try { mediaObserver.observe(sr, { childList: true, subtree: true, attributes: true, attributeFilter: ["class", "style", "src", "data-src"] }); } catch (e) {}
    }
  }

  function scanMediaRoot(root) {
    const els = root.querySelectorAll("*");
    for (const el of els) {
      const tag = el.tagName;
      if (el.shadowRoot) {
        ensureShadowMediaStyle(el.shadowRoot);
        scanMediaRoot(el.shadowRoot);
      }
      if (tag === "IFRAME") {
        const r = el.getBoundingClientRect();
        const big = r.width >= 120 && r.height >= 68;
        setClass(el, MEDIA_FRAME_CLASS, big && isVideoFrame(el));
      } else if (!BG_SKIP_TAGS.has(tag)) {
        const bg = getComputedStyle(el).backgroundImage || "";
        if (bg.includes("url(")) {
          const r = el.getBoundingClientRect();
          if (el.classList.contains("dw-photo-bg") || (r.width > 120 && r.height > 80)) setClass(el, "dw-photo-bg", true);
        } else if (el.classList.contains("dw-photo-bg")) {
          // Background image removed later: stop re-inverting.
          setClass(el, "dw-photo-bg", false);
        }
      }
    }
    // Nested media: cancel the stylesheet's own re-inversion when an
    // ancestor is already re-inverted.
    for (const m of root.querySelectorAll(MEDIA_SELECTOR)) {
      setClass(m, MEDIA_NESTED_CLASS, ancestorReinverted(m));
    }
  }

  function scanFilterMedia() {
    if (!isActive || !document.documentElement) return;
    try { scanMediaRoot(document); } catch (e) {}
  }

  function scheduleMediaScan() {
    if (mediaScanTimer) return;
    mediaScanTimer = setTimeout(() => { mediaScanTimer = null; scanFilterMedia(); }, 250);
  }

  const MEDIA_OBSERVE = { childList: true, subtree: true, attributes: true, attributeFilter: ["class", "style", "src", "data-src", "srcset"] };

  function tagPhotoBackgrounds(settings) {
    lastFilterSettings = settings || lastFilterSettings;
    scanFilterMedia();
    // Players often load their frame after the first scan, and lazy
    // images or background images can change later.
    if (!mediaObserver) {
      mediaObserver = new MutationObserver(() => { if (isActive) scheduleMediaScan(); });
    }
    mediaObserver.observe(document.documentElement, MEDIA_OBSERVE);
    for (const sr of shadowRootsSeen) {
      try { mediaObserver.observe(sr, MEDIA_OBSERVE); } catch (e) {}
    }
    if (!mediaLoadHooked) {
      mediaLoadHooked = true;
      document.addEventListener("load", e => {
        if (isActive && e.target && e.target.tagName === "IFRAME") scheduleMediaScan();
      }, true);
    }
  }

  function clearFilterMedia() {
    if (mediaObserver) mediaObserver.disconnect();
    if (mediaScanTimer) { clearTimeout(mediaScanTimer); mediaScanTimer = null; }
    for (const st of shadowSheets) { try { st.remove(); } catch (e) {} }
    shadowSheets.length = 0;
    shadowRootsSeen.clear();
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
    clearFilterMedia();
    for (const item of photoRefs) {
      const el = item.ref.deref();
      if (!el) continue;
      if (el.getAttribute("class") === item.last) restoreAttribute(el, "class", item.original);
      else { el.classList.remove("dw-photo-bg"); el.classList.remove(MEDIA_FRAME_CLASS); el.classList.remove(MEDIA_NESTED_CLASS); }
    }
    photoRefs = [];
    stopHoverWatch();
    clearChromeNeutralize();
    clearLinkBackgrounds();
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
    let inspected = 0;
    for (const m of mutations) {
      if (m.type === "attributes") {
        const t = m.target;
        if (t !== document.documentElement && t !== document.body) continue;
        if (m.attributeName === "style" && ownStyles.has(t) && ownStyles.get(t) === t.getAttribute("style")) continue;
        scheduleDarkCheck();
        return;
      }
      // Stylesheets added late can switch the whole page to a native theme,
      // and content painted late (a dark wrapper rendered by the page's
      // scripts) can make a page dark after the first check.
      if (m.type === "childList") {
        for (const n of m.addedNodes) {
          if (n.nodeType !== 1 || injectedStyles.includes(n)) continue;
          if (n.hasAttribute("data-dw-probe") || n.hasAttribute("data-dw-shadow-media")) continue;
          if (n.tagName !== "STYLE" && n.tagName !== "LINK") {
            // Only substantial visible content can change the page's overall
            // brightness. Ignore small updates and our own temporary probes.
            if (!n.isConnected || n.tagName === "SCRIPT") continue;
            if (inspected++ >= 50) break;
            let r = n.getBoundingClientRect();
            if (!r.width && !r.height && n.parentElement && getComputedStyle(n).display === "contents") {
              r = n.parentElement.getBoundingClientRect();
            }
            const w = Math.max(0, Math.min(r.right, innerWidth) - Math.max(r.left, 0));
            const h = Math.max(0, Math.min(r.bottom, innerHeight) - Math.max(r.top, 0));
            if (w * h < innerWidth * innerHeight * 0.1) continue;
          }
          scheduleDarkCheck();
          return;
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
        const bg = parseCssColor(getComputedStyle(el).backgroundColor);
        if (bg && bg.a > 0.05) {
          if (luminance(bg) < 0.3) dark++; else light++;
          break;
        }
        el = el.parentElement;
      }
    }
    if (dark + light === 0) {
      const bg = parseCssColor(getComputedStyle(document.body).backgroundColor);
      if (bg && bg.a > 0.05 && luminance(bg) < 0.25) return true;
      return paintedSurfacesAreDark();
    }
    if (dark > light) return true;
    // The ancestor walk stops at the first opaque background, even when a
    // photo paints over it. Look at what is painted on top at each point
    // before deciding the page is light.
    return paintedSurfacesAreDark();
  }

  // Classifies the topmost painted surface at a viewport point by walking
  // the paint stack (topmost first) instead of the ancestor chain.
  // Returns "dark", "light" or "media" (photos, video, background images).
  function paintedSurfaceAt(x, y, originalStyle) {
    let stack;
    try { stack = document.elementsFromPoint(x, y); } catch (e) { return null; }
    for (const el of stack) {
      if (el === document.documentElement) break;
      const tag = el.tagName;
      if (tag === "IMG" || tag === "VIDEO" || tag === "CANVAS" || tag === "IFRAME" ||
          tag === "EMBED" || tag === "OBJECT" || tag === "PICTURE") return "media";
      const cs = originalStyle(el);
      if (cs.visibility === "hidden") continue;
      const bgi = cs.backgroundImage;
      if (bgi && bgi !== "none" && bgi.includes("url(")) return "media";
      const bg = parseCssColor(cs.backgroundColor);
      if (bg && bg.a >= 0.5) return luminance(bg) < 0.3 ? "dark" : "light";
    }
    for (const el of [document.body, document.documentElement]) {
      if (!el) continue;
      const cs = originalStyle(el);
      const bgi = cs.backgroundImage;
      if (bgi && bgi !== "none" && bgi.includes("url(")) return "media";
      const bg = parseCssColor(cs.backgroundColor);
      if (bg && bg.a >= 0.5) return luminance(bg) < 0.3 ? "dark" : "light";
    }
    // Nothing painted: the browser's default canvas is white.
    return "light";
  }

  // Grid sample of painted surfaces. Photos and video are not counted
  // either way. The page counts as dark when dark surfaces outnumber
  // light ones and cover a real share of the viewport, so a dark header
  // or sidebar on a light page does not qualify.
  function paintedSurfacesAreDark() {
    if (!document.body || !innerWidth || !innerHeight) return false;
    // Judge the site's own colours, not ours. The anti-flash sheet paints
    // <html> dark, and Dynamic mode writes dark inline colours, so our
    // sheets are disabled and our inline writes on sampled elements are
    // swapped back to the site's original style while sampling. Restoring
    // only sampled elements keeps this cheap on pages with thousands of
    // themed rows. Nothing is painted in between.
    const sheets = [], saved = [], cache = new Map();
    const originalStyle = el => {
      if (cache.has(el)) return cache.get(el);
      const snap = styleSnapshots.get(el);
      if (snap) {
        syncSiteStyle(el);
        const now = el.getAttribute("style");
        if (now !== snap.original) {
          saved.push([el, now]);
          restoreAttribute(el, "style", snap.original);
        }
      }
      const cs = getComputedStyle(el);
      const value = {
        visibility: cs.visibility,
        backgroundImage: cs.backgroundImage,
        backgroundColor: cs.backgroundColor
      };
      cache.set(el, value);
      return value;
    };
    let dark = 0, light = 0;
    const cols = 9, rows = 7;
    try {
      for (const node of injectedStyles) {
        if (node.sheet && !node.sheet.disabled) {
          sheets.push(node.sheet);
          node.sheet.disabled = true;
        }
      }
      for (let i = 0; i < cols; i++) {
        for (let j = 0; j < rows; j++) {
          const kind = paintedSurfaceAt(innerWidth * (i + 0.5) / cols, innerHeight * (j + 0.5) / rows, originalStyle);
          if (kind === "dark") dark++;
          else if (kind === "light") light++;
        }
      }
    } finally {
      for (const [el, attr] of saved) restoreAttribute(el, "style", attr);
      for (const sheet of sheets) sheet.disabled = false;
    }
    const total = cols * rows;
    return dark >= total * 0.15 && dark >= light * 1.25;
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
    // Only themed sites keep an entry; turning theming off removes it, so
    // local storage does not collect every hostname that was visited.
    try {
      if (on) chrome.storage.local.set({ [FLASH_KEY]: true });
      else if (chrome.storage.local.remove) chrome.storage.local.remove(FLASH_KEY);
    } catch (e) {}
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

    if (s.mode === "dynamic") buildHoverOverrides();
    addStyle(STYLE_ID, s.mode === "filter" ? filterSheet(s) : baseSheet(s));
    if (s.customCss) addStyle(CUSTOM_ID, s.customCss);
    const run = () => {
      cancelPendingRun = null;
      if (!isActive || currentKey !== key) return;
      if (s.mode === "dynamic") {
        buildHoverOverrides();
        const st = injectedStyles.find(n => n.id === STYLE_ID);
        if (st) st.textContent = baseSheet(s);
        enqueue(document.body.querySelectorAll("*")); startObserver(); startHoverWatch(); startRecheckListeners();
      }
      else { tagPhotoBackgrounds(s); startChromeNeutralize(); }
      startLinkBackgrounds();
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
