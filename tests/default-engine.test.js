const { describe, it } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");
const { spawnSync } = require("node:child_process");
const { loadShared, mockChrome } = require("./helpers");

const ROOT = path.join(__dirname, "..");

function background(initial = {}) {
  const { chrome, store } = mockChrome(initial);
  let installed;
  const event = () => ({ addListener() {} });
  chrome.runtime = {
    onInstalled: { addListener(fn) { installed = fn; } },
    onMessage: event(),
    onStartup: event()
  };
  chrome.commands = { onCommand: event() };
  chrome.action = { async setBadgeText() {}, async setIcon() {} };
  chrome.tabs = { onUpdated: event(), onActivated: event(), onRemoved: event(), async query() { return []; } };
  chrome.storage.onChanged = event();
  chrome.storage.local = chrome.storage.sync;
  const context = { chrome, console, URL, Map, Set, Date, JSON, Object, Array, Number, Math, TextEncoder };
  context.importScripts = f => vm.runInContext(fs.readFileSync(path.join(ROOT, f), "utf8"), context);
  vm.createContext(context);
  vm.runInContext(fs.readFileSync(path.join(ROOT, "background.js"), "utf8"), context);
  return { store, shared: loadShared(chrome), install: reason => installed({ reason }) };
}

describe("Filter default engine", () => {
  it("uses Filter for a fresh installation and keeps it after saving a site", async () => {
    const bg = background();
    await bg.install("install");
    assert.equal(bg.store["darkWrider:meta"].defaults.mode, "filter");
    assert.equal(bg.store["darkWrider:meta"].filterDefault, true);
    await bg.shared.nrSaveSite("example.com", { enabled: true, mode: "filter" });
    const s = await bg.shared.nrLoad();
    assert.equal(bg.shared.nrSettingsFor(s, "new-site.com").mode, "filter");
  });

  it("uses Filter without stored data and preserves new defaults when the first write is a site", async () => {
    const { chrome } = mockChrome();
    const sh = loadShared(chrome);
    assert.equal(sh.NR_DEFAULTS.defaults.mode, "filter");
    assert.equal(sh.nrSettingsFor(await sh.nrLoad(), "example.com").mode, "filter");
    assert.equal(sh.nrSettingsFor(await sh.nrLoadForHost("example.com"), "example.com").mode, "filter");
    await sh.nrSaveSite("example.com", { enabled: true, mode: "dynamic", engineChosen: true });
    const s = await sh.nrLoad();
    assert.equal(s.filterDefault, true);
    assert.equal(sh.nrSettingsFor(s, "example.com").mode, "dynamic");
    assert.equal(sh.nrSettingsFor(s, "other.com").mode, "filter");
  });

  for (const [name, initial, expected] of [
    ["stored Dynamic", { "darkWrider:meta": { defaults: { mode: "dynamic" } } }, "dynamic"],
    ["stored Filter", { "darkWrider:meta": { defaults: { mode: "filter" } } }, "filter"],
    ["metadata without an engine", { "darkWrider:meta": { globalEnabled: true } }, "dynamic"],
    ["only site settings", { "darkWrider:site:other.com": { enabled: true, mode: "filter" } }, "dynamic"],
    ["an upgrade without stored settings", {}, "dynamic"],
    ["legacy settings", { [["ni", "ght", "Wr", "ider"].join("") + ":meta"]: { defaults: { mode: "dynamic" } } }, "dynamic"]
  ]) {
    it("preserves the previous engine on upgrade with " + name, async () => {
      const data = JSON.parse(JSON.stringify(initial));
      data["darkWrider:site:chosen.com"] = { enabled: true, mode: "dynamic" };
      const bg = background(data);
      await bg.install("update");
      const s = await bg.shared.nrLoad();
      assert.equal(bg.shared.nrSettingsFor(s, "new-site.com").mode, expected);
      assert.equal(bg.shared.nrSettingsFor(s, "chosen.com").mode, "dynamic");
      assert.notEqual(s.filterDefault, true);
      await bg.shared.nrPatchMeta({ oled: true });
      const page = await bg.shared.nrLoadForHost("new-site.com");
      assert.equal(bg.shared.nrSettingsFor(page, "new-site.com").mode, expected);
    });
  }

  it("preserves Dynamic when updating an installation with completely empty storage", async () => {
    const bg = background();
    await bg.install("update");
    assert.equal((await bg.shared.nrLoad()).defaults.mode, "dynamic");
    assert.notEqual(bg.store["darkWrider:meta"].filterDefault, true);
  });

  it("shows and applies the right engine in the popup and Balanced preset", { skip: false }, t => {
    const res = spawnSync("python3", [path.join(ROOT, "tools", "popup_fixture.py")], { encoding: "utf8", timeout: 180000 });
    if (res.status === 3 && process.env.DW_REQUIRE_BROWSER !== "1") return t.skip("browser unavailable");
    assert.equal(res.status, 0, res.stderr || res.stdout);
    const out = JSON.parse(res.stdout.trim().split(String.fromCharCode(10)).pop());
    assert.deepEqual(out.errors, []);
    const pair = mode => ({ before: mode, balanced: mode });
    assert.deepEqual(out.engines.empty, pair("filter"));
    assert.deepEqual(out.engines.fresh, { before: "filter", balanced: "filter", chosen: "dynamic", reloaded: "dynamic" });
    assert.deepEqual(out.engines.legacy, pair("dynamic"));
    assert.deepEqual(out.engines.legacy_missing, pair("dynamic"));
    assert.deepEqual(out.engines.legacy_filter, pair("filter"));
    assert.deepEqual(out.engines.explicit, pair("dynamic"));
    assert.deepEqual(out.engines.global_choice, pair("dynamic"));
  });
});
