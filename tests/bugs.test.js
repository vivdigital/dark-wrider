const { describe, it } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");

// Pre-rename storage-key prefix, assembled from parts so the former name is not written out.
const LEGACY = ["ni", "ght", "Wr", "ider"].join("");

const ROOT = path.join(__dirname, "..");
const read = rel => fs.readFileSync(path.join(ROOT, rel), "utf8");

function makeEvent() {
  const listeners = [];
  return {
    addListener(fn) { listeners.push(fn); },
    async fire(...args) {
      for (const fn of listeners) await fn(...args);
    }
  };
}

function flush() {
  return new Promise(r => setImmediate(r));
}

function loadBackground({ activeTab, store = {}, sendMessageImpl = null } = {}) {
  const data = { ...store };
  const badges = [];
  const icons = [];
  const writes = [];
  const tabs = new Map();
  if (activeTab) tabs.set(activeTab.id, activeTab);

  const onMessage = makeEvent();
  const onActivated = makeEvent();
  const onUpdated = makeEvent();
  const onRemoved = makeEvent();
  const onCommand = makeEvent();
  const onChanged = makeEvent();
  const onInstalled = makeEvent();

  const chrome = {
    runtime: {
      onInstalled,
      onMessage
    },
    commands: { onCommand },
    action: {
      async setBadgeText(arg) { badges.push({ type: "text", ...arg }); },
      async setBadgeBackgroundColor(arg) { badges.push({ type: "color", ...arg }); },
      async setIcon(arg) { icons.push({ ...arg }); }
    },
    tabs: {
      async query() { return activeTab ? [activeTab] : []; },
      async get(id) { return tabs.get(id) || null; },
      async sendMessage(tabId, msg) {
        if (sendMessageImpl) return sendMessageImpl(tabId, msg);
        throw new Error("no receiver");
      },
      onActivated,
      onUpdated,
      onRemoved
    },
    storage: {
      sync: {
        async get(keys) {
          if (keys == null) return { ...data };
          const list = Array.isArray(keys) ? keys : [keys];
          const out = {};
          for (const k of list) if (Object.prototype.hasOwnProperty.call(data, k)) out[k] = data[k];
          return out;
        },
        async set(items) {
          writes.push(Object.keys(items));
          Object.assign(data, items);
        },
        async remove(keys) {
          const list = Array.isArray(keys) ? keys : [keys];
          for (const k of list) delete data[k];
        }
      },
      onChanged
    }
  };

  const context = { chrome, console, URL, Map, Set, Date, JSON, Object, Array, Number, Math, TextEncoder };
  context.importScripts = file => {
    vm.runInContext(read(file), context, { filename: path.join(ROOT, file) });
  };
  vm.createContext(context);
  vm.runInContext(read("background.js"), context, { filename: path.join(ROOT, "background.js") });

  return {
    chrome, data, badges, icons, writes, tabs,
    events: { onMessage, onActivated, onUpdated, onRemoved, onCommand, onChanged, onInstalled },
    setActiveTab(tab) {
      activeTab = tab;
      if (tab) tabs.set(tab.id, tab);
    },
    lastBadge(tabId) {
      const texts = badges.filter(b => b.type === "text" && b.tabId === tabId);
      return texts.length ? texts[texts.length - 1].text : undefined;
    },
    // "on" / "off" from the last toolbar icon set for the tab, or undefined.
    lastIcon(tabId) {
      const calls = icons.filter(i => i.tabId === tabId);
      if (!calls.length) return undefined;
      const p = calls[calls.length - 1].path || {};
      if (p[16] === "icons/icon16.png" && p[32] === "icons/icon32.png") return "on";
      if (p[16] === "icons/icon16-off.png" && p[32] === "icons/icon32-off.png") return "off";
      return JSON.stringify(p);
    },
    badgeTextsNeverShown() {
      return badges.every(b => b.type !== "text" || b.text === "");
    }
  };
}

