const { describe, it } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { loadShared, mockChrome } = require("./helpers");

const ROOT = path.join(__dirname, "..");
const read = rel => fs.readFileSync(path.join(ROOT, rel), "utf8");
const S = loadShared();

describe("warmth / saturation / dim sliders", () => {
  it("defaults are neutral and emit no filter", () => {
    assert.equal(S.nrSlidersNeutral({}), true);
    assert.equal(S.nrSliderFilterValue({ warmth: 0, saturation: 100, dim: 0 }), "");
  });
  it("warmth adds sepia + amber hue shift", () => {
    const v = S.nrSliderFilterValue({ warmth: 50 });
    assert.match(v, /sepia\(0\.3\)/);
    assert.match(v, /hue-rotate\(-6\.0deg\)/);
  });
  it("saturation maps to saturate()", () => {
    assert.match(S.nrSliderFilterValue({ saturation: 150 }), /saturate\(1\.5\)/);
    assert.match(S.nrSliderFilterValue({ saturation: 0 }), /saturate\(0\)/);
  });
  it("dim scales brightness down, 100 = half", () => {
    assert.match(S.nrSliderFilterValue({ dim: 100 }), /brightness\(0\.5\)/);
    assert.match(S.nrSliderFilterValue({ brightness: 120, dim: 50 }), /brightness\(0\.9\)/);
  });
  it("import clamps the new sliders", () => {
    const res = S.nrNormalizeImported({
      sites: { "a.com": { warmth: 999, saturation: -5, dim: 250 } }
    });
    assert.equal(res.error, null);
    assert.equal(res.state.sites["a.com"].warmth, 100);
    assert.equal(res.state.sites["a.com"].saturation, 0);
    assert.equal(res.state.sites["a.com"].dim, 100);
  });
  it("popup exposes the three sliders", () => {
    const html = read("popup.html");
    for (const id of ["warmth", "saturation", "dim"]) assert.ok(html.includes(`id="${id}"`), id);
    assert.ok(read("popup.js").includes('"warmth", "saturation", "dim"'));
  });
});

describe("subdomain preferences", () => {
  const state = S.nrAssemble({}, {
    "example.com": { enabled: true, mode: "filter", brightness: 80 },
    "mail.example.com": { brightness: 90 }
  });
  it("host chain is most-specific first, no bare TLD", () => {
    assert.equal(S.nrHostChain("a.b.example.com").join(","), "a.b.example.com,b.example.com,example.com");
  });
  it("subdomain inherits parent settings, exact host overrides per field", () => {
    const s = S.nrSettingsFor(state, "mail.example.com");
    assert.equal(s.brightness, 90);
    assert.equal(s.mode, "filter");
    const deep = S.nrSettingsFor(state, "x.mail.example.com");
    assert.equal(deep.brightness, 90);
    assert.equal(deep.mode, "filter");
  });
  it("nrLoadForHost fetches parent-domain site items", async () => {
    const env = mockChrome({
      "darkWrider:site:example.com": { enabled: false, mode: "dynamic", brightness: 70 }
    });
    const shared = loadShared(env.chrome);
    const loaded = await shared.nrLoadForHost("mail.example.com");
    assert.equal(shared.nrSettingsFor(loaded, "mail.example.com").brightness, 70);
    assert.equal(shared.nrSettingsFor(loaded, "mail.example.com").enabled, false);
  });
});

