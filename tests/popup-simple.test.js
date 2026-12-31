const { describe, it } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { spawnSync } = require("node:child_process");
const { loadShared } = require("./helpers");

const ROOT = path.join(__dirname, "..");
const read = rel => fs.readFileSync(path.join(ROOT, rel), "utf8");
const S = loadShared();

describe("simplified popup", () => {
  it("Balanced matches the built-in defaults", () => {
    for (const key of Object.keys(S.NR_LOOKS.balanced)) {
      if (key === "oled") assert.equal(S.NR_LOOKS.balanced.oled, false);
      else assert.equal(S.NR_LOOKS.balanced[key], S.nrSettingsFor(S.nrAssemble({}, {}), "example.com")[key], key);
    }
    assert.equal(S.nrLookFor({ oled: false }, {}), "balanced");
  });

  it("recognizes every quick look and custom slider values", () => {
    for (const [name, look] of Object.entries(S.NR_LOOKS)) {
      assert.equal(S.nrLookFor({ oled: false }, { ...look }), name);
      assert.equal(S.nrLookFor({ oled: false }, { ...look, brightness: 75 }), "custom");
    }
  });

  it("resolves per-site OLED over the global option and inherits existing global settings", () => {
    assert.equal(S.nrOledFor({ oled: false }, {}), false);
    assert.equal(S.nrOledFor({ oled: true }, {}), true);
    assert.equal(S.nrOledFor({ oled: false }, { oled: true }), true);
    assert.equal(S.nrOledFor({ oled: true }, { oled: false }), false);
    assert.equal(S.nrOledFor({ oled: true }, { oled: null }), true);
    assert.equal(S.nrLookFor({ oled: true }, {}), "black");
    const state = S.nrAssemble({}, { "example.com": { oled: true }, "app.example.com": { oled: false } });
    assert.equal(S.nrOledFor(state, S.nrSettingsFor(state, "news.example.com")), true);
    assert.equal(S.nrOledFor(state, S.nrSettingsFor(state, "app.example.com")), false);
  });

  it("preserves per-site OLED choices on import", () => {
    const { state, error } = S.nrNormalizeImported({
      sites: { "example.com": { oled: true }, "other.com": { oled: false }, "third.com": { oled: "yes" } },
      defaults: { oled: true }
    });
    assert.ok(!error);
    assert.equal(state.sites["example.com"].oled, true);
    assert.equal(state.sites["other.com"].oled, false);
    assert.equal("oled" in state.sites["third.com"], false);
    assert.equal(state.defaults.oled, true);
  });

  it("translates the new popup labels into all six locales", () => {
    const load = loc => JSON.parse(read("_locales/" + loc + "/messages.json"));
    const en = load("en");
    const keys = ["quickLooks", "lookSoft", "lookBalanced", "lookDeep", "lookBlack", "lookCustom", "fineTune"];
    for (const loc of ["en", "es", "pt_BR", "de", "fr", "ja"]) {
      const messages = load(loc);
      for (const key of keys) {
        assert.ok(messages[key] && messages[key].message.trim(), loc + ":" + key);
        if (loc !== "en") assert.notEqual(messages[key].message, en[key].message, loc + ":" + key);
      }
    }
  });
});

const fixture = path.join(ROOT, "tools", "popup_fixture.py");
const res = spawnSync("python3", [fixture], { encoding: "utf8", timeout: 120000 });
if (res.status !== 0 && !(res.status === 3 && process.env.DW_REQUIRE_BROWSER !== "1")) {
  throw new Error("popup fixture failed: " + (res.stderr || res.stdout || res.error));
}
const r = res.status === 0 ? JSON.parse(res.stdout.trim().split(String.fromCharCode(10)).pop()) : null;