describe("background.js bug fixes", () => {
  it("shows the dimmed icon with no badge text and ignores toggle-site on restricted browser pages", async () => {
    const bg = loadBackground({ activeTab: { id: 1, url: "chrome://extensions" } });
    await bg.events.onUpdated.fire(1, { status: "complete" }, { id: 1, url: "chrome://extensions" });
    await flush();
    assert.equal(bg.lastIcon(1), "off");
    assert.equal(bg.lastBadge(1), "");

    await bg.events.onCommand.fire("toggle-site");
    await flush();
    assert.equal(bg.writes.length, 0);
    assert.equal(bg.data["darkWrider:site:extensions"], undefined);
  });

  it("keeps the dimmed icon on a skipped-dark page across tabs.onUpdated complete", async () => {
    const tab = { id: 2, url: "https://example.com/" };
    const bg = loadBackground({
      activeTab: tab,
      sendMessageImpl: async () => ({ active: false, skippedDark: true })
    });
    await bg.events.onUpdated.fire(2, { status: "complete" }, tab);
    await flush();
    assert.equal(bg.lastIcon(2), "off");
    assert.equal(bg.lastBadge(2), "");
  });

  it("falls back to cached dw-state when content script is unreachable", async () => {
    const tab = { id: 3, url: "https://dark.example.com/" };
    const bg = loadBackground({ activeTab: tab });
    await bg.events.onMessage.fire({ type: "dw-state", active: false }, { tab });
    await bg.events.onUpdated.fire(3, { status: "complete" }, tab);
    await flush();
    assert.equal(bg.lastIcon(3), "off");
    assert.equal(bg.lastBadge(3), "");

    // Navigating to a new URL invalidates the cached state.
    const nextTab = { id: 3, url: "https://light.example.com/" };
    bg.setActiveTab(nextTab);
    await bg.events.onUpdated.fire(3, { url: nextTab.url }, nextTab);
    await bg.events.onUpdated.fire(3, { status: "complete" }, nextTab);
    await flush();
    assert.equal(bg.lastIcon(3), "on");
    assert.equal(bg.lastBadge(3), "");
    assert.ok(bg.badgeTextsNeverShown());
  });

  it("asks the live content script on storage change so a skipped-dark page never shows the bright icon", async () => {
    const tab = { id: 5, url: "https://dark.example.com/" };
    const asked = [];
    const bg = loadBackground({
      activeTab: tab,
      store: {
        "darkWrider:meta": { globalEnabled: true, autoSkipDark: true },
        "darkWrider:site:dark.example.com": { enabled: true, mode: "dynamic", brightness: 90, contrast: 100, sepia: 0, grayscale: 0, customCss: "" }
      },
      sendMessageImpl: async (tabId, msg) => {
        asked.push(msg.type);
        return { active: false, skippedDark: true };
      }
    });
    await bg.events.onChanged.fire({ "darkWrider:site:dark.example.com": { newValue: { brightness: 90 } } }, "sync");
    await flush();
    await flush();
    assert.deepEqual(asked, ["dw-get-state"]);
    assert.equal(bg.icons.some(i => i.tabId === 5 && i.path[16] === "icons/icon16.png"), false);
    assert.equal(bg.lastIcon(5), "off");
    assert.equal(bg.lastBadge(5), "");

    // Meta changes take the same live-first path.
    await bg.events.onChanged.fire({ "darkWrider:meta": { newValue: { globalEnabled: true } } }, "sync");
    await flush();
    await flush();
    assert.equal(bg.icons.some(i => i.tabId === 5 && i.path[16] === "icons/icon16.png"), false);
    assert.equal(bg.lastIcon(5), "off");
    assert.ok(bg.badgeTextsNeverShown());
  });

  it("falls back to storage on storage change when the tab can't be reached", async () => {
    const tab = { id: 6, url: "https://example.com/" };
    const bg = loadBackground({
      activeTab: tab,
      store: {
        "darkWrider:meta": { globalEnabled: true, autoSkipDark: true },
        "darkWrider:site:example.com": { enabled: false, mode: "dynamic" }
      }
    });
    await bg.events.onChanged.fire({ "darkWrider:site:example.com": { newValue: { enabled: false } } }, "sync");
    await flush();
    await flush();
    assert.equal(bg.lastIcon(6), "off");
    assert.equal(bg.lastBadge(6), "");
  });

  it("ignores storage.onChanged events for unrelated hosts", async () => {
    const tab = { id: 4, url: "https://example.com/" };
    const bg = loadBackground({ activeTab: tab });
    await bg.events.onChanged.fire({ "darkWrider:site:other.com": { newValue: {} } }, "sync");
    await flush();
    assert.equal(bg.badges.length, 0);
    assert.equal(bg.icons.length, 0);
  });

  it("switches to the bright icon when the content script reports the page is themed, with empty badge text", async () => {
    const tab = { id: 7, url: "https://example.com/" };
    const bg = loadBackground({ activeTab: tab });
    await bg.events.onMessage.fire({ type: "dw-state", active: true }, { tab });
    await flush();
    assert.equal(bg.lastIcon(7), "on");
    assert.equal(JSON.stringify(bg.icons[bg.icons.length - 1].path), JSON.stringify({ 16: "icons/icon16.png", 32: "icons/icon32.png" }));

    await bg.events.onMessage.fire({ type: "dw-state", active: false }, { tab });
    await flush();
    assert.equal(bg.lastIcon(7), "off");
    assert.equal(JSON.stringify(bg.icons[bg.icons.length - 1].path), JSON.stringify({ 16: "icons/icon16-off.png", 32: "icons/icon32-off.png" }));
    assert.ok(bg.badges.length > 0);
    assert.ok(bg.badgeTextsNeverShown());
    assert.equal(bg.badges.some(b => b.type === "color"), false);
  });

  it("falls back to storage for the icon state when the tab can't be reached", async () => {
    const tab = { id: 8, url: "https://example.com/" };
    const bg = loadBackground({
      activeTab: tab,
      store: {
        "darkWrider:meta": { globalEnabled: true },
        "darkWrider:site:example.com": { enabled: true, mode: "dynamic" }
      }
    });
    await bg.events.onUpdated.fire(8, { status: "complete" }, tab);
    await flush();
    assert.equal(bg.lastIcon(8), "on");
    assert.ok(bg.badgeTextsNeverShown());
  });

  it("clears any stale global badge text on install and ships the dimmed OFF icons", async () => {
    const bg = loadBackground({});
    await bg.events.onInstalled.fire({ reason: "update" });
    await flush();
    assert.ok(bg.badges.some(b => b.type === "text" && b.text === "" && b.tabId === undefined));
    const manifest = JSON.parse(read("manifest.json"));
    assert.equal(manifest.action.default_icon["16"], "icons/icon16.png");
    assert.equal(manifest.action.default_icon["32"], "icons/icon32.png");
    for (const rel of ["icons/icon16-off.png", "icons/icon32-off.png"]) {
      assert.ok(fs.existsSync(path.join(ROOT, rel)), "missing " + rel);
    }
  });
});