describe("allow / disallow lists", () => {
  it("normalizes entries and drops junk", () => {
    assert.equal(
      S.nrNormalizeHostList("*.Example.com\nhttps://a.com/path, not a host, b.co.uk").join(","),
      "example.com,a.com,b.co.uk");
    assert.equal(S.nrNormalizeHostList(null).length, 0);
  });
  it("domain entry covers subdomains; most specific wins; disallow wins ties", () => {
    const state = S.nrAssemble({ allowList: ["example.com"], disallowList: ["mail.example.com"] }, {});
    assert.equal(S.nrListDecision(state, "www.example.com"), "allow");
    assert.equal(S.nrListDecision(state, "mail.example.com"), "disallow");
    assert.equal(S.nrListDecision(state, "other.com"), null);
    const tie = S.nrAssemble({ allowList: ["a.com"], disallowList: ["a.com"] }, {});
    assert.equal(S.nrListDecision(tie, "a.com"), "disallow");
  });
  it("lists decide enabled over per-site settings", () => {
    const state = S.nrAssemble({ disallowList: ["example.com"] },
      { "example.com": { enabled: true } });
    assert.equal(S.nrSettingsFor(state, "example.com").enabled, false);
    assert.equal(S.nrPopupStatus(state, "example.com").label, "Off (disallow list)");
    const allowed = S.nrAssemble({ allowList: ["youtube.com"] }, {});
    assert.equal(S.nrSettingsFor(allowed, "youtube.com").enabled, true);
  });
  it("explicit toggle counters a parent list entry with an exact entry", () => {
    const state = S.nrAssemble({ disallowList: ["example.com"] }, {});
    const lists = S.nrListsAfterToggle(state, "mail.example.com", true);
    assert.equal(lists.allowList.join(","), "mail.example.com");
    assert.equal(lists.disallowList.join(","), "example.com");
    assert.equal(S.nrListDecision({ ...state, ...lists }, "mail.example.com"), "allow");
    assert.equal(S.nrListDecision({ ...state, ...lists }, "www.example.com"), "disallow");
  });
  it("lists round-trip through meta and import", async () => {
    const env = mockChrome({});
    const shared = loadShared(env.chrome);
    await shared.nrPatchMeta({ allowList: ["a.com"], disallowList: ["b.com"] });
    const loaded = await shared.nrLoad();
    assert.equal(loaded.allowList.join(","), "a.com");
    assert.equal(loaded.disallowList.join(","), "b.com");
    const res = S.nrNormalizeImported({ sites: {}, allowList: ["*.c.com", "junk"] });
    assert.equal(res.state.allowList.join(","), "c.com");
  });
});

describe("follow system color scheme", () => {
  it("gate only applies when enabled", () => {
    assert.equal(S.nrSystemAllows({ followSystem: false }, false), true);
    assert.equal(S.nrSystemAllows({ followSystem: true }, true), true);
    assert.equal(S.nrSystemAllows({ followSystem: true }, false), false);
    assert.equal(S.nrSystemAllows({ followSystem: true }, undefined), true);
  });
  it("status label reflects light system", () => {
    const state = S.nrAssemble({ followSystem: true }, {});
    assert.equal(S.nrPopupStatus(state, "example.com", { systemDark: false }).label, "Off (system is light)");
    assert.equal(S.nrPopupStatus(state, "example.com", { systemDark: true }).label, "Dark mode is on");
  });
  it("content script listens for scheme changes", () => {
    const content = read("content.js");
    assert.ok(content.includes('matchMedia("(prefers-color-scheme: dark)")'));
    assert.ok(content.includes("nrSystemAllows(state, systemDark())"));
  });
});

describe("PDF dark mode", () => {
  it("detects PDF URLs", () => {
    assert.equal(S.nrIsPdfUrl("https://a.com/doc.pdf"), true);
    assert.equal(S.nrIsPdfUrl("https://a.com/doc.pdf?dl=1"), true);
    assert.equal(S.nrIsPdfUrl("https://a.com/pdf"), false);
    assert.equal(S.nrIsPdfUrl(""), false);
  });
  it("pdfDark defaults on and round-trips", async () => {
    assert.equal(S.nrAssemble({}, {}).pdfDark, true);
    const env = mockChrome({});
    const shared = loadShared(env.chrome);
    await shared.nrPatchMeta({ pdfDark: false });
    assert.equal((await shared.nrLoad()).pdfDark, false);
  });
  it("content script themes embedded PDFs and pdf.js canvases in Dynamic mode", () => {
    const content = read("content.js");
    assert.ok(content.includes('embed[type="application/pdf"]'));
    assert.ok(content.includes("#viewerContainer .page canvas"));
    assert.ok(content.includes('state.pdfDark !== false && s.mode === "dynamic"'));
  });
});

