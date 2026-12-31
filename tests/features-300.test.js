const { describe, it } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { spawnSync } = require("node:child_process");
const { loadShared } = require("./helpers");

const ROOT = path.join(__dirname, "..");
const read = rel => fs.readFileSync(path.join(ROOT, rel), "utf8");
const S = loadShared();

describe("3.0.0 shared rules", () => {
  it("keeps single-label hosts and IP addresses in the host chain", () => {
    assert.equal(Array.from(S.nrHostChain("localhost")).join(","), ["localhost"].join(","));
    assert.equal(Array.from(S.nrHostChain("127.0.0.1")).join(","), ["127.0.0.1"].join(","));
    assert.equal(Array.from(S.nrHostChain("")).join(","), [""].join(","));
    assert.equal(Array.from(S.nrHostChain("a.b.example.com")).join(","), ["a.b.example.com", "b.example.com", "example.com"].join(","));
  });
  it("reads per-site settings saved for localhost", async () => {
    const { mockChrome } = require("./helpers");
    const env = mockChrome({ "darkWrider:site:localhost": { enabled: true, mode: "filter" } });
    const shared = loadShared(env.chrome);
    const loaded = await shared.nrLoadForHost("localhost");
    assert.equal(shared.nrSettingsFor(loaded, "localhost").mode, "filter");
  });
  it("OLED defaults off and round-trips", async () => {
    assert.equal(S.nrAssemble({}, {}).oled, false);
    const { mockChrome } = require("./helpers");
    const env = mockChrome({});
    const shared = loadShared(env.chrome);
    await shared.nrPatchMeta({ oled: true });
    assert.equal((await shared.nrLoad()).oled, true);
    const imported = S.nrNormalizeImported({ sites: {}, oled: true });
    assert.equal(imported.state.oled, true);
  });
  it("curated native-dark registry lists always-dark sites and their subdomains", () => {
    assert.equal(S.nrCuratedNativeDark("www.netflix.com"), true);
    assert.equal(S.nrCuratedNativeDark("spotify.com"), true);
    assert.equal(S.nrCuratedNativeDark("example.com"), false);
    assert.equal(S.nrCuratedNativeDark("mail.google.com"), false);
  });
  it("site shortcut respects allow/never-theme lists like the popup toggle", () => {
    const bg = read("background.js");
    assert.match(bg, /nrListsAfterToggle\(state, found\.hostname, on\)/);
    const manifest = JSON.parse(read("manifest.json"));
    assert.equal(manifest.commands["toggle-site"].suggested_key.default, "Alt+Shift+D");
    assert.deepEqual(manifest.permissions, ["storage"]);
  });
  it("popup groups the new sliders and offers OLED and follow-system", () => {
    const html = read("popup.html");
    const more = html.slice(html.indexOf('id="fine-tune"'), html.indexOf("</details>", html.indexOf('id="fine-tune"')));
    for (const id of ["warmth", "saturation", "dim"]) assert.ok(more.includes('id="' + id + '"'), id);
    assert.ok(html.includes('id="oled"'));
    assert.ok(html.includes("Auto: follow system"));
  });
  it("version is 3.0.0", () => {
    assert.equal(JSON.parse(read("manifest.json")).version, "3.0.1");
    assert.equal(JSON.parse(read("package.json")).version, "3.0.1");
  });
});

const fixture = path.join(ROOT, "tools", "features_fixture.py");
const res = spawnSync("python3", [fixture], { encoding: "utf8", timeout: 180000 });
if (res.status !== 0 && !(res.status === 3 && process.env.DW_REQUIRE_BROWSER !== "1")) {
  throw new Error("features fixture failed: " + (res.stderr || res.stdout || res.error));
}
const r = res.status === 0 ? JSON.parse(res.stdout.trim().split("\n").pop()) : null;
const skip = r === null;
const styles = x => x.styles;

