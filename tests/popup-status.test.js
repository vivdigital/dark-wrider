const { describe, it } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");

const ROOT = path.join(__dirname, "..");
const read = rel => fs.readFileSync(path.join(ROOT, rel), "utf8");
const flush = async () => { for (let i = 0; i < 8; i++) await new Promise(r => setImmediate(r)); };

function makeEvent() {
  const listeners = [];
  return {
    listeners,
    addListener(fn) { listeners.push(fn); },
    async fire(...args) { for (const fn of listeners) await fn(...args); }
  };
}

function fakeElement(id = "", tagName = "DIV") {
  const classes = new Set();
  const children = [];
  return {
    id, tagName, textContent: "", value: "", checked: false, disabled: false, hidden: false,
    dataset: {}, style: { setProperty() {}, removeProperty() {} }, children,
    classList: {
      add(c) { classes.add(c); },
      remove(c) { classes.delete(c); },
      contains(c) { return classes.has(c); },
      toggle(c, force) { if (force === undefined ? !classes.has(c) : force) classes.add(c); else classes.delete(c); }
    },
    append(...n) { children.push(...n); },
    appendChild(n) { children.push(n); return n; },
    remove() {}, addEventListener() {}, focus() {}, click() {},
    querySelectorAll() { return []; }, matches() { return false; }
  };
}

// Popup + a simulated content script. The content script applies storage
// changes asynchronously (like the real one), and reports "dw-state" to the
// extension after each apply. Before it applies, "dw-get-state" still answers
// with the previously applied state — the race behind the stale status line.
function loadPopup({ host = "example.com", initialStore = {}, skippedDark = false, subframeActive = true } = {}) {
  const calls = [];
  const store = JSON.parse(JSON.stringify(initialStore));
  const storageChanged = makeEvent();
  const runtimeMessage = makeEvent();
  const els = {};
  for (const id of ["site-name", "site-status", "site-enabled", "site-note", "controls",
    "global-enabled", "auto-skip", "schedule-enabled", "schedule-start", "schedule-end",
    "custom-css", "save-css", "reset-site", "apply-all",
    "brightness", "brightness-out", "contrast", "contrast-out", "sepia", "sepia-out", "grayscale", "grayscale-out",
    "site-search", "site-list", "site-list-empty", "sites-count",
    "export", "import", "import-file", "tab-site", "tab-sites", "tab-settings"]) els[id] = fakeElement(id);
  els["schedule-start"].value = "19:00";
  els["schedule-end"].value = "07:00";
  const controls = [els.brightness, els.contrast, els.sepia, els.grayscale, els["reset-site"], els["apply-all"], els["custom-css"], els["save-css"]];
  els.controls.querySelectorAll = () => controls;
  const modeBtns = [fakeElement("", "BUTTON"), fakeElement("", "BUTTON")];
  modeBtns[0].dataset.mode = "dynamic";
  modeBtns[1].dataset.mode = "filter";
  const siteRows = [];
  els["site-list"].appendChild = n => { siteRows.push(n); return n; };
  Object.defineProperty(els["site-list"], "innerHTML", { set() { siteRows.length = 0; }, get() { return ""; } });
  const document = {
    readyState: "complete", activeElement: null, documentElement: fakeElement("", "HTML"),
    getElementById: id => els[id],
    createElement: tag => fakeElement("", tag.toUpperCase()),
    querySelectorAll(sel) {
      if (sel === "#mode button") return modeBtns;
      if (sel === "#controls button, #controls input, #controls textarea") return controls;
      return [];
    },
    addEventListener() {}
  };

  const sharedCtx = { console, URL, TextEncoder, Date, module: { exports: {} } };
  sharedCtx.exports = sharedCtx.module.exports;
  vm.createContext(sharedCtx);
  vm.runInContext(read("shared.js"), sharedCtx);
  const S = sharedCtx.module.exports;

  function assemble() {
    const sites = {};
    for (const [k, v] of Object.entries(store)) if (k.startsWith("darkWrider:site:")) sites[k.slice("darkWrider:site:".length)] = v;
    return S.nrAssemble(store["darkWrider:meta"], sites);
  }
  const page = { active: false, skippedDark: false, applies: 0 };
  function computeActive() {
    const st = assemble();
    const s = S.nrSettingsFor(st, host);
    return !!(st.globalEnabled && s.enabled && S.nrWithinSchedule(st) && !skippedDark);
  }
  page.active = computeActive();
  page.skippedDark = skippedDark;
  let lag = true; // content script applies on a later macrotask
  async function contentApply() {
    await new Promise(r => setTimeout(r, 5));
    page.active = computeActive();
    page.skippedDark = skippedDark && !page.active ? false : skippedDark;
    page.applies++;
    await runtimeMessage.fire({ type: "dw-state", active: page.active }, { tab: { id: 10 } });
  }

  const chrome = {
    runtime: { onMessage: runtimeMessage },
    tabs: {
      async query() { return [{ id: 10, url: "https://" + host + "/" }]; },
      async sendMessage(tabId, msg, options) {
        calls.push(options);
        if (msg && msg.type === "dw-get-state") {
          // Without frameId every frame may answer; a Filter-mode subframe is never themed.
          if (!options || options.frameId !== 0) return { active: subframeActive && page.active, skippedDark: false, inSchedule: true };
          return { active: page.active, skippedDark: page.skippedDark, inSchedule: true };
        }
        return undefined;
      }
    },
    storage: {
      onChanged: storageChanged,
      sync: {
        async get(keys) {
          if (keys == null) return { ...store };
          const list = Array.isArray(keys) ? keys : [keys];
          const out = {};
          for (const k of list) if (k in store) out[k] = store[k];
          return out;
        },
        async set(items) {
          const changes = {};
          for (const [k, v] of Object.entries(items)) { changes[k] = { oldValue: store[k], newValue: v }; store[k] = v; }
          setTimeout(() => storageChanged.fire(changes, "sync"), 0);
          if (lag) contentApply(); else { page.active = computeActive(); }
        },
        async remove(keys) {
          const list = Array.isArray(keys) ? keys : [keys];
          const changes = {};
          for (const k of list) { changes[k] = { oldValue: store[k] }; delete store[k]; }
          setTimeout(() => storageChanged.fire(changes, "sync"), 0);
          if (lag) contentApply(); else page.active = computeActive();
        }
      }
    }
  };
  const win = {
    document, chrome, console, URL, Blob, Map, Set, Date, JSON, Object, Array, Number, Math, TextEncoder,
    setTimeout, clearTimeout, setInterval: () => 0, addEventListener() {},
    MutationObserver: class { observe() {} disconnect() {} }
  };
  win.window = win;
  vm.createContext(win);
  vm.runInContext(read("shared.js"), win);
  vm.runInContext(read("popup.js"), win);
  const settle = async () => { await new Promise(r => setTimeout(r, 30)); await flush(); };
  return {
    calls,
    els, store, page, modeBtns, siteRows, settle, runtimeMessage, storageChanged,
    status: () => els["site-status"].textContent,
    async toggleSite(on) { els["site-enabled"].checked = on; await els["site-enabled"].onchange({ target: { checked: on } }); await settle(); },
    async setMode(mode) { await modeBtns.find(b => b.dataset.mode === mode).onclick(); await settle(); }
  };
}

