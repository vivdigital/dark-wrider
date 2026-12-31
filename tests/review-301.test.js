const { describe, it } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { spawnSync } = require("node:child_process");
const { loadShared, mockChrome } = require("./helpers");

const ROOT = path.join(__dirname, "..");
const read = rel => fs.readFileSync(path.join(ROOT, rel), "utf8");
const same = (a, b, msg) => assert.equal(JSON.stringify(a), JSON.stringify(b), msg);

const fixture = path.join(ROOT, "tools", "review_301_fixture.py");
function runFixture() {
  const res = spawnSync("python3", [fixture], { encoding: "utf8", timeout: 180000 });
  if (res.status === 3) {
    if (process.env.DW_REQUIRE_BROWSER === "1") throw new Error("browser fixture unavailable: " + (res.stderr || res.stdout));
    return null;
  }
  if (res.status !== 0) throw new Error("fixture failed: " + (res.stderr || res.stdout));
  return JSON.parse(res.stdout.trim().split("\n").pop());
}

describe("review fixes (browser)", () => {
  const r = runFixture();
  const skip = r === null;

  it("reads oklch, lab, lch, oklab and color() so headings and card text stay readable", { skip }, () => {
    for (const sel of ["#h1", "#cp", "#card", "#lab", "#lch", "#oklab", "#cs"]) {
      assert.ok(r.oklch[sel].contrast >= 4.5, sel + " contrast " + JSON.stringify(r.oklch[sel]));
    }
  });

  it("shows a tab that becomes selected once the pointer leaves it", { skip }, () => {
    same(r.tabsAfter.t2.bg.match(/\d+/g).slice(0, 3), ["30", "90", "220"], JSON.stringify(r.tabsAfter));
    assert.notEqual(JSON.stringify(r.tabsAfter.t1.bg.match(/\d+/g).slice(0, 3)), JSON.stringify(["30", "90", "220"]));
  });

  it("keeps a link's own text colour on its own bright background, in both engines", { skip }, () => {
    assert.equal(r.linksMarked_dynamic.cart, true);
    assert.equal(r.linksMarked_dynamic.plain, false);
    assert.ok(r.links_dynamic["#cart"].contrast >= 4.5, JSON.stringify(r.links_dynamic["#cart"]));
    assert.equal(r.links_dynamic["#plain"].color, "rgb(255, 255, 255)");
    assert.equal(r.links_dynamic["#inyellow"].color, "rgb(255, 255, 255)");
    assert.equal(r.linksMarked_filter.cart, true);
    assert.equal(r.linksMarked_filter.plain, false);
    assert.equal(r.linksOff_dynamic, 0);
    assert.equal(r.linksOff_filter, 0);
  });

  it("keeps theming new elements after many themed elements leave the page", { skip }, () => {
    assert.ok(r.budget.contrast >= 4.5, JSON.stringify(r.budget));
    assert.notEqual(r.budget.bg, "rgb(255, 255, 255)");
  });

  it("stores the flash flag only for themed sites and removes it when theming turns off", { skip }, () => {
    same(r.flashOff, []);
    same(r.flashOn, { "darkWrider:flash:flash-on.example": true });
    same(r.flashAfterOff, []);
  });
});

describe("per-site settings store only the user's changes", () => {
  it("drops fields that match what the site inherits", async () => {
    const env = mockChrome({
      "darkWrider:meta": { globalEnabled: true, filterDefault: true, defaults: { enabled: true, mode: "filter", brightness: 100, contrast: 100, sepia: 0, grayscale: 0, warmth: 0, saturation: 100, dim: 0, customCss: "" } }
    });
    const shared = loadShared(env.chrome);
    await shared.nrSaveSite("example.com", {
      enabled: false, mode: "filter", brightness: 100, contrast: 100, sepia: 0, grayscale: 0, warmth: 0, saturation: 100, dim: 0, customCss: ""
    });
    same(env.store["darkWrider:site:example.com"], { enabled: false });
    const state = await shared.nrLoad();
    assert.equal(shared.nrSettingsFor(state, "example.com").enabled, false);
    assert.equal(shared.nrSettingsFor(state, "example.com").mode, "filter");
  });

  it("keeps an explicit engine choice even when it matches the current default", async () => {
    const env = mockChrome({
      "darkWrider:meta": { globalEnabled: true, filterDefault: true, defaults: { enabled: true, mode: "filter", brightness: 100 } }
    });
    const shared = loadShared(env.chrome);
    await shared.nrSaveSite("example.com", { enabled: true, mode: "filter", engineChosen: true, brightness: 80 });
    same(env.store["darkWrider:site:example.com"], { mode: "filter", engineChosen: true, brightness: 80 });
  });

  it("migrates full copies without changing what the site currently shows", async () => {
    const env = mockChrome({
      "darkWrider:meta": { globalEnabled: true, defaults: { enabled: true, mode: "dynamic", brightness: 100, contrast: 100, sepia: 0, grayscale: 0, customCss: "" } },
      "darkWrider:site:example.com": { enabled: true, mode: "dynamic", brightness: 90, contrast: 100, sepia: 0, grayscale: 0, customCss: "" },
      "darkWrider:site:other.com": { enabled: false, mode: "filter", brightness: 100, contrast: 100, sepia: 0, grayscale: 0, customCss: "a{}" }
    });
    const shared = loadShared(env.chrome);
    const before = await shared.nrLoad();
    const beforeExample = shared.nrSettingsFor(before, "example.com");
    const beforeOther = shared.nrSettingsFor(before, "other.com");
    await shared.nrMigrateSiteOverrides(before);
    const after = await shared.nrLoad();
    same(shared.nrSettingsFor(after, "example.com"), beforeExample);
    same(shared.nrSettingsFor(after, "other.com"), beforeOther);
    assert.equal(env.store["darkWrider:site:example.com"].brightness, 90);
    assert.equal("mode" in env.store["darkWrider:site:example.com"], false);
    assert.equal(env.store["darkWrider:site:other.com"].enabled, false);
    assert.equal(env.store["darkWrider:site:other.com"].mode, "filter");
    assert.equal(env.store["darkWrider:site:other.com"].customCss, "a{}");
  });

  it("lets a later default change reach a migrated site that never changed that field", async () => {
    const env = mockChrome({
      "darkWrider:meta": { globalEnabled: true, defaults: { enabled: true, mode: "dynamic", brightness: 100, contrast: 100, sepia: 0, grayscale: 0, customCss: "" } },
      "darkWrider:site:example.com": { enabled: false, mode: "dynamic", brightness: 100, contrast: 100, sepia: 0, grayscale: 0, customCss: "" }
    });
    const shared = loadShared(env.chrome);
    const state = await shared.nrLoad();
    await shared.nrMigrateSiteOverrides(state);
    await shared.nrPatchMeta({ defaults: { brightness: 80 } });
    const next = await shared.nrLoad();
    assert.equal(shared.nrSettingsFor(next, "example.com").brightness, 80);
    assert.equal(shared.nrSettingsFor(next, "example.com").enabled, false);
  });
});

describe("popup slider fill", () => {
  it("does not repaint sliders on a timer", () => {
    const popup = read("popup.js");
    assert.equal(/setInterval\s*\(\s*paintAll/.test(popup), false);
    assert.match(popup, /HTMLInputElement\.prototype, 'value'/);
  });
});