describe("3.0.0 features (browser)", { skip }, () => {
  it("follow system leaves a light system alone and themes a dark system", () => {
    assert.equal(r.follow_light.state.active, false);
    assert.deepEqual(styles(r.follow_light), []);
    assert.equal(r.follow_light.bodyBg, "rgb(255, 255, 255)");
    assert.equal(r.follow_dark.state.active, true);
    assert.equal(r.nofollow_light.state.active, true);
  });
  it("follow system switches live in both directions and restores the page", () => {
    assert.equal(r.follow_light_to_dark.state.active, true);
    assert.equal(r.follow_light_to_dark.bodyBg, "rgb(18, 18, 18)");
    assert.equal(r.follow_dark_to_light.state.active, false);
    assert.deepEqual(styles(r.follow_dark_to_light), []);
    assert.equal(r.follow_dark_to_light.bodyBg, "rgb(255, 255, 255)");
    assert.equal(r.follow_dark_to_light.cardBg, "rgb(243, 243, 243)");
  });
  it("per-site off, global off and schedule win over a dark system", () => {
    for (const k of ["follow_global_off", "follow_site_off", "follow_outside_schedule"]) {
      assert.equal(r[k].state.active, false, k);
      assert.deepEqual(styles(r[k]), [], k);
    }
  });
  it("warmth, saturation and dim are neutral by default and apply when changed", () => {
    assert.equal(r.slider_neutral.htmlFilter, "none");
    assert.match(r.slider_adjusted.htmlFilter, /saturate\(0\.5\)/);
    assert.match(r.slider_adjusted.htmlFilter, /hue-rotate\(-7\.2deg\)/);
    assert.match(r.slider_adjusted.htmlFilter, /brightness\(0\.8\)/);
  });
  it("OLED true black uses a pure black base and reverts when turned off", () => {
    assert.equal(r.oled_dynamic.bodyBg, "rgb(0, 0, 0)");
    assert.equal(r.oled_off_dynamic.bodyBg, "rgb(18, 18, 18)");
    assert.equal(r.plain_dynamic.bodyBg, "rgb(18, 18, 18)");
  });
  it("per-site true black overrides the global OLED option and switches live", () => {
    assert.equal(r.site_oled_dynamic.bodyBg, "rgb(0, 0, 0)");
    assert.equal(r.site_oled_off_dynamic.bodyBg, "rgb(18, 18, 18)");
    for (const key of ["site_oled_dynamic", "site_oled_filter", "site_oled_off_dynamic", "site_oled_off_filter"]) {
      assert.deepEqual(r[key].errors, []);
      assert.equal(r[key].state.active, true);
    }
    // Filter mode uses the same rendering for global and per-site OLED.
    assert.equal(r.site_oled_filter.sheet, r.oled_filter.sheet);
    assert.equal(r.site_oled_off_filter.sheet, r.plain_filter.sheet);
    assert.equal(r.site_oled_off_filter.bodyBg, r.plain_filter.bodyBg);
    assert.equal(r.site_oled_off_filter.htmlFilter, r.plain_filter.htmlFilter);
    assert.equal(r.site_oled_off_filter.scrollbar, r.plain_filter.scrollbar);
  });
  it("darkens scrollbars only on darkened pages", () => {
    assert.equal(r.plain_dynamic.scrollbar, "rgb(62, 62, 64) rgb(24, 24, 25)");
    assert.notEqual(r.plain_filter.scrollbar, "auto");
    assert.equal(r.scrollbar_disabled.scrollbar, "auto");
    assert.equal(r.follow_light.scrollbar, "auto");
    assert.equal(r.registry_netflix.scrollbar, "auto");
  });
  it("registry marks always-dark sites as already dark before the sampler, unless explicitly on", () => {
    assert.equal(r.registry_netflix.state.active, false);
    assert.equal(r.registry_netflix.state.skippedDark, true);
    assert.deepEqual(styles(r.registry_netflix), []);
    assert.equal(r.registry_netflix_explicit.state.active, true);
  });
  it("subdomains inherit parent settings, and their own settings or lists win", () => {
    assert.equal(r.subdomain_inherit_off.state.active, false);
    assert.deepEqual(styles(r.subdomain_inherit_off), []);
    assert.equal(r.subdomain_override_on.state.active, true);
    assert.equal(r.subdomain_disallow.state.active, false);
  });
  it("applies per-site settings on localhost", () => {
    assert.match(r.localhost_filter.htmlFilter, /invert\(1\)/);
  });
  it("darkens embedded PDFs only on pages that contain one, and removes it when off", () => {
    assert.ok(styles(r.pdf_page).includes("dark-wrider-pdf"));
    assert.match(r.pdf_page.pdfFilter, /invert\(0\.9\)/);
    assert.deepEqual(styles(r.pdf_page_off), []);
    assert.equal(r.pdf_page_off.pdfFilter, "none");
    assert.ok(!styles(r.no_pdf_page).includes("dark-wrider-pdf"));
    assert.deepEqual(styles(r.pdf_disabled), []);
    assert.equal(r.pdf_disabled.pdfFilter, "none");
  });
});