describe("simplified popup (browser)", { skip: r === null }, () => {
  it("shows only the main controls by default", () => {
    const l = r.layout;
    assert.equal(l.top, true);
    assert.deepEqual(l.sliders, ["brightness"]);
    assert.equal(l.fineOpen, false);
    assert.deepEqual(l.fine, ["mode", "contrast", "grayscale", "sepia", "warmth", "saturation", "dim", "reset-site", "apply-all"]);
    assert.deepEqual(l.looks, ["Soft", "Balanced", "Deep", "True black"]);
    assert.equal(new Set(l.tops).size, 1);
    assert.equal(l.fits, true);
    assert.equal(l.radius, "8px");
    assert.equal(l.activeBg, "rgb(158, 27, 34)");
    assert.equal(l.activeShadow, "none");
    assert.deepEqual(r.default.selected, ["balanced"]);
  });

  it("saves each quick look for this site and preserves engine, CSS and other sites", () => {
    for (const name of ["soft", "balanced", "deep", "black"]) {
      const result = r.looks[name];
      // Per-site records store only the user's changes; resolve them the
      // way the popup and content script do before comparing.
      const site = S.nrSettingsFor(S.nrAssemble(result.meta, { "example.com": result.site }), "example.com");
      for (const [key, value] of Object.entries(S.NR_LOOKS[name])) {
        if (key === "oled") assert.equal(S.nrOledFor(S.nrAssemble(result.meta, {}), site), value, name + ":oled");
        else assert.equal(site[key], value, name + ":" + key);
      }
      assert.equal(result.brightness, site.brightness);
      assert.equal(result.contrast, site.contrast);
      assert.equal(result.warmth, site.warmth);
      assert.equal(result.dim, site.dim);
      assert.deepEqual(result.selected, [name]);
      assert.deepEqual(result.pressed, [name]);
      assert.equal(result.custom, false);
      assert.equal(site.mode, "filter");
      assert.equal(site.customCss, "body { color: red; }");
      assert.deepEqual(result.other, r.default.other);
      assert.notEqual(result.meta.oled, true);
    }
  });

  it("shows Custom after a manual change and lets a look replace a pending change", () => {
    assert.deepEqual(r.custom.selected, []);
    assert.deepEqual(r.custom.pressed, []);
    assert.equal(r.custom.custom, true);
    assert.deepEqual(r.after_pending.selected, ["soft"]);
    assert.equal(S.nrSettingsFor(S.nrAssemble(r.after_pending.meta, { "example.com": r.after_pending.site }), "example.com").brightness, 100);
  });

  it("opens Fine-tune and remembers whether it was open", () => {
    assert.equal(r.fine.open, true);
    assert.equal(r.fine.engine, true);
    assert.deepEqual(r.fine.visible, ["contrast", "grayscale", "sepia", "warmth", "saturation", "dim", "reset-site", "apply-all"]);
    assert.equal(r.fine.saved, true);
    assert.equal(r.fine_restored, true);
    assert.equal(r.fine_closed, true);
    assert.equal(r.engine.site.mode, "dynamic");
  });

  it("edits per-site Custom CSS in Settings", () => {
    assert.equal(r.layout.cssInSettings, true);
    assert.deepEqual(r.css_before, { visible: true, value: "body { color: red; }", site: "example.com" });
    assert.equal(r.css_after.site.customCss, "main { outline: 0; }");
    assert.deepEqual(r.css_after.other, r.default.other);
  });

  it("keeps defaults, reset and the global OLED option working together", () => {
    assert.equal(r.defaults.meta.defaults.oled, true);
    assert.equal(r.defaults.meta.defaults.customCss, "");
    assert.equal(r.global_on.meta.oled, true);
    assert.equal("oled" in r.global_on.site, false);
    assert.equal(S.nrOledFor(r.global_on.meta, S.nrSettingsFor(S.nrAssemble(r.global_on.meta, {}), "new.example")), true);
    assert.equal(r.global_off.meta.oled, false);
    assert.deepEqual(r.global_off.selected, ["balanced"]);
    assert.equal(r.reset.site, null);
    assert.deepEqual(r.reset.selected, ["balanced"]);
  });

  it("reports a site from the quiet footer without sending anything earlier", () => {
    assert.equal(r.layout.reportInFooter, true);
    assert.equal(r.layout.reportVisible, true);
    assert.ok(r.layout.reportFont <= 12);
    assert.ok(r.layout.reportTop >= r.layout.controlsBottom);
    assert.equal(r.reports_before_send, 0);
    assert.equal(r.reports.length, 1);
    const url = new URL(r.reports[0]);
    assert.equal(url.origin, "https://github.com");
    assert.match(url.searchParams.get("body"), /example.com/);
    assert.doesNotMatch(url.searchParams.get("body"), /private/);
  });

  it("disables moved controls on pages that cannot be themed", () => {
    assert.deepEqual(r.restricted, { css: true, save: true, looks: true, report: true });
    assert.deepEqual(r.errors, []);
  });
});