function createFakeElement(id = "", tagName = "DIV") {
  const classes = new Set();
  const attrs = new Map();
  const children = [];
  const el = {
    id, tagName, textContent: "", value: "", checked: false, disabled: false, hidden: false,
    dataset: {}, style: { setProperty() {}, removeProperty() {}, getPropertyValue() { return ""; }, getPropertyPriority() { return ""; } },
    children,
    classList: {
      add(c) { classes.add(c); },
      remove(c) { classes.delete(c); },
      contains(c) { return classes.has(c); },
      toggle(c, force) { if (force === undefined ? !classes.has(c) : force) classes.add(c); else classes.delete(c); }
    },
    setAttribute(k, v) { attrs.set(k, String(v)); },
    getAttribute(k) { return attrs.get(k) ?? null; },
    hasAttribute(k) { return attrs.has(k); },
    removeAttribute(k) { attrs.delete(k); },
    append(...nodes) { children.push(...nodes); },
    appendChild(node) { children.push(node); return node; },
    remove() { if (this._parent) this._parent.removeChild(this); },
    addEventListener() {},
    removeEventListener() {},
    focus() {},
    click() {},
    querySelectorAll() { return []; },
    matches() { return false; }
  };
  return el;
}

describe("content.js anti-flash bug fixes", () => {
  function runContent({ isTop = true, host = "example.com", flashFlag = true, siteEnabled = false } = {}) {
    let resolveFlash;
    const flashPromise = new Promise(r => { resolveFlash = r; });
    const localWrites = [];
    const byId = new Map();
    const headChildren = [];

    const docEl = createFakeElement("", "HTML");
    const head = {
      appendChild(node) {
        headChildren.push(node);
        if (node.id) byId.set(node.id, node);
      }
    };
    const body = createFakeElement("", "BODY");
    body.querySelectorAll = () => [];
    const document = {
      readyState: "complete",
      documentElement: docEl,
      head,
      body,
      styleSheets: [],
      adoptedStyleSheets: [],
      getElementById: id => byId.get(id) || null,
      createElement: tag => {
        const el = createFakeElement("", tag.toUpperCase());
        el.remove = () => {
          const idx = headChildren.indexOf(el);
          if (idx >= 0) headChildren.splice(idx, 1);
          if (el.id) byId.delete(el.id);
        };
        return el;
      },
      querySelectorAll: () => [],
      addEventListener() {},
      removeEventListener() {},
      elementFromPoint: () => null
    };

    const syncData = {
      "darkWrider:meta": { globalEnabled: true, autoSkipDark: false },
      [`darkWrider:site:${host}`]: { enabled: siteEnabled, mode: "filter" }
    };
    const chrome = {
      storage: {
        sync: {
          async get(keys) {
            const list = Array.isArray(keys) ? keys : [keys];
            const out = {};
            for (const k of list) if (k in syncData) out[k] = syncData[k];
            return out;
          }
        },
        local: {
          get() { return flashPromise; },
          async set(items) { localWrites.push(items); }
        },
        onChanged: { addListener() {} }
      },
      runtime: {
        sendMessage: async () => {},
        onMessage: { addListener() {} }
      }
    };

    const win = {
      top: null,
      innerWidth: 1024,
      innerHeight: 768,
      location: {
        hostname: isTop ? host : "embed.other.com",
        pathname: "/",
        ancestorOrigins: isTop ? [] : [`https://${host}`]
      },
      document,
      chrome,
      console,
      URL, Map, Set, WeakMap, WeakSet, Date, JSON, Object, Array, Number, Math,
      setTimeout, clearTimeout, setInterval: () => 0, clearInterval() {},
      requestAnimationFrame: cb => cb(),
      getComputedStyle: () => ({ backgroundColor: "rgb(255, 255, 255)", color: "rgb(0, 0, 0)", backgroundImage: "none", borderTopColor: "rgba(0,0,0,0)" }),
      MutationObserver: class { observe() {} disconnect() {} },
      CSSKeyframesRule: class {}
    };
    win.window = win;
    win.top = isTop ? win : {};
    vm.createContext(win);
    vm.runInContext(read("shared.js"), win, { filename: path.join(ROOT, "shared.js") });
    vm.runInContext(read("content.js"), win, { filename: path.join(ROOT, "content.js") });
    return {
      byId,
      localWrites,
      resolveFlash: () => resolveFlash({ [`darkWrider:flash:${host}`]: flashFlag })
    };
  }

  it("does not inject pre-style if storage.local resolves after apply() turned theming off", async () => {
    const c = runContent({ isTop: true, host: "example.com", flashFlag: true, siteEnabled: false });
    await flush();
    assert.equal(c.byId.get("dark-wrider-style"), undefined);
    c.resolveFlash();
    await flush();
    assert.equal(c.byId.get("dark-wrider-style"), undefined);
  });

  it("prevents Filter-mode iframes from writing the top host flash flag", async () => {
    const c = runContent({ isTop: false, host: "docs.google.com", flashFlag: true, siteEnabled: true });
    await flush();
    c.resolveFlash();
    await flush();
    assert.equal(c.localWrites.length, 0);
    assert.equal(c.byId.get("dark-wrider-style"), undefined);
  });
});