describe("popup status follows the applied page state", () => {
  it("shows 'Dark mode is on' after toggling the site off and back on", async () => {
    const p = loadPopup();
    await p.settle();
    assert.equal(p.status(), "Dark mode is on");
    await p.toggleSite(false);
    assert.equal(p.status(), "Off for this site");
    assert.equal(p.page.active, false);
    await p.toggleSite(true);
    assert.equal(p.page.active, true, "page re-enabled");
    assert.equal(p.els["site-enabled"].checked, true);
    assert.equal(p.status(), "Dark mode is on");
    assert.equal(p.els["site-status"].classList.contains("on"), true);
  });

  it("shows 'Off for this site' after toggling on and off, repeatedly", async () => {
    const p = loadPopup();
    await p.settle();
    for (let i = 0; i < 3; i++) {
      await p.toggleSite(false);
      assert.equal(p.status(), "Off for this site");
      await p.toggleSite(true);
      assert.equal(p.status(), "Dark mode is on");
    }
  });

  it("stays correct in Filter mode after off and on", async () => {
    const p = loadPopup();
    await p.settle();
    await p.setMode("filter");
    await p.toggleSite(false);
    await p.toggleSite(true);
    assert.equal(p.page.active, true);
    assert.equal(p.status(), "Dark mode is on");
  });

  it("stays correct for a site already in the Sites list", async () => {
    const p = loadPopup({ initialStore: {
      "darkWrider:site:example.com": { enabled: true, mode: "dynamic", brightness: 90, contrast: 90, sepia: 0, grayscale: 0, customCss: "" }
    } });
    await p.settle();
    await p.toggleSite(false);
    await p.toggleSite(true);
    assert.equal(p.status(), "Dark mode is on");
  });

  it("updates when the current site is toggled from the Sites list", async () => {
    const p = loadPopup({ initialStore: {
      "darkWrider:site:example.com": { enabled: true, mode: "dynamic", brightness: 100, contrast: 100, sepia: 0, grayscale: 0, customCss: "" }
    } });
    await p.settle();
    const row = () => p.siteRows.find(li => li.children.some(c => c.textContent === "example.com"));
    const hostBtn = () => row().children.find(c => c.textContent === "example.com");
    await hostBtn().onclick();
    await p.settle();
    assert.equal(p.page.active, false);
    assert.equal(p.status(), "Off for this site");
    await hostBtn().onclick();
    await p.settle();
    assert.equal(p.page.active, true);
    assert.equal(p.status(), "Dark mode is on");
  });

  it("follows global default changes made outside the popup", async () => {
    const p = loadPopup();
    await p.settle();
    // Keyboard shortcut Alt+Shift+A turns Dark Wrider off everywhere.
    p.store["darkWrider:meta"] = { globalEnabled: false };
    await p.storageChanged.fire({ "darkWrider:meta": { newValue: { globalEnabled: false } } }, "sync");
    await p.settle();
    assert.equal(p.status(), "Off everywhere");
    assert.equal(p.els["global-enabled"].checked, false);
    p.store["darkWrider:meta"] = { globalEnabled: true };
    await p.storageChanged.fire({ "darkWrider:meta": { newValue: { globalEnabled: true } } }, "sync");
    await p.settle();
    assert.equal(p.status(), "Dark mode is on");
  });

  it("follows the global toggle in Settings off and back on", async () => {
    const p = loadPopup();
    await p.settle();
    p.els["global-enabled"].checked = false;
    await p.els["global-enabled"].onchange({ target: { checked: false } });
    await p.settle();
    assert.equal(p.status(), "Off everywhere");
    p.els["global-enabled"].checked = true;
    await p.els["global-enabled"].onchange({ target: { checked: true } });
    await p.settle();
    assert.equal(p.page.active, true);
    assert.equal(p.status(), "Dark mode is on");
  });

  it("still reports a page left alone because it is already dark", async () => {
    const p = loadPopup({ skippedDark: true });
    await p.settle();
    p.page.active = false;
    p.page.skippedDark = true;
    await p.runtimeMessage.fire({ type: "dw-state", active: false }, { tab: { id: 10 } });
    await p.settle();
    assert.equal(p.status(), "Left alone (already dark)");
  });

  it("ignores state reports from other tabs", async () => {
    const p = loadPopup();
    await p.settle();
    p.page.active = false;
    await p.runtimeMessage.fire({ type: "dw-state", active: false }, { tab: { id: 99 } });
    await p.settle();
    assert.equal(p.status(), "Dark mode is on");
  });

  it("reads the top frame, so a Filter-mode page with unthemed iframes shows on", async () => {
    const p = loadPopup({ subframeActive: false, initialStore: {
      "darkWrider:site:example.com": { enabled: true, mode: "filter", brightness: 100, contrast: 100, sepia: 0, grayscale: 0, customCss: "" }
    } });
    await p.settle();
    assert.equal(p.page.active, true);
    assert.equal(p.status(), "Dark mode is on");
    assert.ok(p.calls.length > 0 && p.calls.every(o => o && o.frameId === 0));
    await p.toggleSite(false);
    await p.toggleSite(true);
    assert.equal(p.status(), "Dark mode is on");
  });

  it("a fresh popup open reads the current applied state", async () => {
    const p = loadPopup({ initialStore: {
      "darkWrider:site:example.com": { enabled: true, mode: "dynamic", brightness: 100, contrast: 100, sepia: 0, grayscale: 0, customCss: "" }
    } });
    await p.settle();
    assert.equal(p.status(), "Dark mode is on");
    const q = loadPopup({ initialStore: {
      "darkWrider:site:example.com": { enabled: false, mode: "dynamic", brightness: 100, contrast: 100, sepia: 0, grayscale: 0, customCss: "" }
    } });
    await q.settle();
    assert.equal(q.status(), "Off for this site");
  });
});