describe("report a site", () => {
  const base = {
    hostname: "news.example.com",
    url: "https://news.example.com/story/secret?token=abc",
    category: "broken-layout",
    note: "menu overlaps",
    settings: { mode: "dynamic", brightness: 90 },
    version: "2.5.0",
    browser: "Chrome 140.0"
  };
  it("domain only by default — no path or query leaks", () => {
    const r = S.nrBuildReport(base);
    assert.ok(r.body.includes("Site: news.example.com"));
    assert.ok(!r.body.includes("secret"));
    assert.ok(!r.body.includes("token"));
    assert.ok(!decodeURIComponent(r.url).includes("secret"));
  });
  it("full URL only on explicit opt-in", () => {
    const r = S.nrBuildReport({ ...base, includeFullUrl: true });
    assert.ok(r.body.includes("https://news.example.com/story/secret?token=abc"));
  });
  it("payload carries category, note, engine, sliders, versions", () => {
    const r = S.nrBuildReport(base);
    for (const part of ["broken-layout", "menu overlaps", "Engine: dynamic",
      "brightness 90", "warmth 0", "Dark Wrider 2.5.0", "Chrome 140.0"]) {
      assert.ok(r.body.includes(part), part);
    }
    assert.ok(r.url.startsWith("https://github.com/vivdigital/dark-wrider/issues/new?title="));
  });
  it("unknown category falls back, note is capped", () => {
    const r = S.nrBuildReport({ ...base, category: "nope", note: "x".repeat(5000) });
    assert.ok(r.body.includes("Problem: other"));
    assert.ok(r.body.length < 2000);
  });
  it("popup only opens the issue from the Send handler", () => {
    const popup = read("popup.js");
    assert.ok(popup.includes('$("report-send").onclick'));
    assert.ok(popup.includes("captureVisibleTab"));
    const html = read("popup.html");
    for (const id of ["report-category", "report-note", "report-full-url", "report-screenshot", "report-send"]) {
      assert.ok(html.includes(`id="${id}"`), id);
    }
  });
});

describe("localization", () => {
  const locales = ["en", "es", "pt_BR", "de", "fr", "ja"];
  const load = loc => JSON.parse(read(`_locales/${loc}/messages.json`));
  it("all six locales share the English key set", () => {
    const enKeys = Object.keys(load("en")).sort();
    assert.ok(enKeys.length >= 50);
    for (const loc of locales) assert.deepEqual(Object.keys(load(loc)).sort(), enKeys, loc);
  });
  it("every message is non-empty and store description fits 132 chars", () => {
    for (const loc of locales) {
      const msgs = load(loc);
      for (const [k, v] of Object.entries(msgs)) assert.ok(v.message && v.message.trim(), `${loc}:${k}`);
      assert.ok(msgs.appDesc.message.length <= 132, loc);
    }
  });
  it("manifest uses default_locale and message placeholders", () => {
    const m = JSON.parse(read("manifest.json"));
    assert.equal(m.version, "2.5.0");
    assert.equal(m.default_locale, "en");
    assert.equal(m.name, "__MSG_appName__");
    assert.equal(m.description, "__MSG_appDesc__");
  });
  it("every data-i18n key in popup.html exists in en", () => {
    const html = read("popup.html");
    const en = load("en");
    const keys = [...html.matchAll(/data-i18n(?:-placeholder)?="([^"]+)"/g)].map(m => m[1]);
    assert.ok(keys.length >= 40);
    for (const k of keys) assert.ok(en[k], k);
  });
  it("pack list includes all locale files", () => {
    const pack = read("tools/pack.py");
    for (const loc of locales) assert.ok(pack.includes(`_locales/${loc}/messages.json`), loc);
  });
});