describe("popup.js bug fixes", () => {
  function loadPopup({ tabUrl = "https://example.com/", initialStore = {}, rejectSave = false } = {}) {
    const store = { ...initialStore };
    const writes = [];
    const removes = [];
    const els = {};
    const ids = [
      "site-name", "site-status", "site-enabled", "site-note", "controls",
      "global-enabled", "auto-skip", "schedule-enabled", "schedule-start", "schedule-end",
      "custom-css", "save-css", "reset-site", "apply-all",
      "brightness", "brightness-out", "contrast", "contrast-out",
      "sepia", "sepia-out", "grayscale", "grayscale-out",
      "site-search", "site-list", "site-list-empty", "sites-count",
      "export", "import", "import-file", "tab-site", "tab-sites", "tab-settings"
    ];
    for (const id of ids) els[id] = createFakeElement(id);
    els["schedule-start"].value = "19:00";
    els["schedule-end"].value = "07:00";
    const controlChildren = [
      els["brightness"], els["contrast"], els["sepia"], els["grayscale"],
      els["reset-site"], els["apply-all"], els["custom-css"], els["save-css"]
    ];
    els["controls"].querySelectorAll = () => controlChildren;
    const modeBtns = [createFakeElement("", "BUTTON"), createFakeElement("", "BUTTON")];
    modeBtns[0].dataset.mode = "dynamic";
    modeBtns[1].dataset.mode = "filter";

    const timers = new Map();
    let nextTimer = 1;
    const listeners = {};
    const document = {
      readyState: "complete",
      activeElement: null,
      documentElement: createFakeElement("", "HTML"),
      getElementById: id => els[id],
      createElement: tag => createFakeElement("", tag.toUpperCase()),
      querySelectorAll(sel) {
        if (sel === "#mode button") return modeBtns;
        if (sel === "#controls button, #controls input, #controls textarea") return controlChildren;
        if (sel === "#tabs button") return [];
        return [];
      },
      addEventListener() {}
    };

    const chrome = {
      tabs: {
        async query() { return [{ id: 10, url: tabUrl }]; },
        async sendMessage() { return { active: true, skippedDark: false }; }
      },
      storage: {
        sync: {
          async get(keys) {
            if (keys == null) return { ...store };
            const list = Array.isArray(keys) ? keys : [keys];
            const out = {};
            for (const k of list) if (k in store) out[k] = store[k];
            return out;
          },
          async set(items) {
            if (rejectSave) throw new Error("QUOTA_BYTES_PER_ITEM exceeded");
            writes.push(items);
            Object.assign(store, items);
          },
          async remove(keys) {
            const list = Array.isArray(keys) ? keys : [keys];
            removes.push(...list);
            for (const k of list) delete store[k];
          }
        }
      }
    };

    const win = {
      document, chrome, console, URL, Blob, Map, Set, Date, JSON, Object, Array, Number, Math, TextEncoder,
      setTimeout(fn) { const id = nextTimer++; timers.set(id, fn); return id; },
      clearTimeout(id) { timers.delete(id); },
      setInterval: () => 0,
      addEventListener(ev, fn) { listeners[ev] = fn; },
      MutationObserver: class { observe() {} disconnect() {} }
    };
    win.window = win;
    vm.createContext(win);
    vm.runInContext(read("shared.js"), win, { filename: path.join(ROOT, "shared.js") });
    vm.runInContext(read("popup.js"), win, { filename: path.join(ROOT, "popup.js") });

    return {
      els, store, writes, removes, timers, listeners,
      setRejectSave(v) { rejectSave = v; },
      async runTimers() {
        const pending = [...timers.values()];
        timers.clear();
        for (const fn of pending) await fn();
        await flush();
      }
    };
  }

  it("disables controls on chrome:// pages", async () => {
    const p = loadPopup({ tabUrl: "chrome://extensions" });
    await flush();
    assert.equal(p.els["site-name"].textContent, "This page can't be themed");
    assert.equal(p.els["site-enabled"].disabled, true);
    assert.equal(p.els["controls"].classList.contains("disabled"), true);
    assert.equal(p.els["reset-site"].disabled, true);
    assert.equal(p.els["apply-all"].disabled, true);
  });

  it("cancels a pending debounced slider save when reset-site is clicked", async () => {
    const p = loadPopup({
      tabUrl: "https://example.com/",
      initialStore: {
        "darkWrider:site:example.com": { enabled: true, mode: "dynamic", brightness: 100, contrast: 100, sepia: 0, grayscale: 0, customCss: "" }
      }
    });
    await flush();
    p.els["brightness"].oninput({ target: { value: "80" } });
    assert.equal(p.timers.size, 1);
    await p.els["reset-site"].onclick();
    assert.equal(p.timers.size, 0);
    await p.runTimers();
    assert.deepEqual(p.removes, ["darkWrider:site:example.com", LEGACY + ":site:example.com"]);
    assert.equal(p.writes.length, 0);
  });

  it("preserves unsaved Custom CSS across debounced slider saves and rejected CSS saves", async () => {
    const p = loadPopup({
      tabUrl: "https://example.com/",
      initialStore: {
        "darkWrider:site:example.com": { enabled: true, mode: "dynamic", brightness: 100, contrast: 100, sepia: 0, grayscale: 0, customCss: ".old{}" }
      }
    });
    await flush();
    p.els["custom-css"].value = ".draft { color: red; }";
    p.els["custom-css"].oninput();

    p.els["brightness"].oninput({ target: { value: "90" } });
    await p.runTimers();
    await flush();
    assert.equal(p.els["custom-css"].value, ".draft { color: red; }");

    // Failed save-css keeps cssDirty true so a later slider save won't wipe the text.
    p.setRejectSave(true);
    p.els["save-css"].onclick();
    await flush();
    p.setRejectSave(false);
    p.els["contrast"].oninput({ target: { value: "105" } });
    await p.runTimers();
    await flush();
    assert.equal(p.els["custom-css"].value, ".draft { color: red; }");
  });

  it("reports JSON syntax errors separately from sync-quota import errors", async () => {
    const p = loadPopup({ tabUrl: "https://example.com/" });
    await flush();

    const fileEvt = text => ({ target: { files: [{ text: async () => text }], value: "x" } });
    await p.els["import-file"].onchange(fileEvt("{not json"));
    assert.match(p.els["site-note"].textContent, /isn't valid settings JSON/);

    await p.els["import-file"].onchange(fileEvt(JSON.stringify({
      sites: { "example.com": { enabled: true, customCss: "a".repeat(9000) } }
    })));
    assert.match(p.els["site-note"].textContent, /8 KB limit/);

    p.setRejectSave(true);
    await p.els["import-file"].onchange(fileEvt(JSON.stringify({
      sites: { "example.com": { enabled: true, customCss: "" } }
    })));
    assert.match(p.els["site-note"].textContent, /storage quota exceeded/);
  });
});
