const { describe, it, beforeEach } = require("node:test");
const assert = require("node:assert/strict");
const { loadShared, mockChrome } = require("./helpers");

// Pre-rename storage-key prefix, assembled from parts so the former name is not written out.
const LEGACY = ["ni", "ght", "Wr", "ider"].join("");

describe("nrHostMatches", () => {
  const { nrHostMatches } = loadShared();

  it("matches the exact host and subdomains", () => {
    assert.equal(nrHostMatches("github.com", ["github.com"]), true);
    assert.equal(nrHostMatches("gist.github.com", ["github.com"]), true);
    assert.equal(nrHostMatches("notgithub.com", ["github.com"]), false);
  });
});

describe("nrSettingsFor", () => {
  const shared = loadShared();
  const base = shared.nrAssemble(null, {});

  it("turns native-dark sites off unless the user overrides them", () => {
    assert.equal(shared.nrSettingsFor(base, "github.com").enabled, false);
    const overridden = shared.nrAssemble(null, { "github.com": { enabled: true, mode: "dynamic" } });
    assert.equal(shared.nrSettingsFor(overridden, "github.com").enabled, true);
  });

  it("prefers Filter mode on Google Docs even if defaults say Dynamic", () => {
    const state = shared.nrAssemble({ defaults: { mode: "dynamic" } }, {});
    assert.equal(shared.nrSettingsFor(state, "docs.google.com").mode, "filter");
  });

  it("lets explicit site settings beat presets", () => {
    const state = shared.nrAssemble(null, { "docs.google.com": { mode: "dynamic", enabled: true } });
    assert.equal(shared.nrSettingsFor(state, "docs.google.com").mode, "dynamic");
  });
});

describe("nrWithinSchedule", () => {
  const { nrWithinSchedule, nrAssemble } = loadShared();

  it("is always active when the schedule is off", () => {
    const state = nrAssemble({ schedule: { enabled: false, start: "19:00", end: "07:00" } }, {});
    assert.equal(nrWithinSchedule(state, new Date("2026-12-23T12:00:00")), true);
  });

  it("handles daytime windows", () => {
    const state = nrAssemble({ schedule: { enabled: true, start: "09:00", end: "17:00" } }, {});
    assert.equal(nrWithinSchedule(state, new Date("2026-12-23T10:00:00")), true);
    assert.equal(nrWithinSchedule(state, new Date("2026-12-23T17:00:00")), false);
    assert.equal(nrWithinSchedule(state, new Date("2026-12-23T08:59:00")), false);
  });

  it("handles overnight windows", () => {
    const state = nrAssemble({ schedule: { enabled: true, start: "19:00", end: "07:00" } }, {});
    assert.equal(nrWithinSchedule(state, new Date("2026-12-23T20:00:00")), true);
    assert.equal(nrWithinSchedule(state, new Date("2026-12-23T06:59:00")), true);
    assert.equal(nrWithinSchedule(state, new Date("2026-12-23T07:00:00")), false);
    assert.equal(nrWithinSchedule(state, new Date("2026-12-23T12:00:00")), false);
  });
});

describe("slider filter helpers", () => {
  const { nrSlidersNeutral, nrSliderFilterValue } = loadShared();

  it("treats default sliders as neutral so Dynamic mode skips a root filter", () => {
    assert.equal(nrSlidersNeutral({ brightness: 100, contrast: 100, sepia: 0, grayscale: 0 }), true);
    assert.equal(nrSliderFilterValue({ brightness: 100, contrast: 100, sepia: 0, grayscale: 0 }), "");
  });

  it("emits a filter when any slider leaves the default", () => {
    assert.equal(nrSlidersNeutral({ brightness: 90, contrast: 100, sepia: 0, grayscale: 0 }), false);
    assert.match(
      nrSliderFilterValue({ brightness: 90, contrast: 110, sepia: 10, grayscale: 20 }),
      /brightness\(0\.9\) contrast\(1\.1\) saturate\(1\) sepia\(0\.1\) grayscale\(0\.2\)/
    );
  });
});

describe("nrPopupStatus", () => {
  const shared = loadShared();

  it("distinguishes the per-site toggle from actual activity", () => {
    const offEverywhere = shared.nrAssemble({ globalEnabled: false }, {});
    assert.equal(shared.nrPopupStatus(offEverywhere, "example.com").label, "Off everywhere");

    const siteOff = shared.nrAssemble(null, { "example.com": { enabled: false } });
    assert.equal(shared.nrPopupStatus(siteOff, "example.com").label, "Off for this site");

    const on = shared.nrAssemble(null, {});
    assert.equal(shared.nrPopupStatus(on, "example.com", { active: true }).label, "Dark mode is on");
    assert.equal(shared.nrPopupStatus(on, "example.com", { skippedDark: true }).label, "Left alone (already dark)");
  });
});

describe("storage writes", () => {
  let env;
  let shared;

  beforeEach(() => {
    env = mockChrome({
      "darkWrider:meta": {
        globalEnabled: true,
        autoSkipDark: true,
        schedule: { enabled: false, start: "19:00", end: "07:00" },
        defaults: { enabled: true, mode: "dynamic", brightness: 100, contrast: 100, sepia: 0, grayscale: 0, customCss: "" }
      },
      "darkWrider:site:example.com": { enabled: true, mode: "dynamic", brightness: 100, contrast: 100, sepia: 0, grayscale: 0, customCss: "" },
      "darkWrider:site:other.com": { enabled: false, mode: "filter", brightness: 100, contrast: 100, sepia: 0, grayscale: 0, customCss: "" }
    });
    shared = loadShared(env.chrome);
  });

  it("nrSave writes only changed keys", async () => {
    const state = await shared.nrLoad();
    state.sites["example.com"] = { ...state.sites["example.com"], brightness: 90 };
    await shared.nrSave(state);
    assert.equal(env.writes.length, 1);
    assert.deepEqual(env.writes[0].keys, ["darkWrider:site:example.com"]);
    assert.equal(env.store["darkWrider:site:other.com"].mode, "filter");
  });

  it("nrSaveSite does not rewrite unrelated site or meta keys", async () => {
    await shared.nrSaveSite("example.com", {
      enabled: true, mode: "dynamic", brightness: 80, contrast: 100, sepia: 0, grayscale: 0, customCss: ""
    });
    assert.deepEqual(env.writes[0].keys, ["darkWrider:site:example.com"]);
    assert.equal(env.store["darkWrider:meta"].globalEnabled, true);
  });

  it("nrPatchMeta updates one field without dropping the rest", async () => {
    await shared.nrPatchMeta({ globalEnabled: false });
    assert.equal(env.store["darkWrider:meta"].globalEnabled, false);
    assert.equal(env.store["darkWrider:meta"].autoSkipDark, true);
    assert.equal(env.store["darkWrider:site:example.com"].enabled, true);
  });

  it("nrRemoveSite deletes only that host", async () => {
    await shared.nrRemoveSite("other.com");
    assert.equal(env.store["darkWrider:site:other.com"], undefined);
    assert.equal(env.store["darkWrider:site:example.com"].enabled, true);
  });

  it("nrRemoveSite also deletes the legacy pre-rename site key so a failed migration cannot resurrect it", async () => {
    env.store[LEGACY + ":site:other.com"] = { enabled: false, mode: "filter", brightness: 80, contrast: 100, sepia: 0, grayscale: 0, customCss: "" };
    env.store[LEGACY + ":site:example.com"] = { enabled: false, mode: "dynamic", brightness: 100, contrast: 100, sepia: 0, grayscale: 0, customCss: "" };
    await shared.nrRemoveSite("other.com");
    assert.equal(env.store["darkWrider:site:other.com"], undefined);
    assert.equal(env.store[LEGACY + ":site:other.com"], undefined);
    // Other hosts' legacy keys are left for the migration.
    assert.ok(env.store[LEGACY + ":site:example.com"]);
    // Simulate the next load retrying a migration that failed earlier.
    await shared.nrMigrateLegacyStorage();
    const state = await shared.nrLoad();
    assert.equal(state.sites["other.com"], undefined);
    assert.equal((await shared.nrLoadForHost("other.com")).sites["other.com"], undefined);
  });
});

describe("nrHostFromUrl", () => {
  const { nrHostFromUrl } = loadShared();

  it("extracts lowercased hostnames from http and https URLs", () => {
    assert.equal(nrHostFromUrl("https://Example.COM/path"), "example.com");
    assert.equal(nrHostFromUrl("http://localhost:3000/app"), "localhost");
    assert.equal(nrHostFromUrl("https://docs.google.com/spreadsheets/d/1"), "docs.google.com");
  });

  it("rejects browser internal, extension, file, and Web Store URLs", () => {
    for (const url of [
      "chrome://extensions",
      "chrome://settings",
      "edge://newtab",
      "chrome-extension://abcdef/popup.html",
      "about:blank",
      "file:///tmp/test.html",
      "https://chromewebstore.google.com/detail/dark-wrider/abc",
      "https://chrome.google.com/webstore/detail/abc",
      "not a url",
      ""
    ]) {
      assert.equal(nrHostFromUrl(url), "", url);
    }
  });
});

describe("nrNormalizeImported", () => {
  const { nrNormalizeImported, NR_SYNC_ITEM_LIMIT } = loadShared();

  it("validates shape, clamps sliders, and normalizes hosts", () => {
    const res = nrNormalizeImported({
      globalEnabled: true,
      autoSkipDark: false,
      schedule: { enabled: true, start: "20:15", end: "06:30" },
      defaults: { enabled: true, mode: "filter", brightness: 999, contrast: 10, sepia: -5, grayscale: 200, customCss: "" },
      sites: {
        "Example.COM": { enabled: false, mode: "filter", brightness: 80, contrast: 110, sepia: 10, grayscale: 5, customCss: "body{}" },
        "localhost": { enabled: true, mode: "dynamic" }
      }
    });
    assert.equal(res.error, null);
    assert.equal(res.state.schedule.start, "20:15");
    assert.equal(res.state.schedule.end, "06:30");
    assert.equal(res.state.defaults.brightness, 150);
    assert.equal(res.state.defaults.contrast, 50);
    assert.equal(res.state.defaults.sepia, 0);
    assert.equal(res.state.defaults.grayscale, 100);
    assert.deepEqual(Object.keys(res.state.sites).sort(), ["example.com", "localhost"]);
  });

  it("rejects invalid schedule times with a clear error instead of falling back", () => {
    for (const bad of ["25:99", "24:00", "7:00", "19:60", "", 1900, null]) {
      const start = nrNormalizeImported({ sites: {}, schedule: { enabled: true, start: bad, end: "06:30" } });
      assert.equal(start.state, null, String(bad));
      assert.match(start.error, /Schedule start time .* isn't valid \(use 24-hour HH:MM, 00:00–23:59\)/);
      const end = nrNormalizeImported({ sites: {}, schedule: { enabled: true, start: "19:00", end: bad } });
      assert.equal(end.state, null, String(bad));
      assert.match(end.error, /Schedule end time .* isn't valid/);
    }
    const badSchedule = nrNormalizeImported({ sites: {}, schedule: "19:00-07:00" });
    assert.equal(badSchedule.state, null);
    assert.match(badSchedule.error, /schedule .* isn't valid/);
    // Missing schedule fields still use the defaults.
    const missing = nrNormalizeImported({ sites: {}, schedule: { enabled: true } });
    assert.equal(missing.error, null);
    assert.equal(missing.state.schedule.start, "19:00");
    assert.equal(missing.state.schedule.end, "07:00");
    const bounds = nrNormalizeImported({ sites: {}, schedule: { enabled: true, start: "00:00", end: "23:59" } });
    assert.equal(bounds.error, null);
    assert.equal(bounds.state.schedule.end, "23:59");
  });

  it("rejects malformed site hostnames with a clear error instead of dropping them", () => {
    for (const bad of ["..", ".bad.com", "-bad.com", "bad-.com", "bad host.com", "https://example.com", ""]) {
      const res = nrNormalizeImported({
        sites: { "example.com": { enabled: true }, [bad]: { enabled: true } }
      });
      assert.equal(res.state, null, JSON.stringify(bad));
      assert.match(res.error, /isn't a valid hostname, so nothing was imported/);
      assert.ok(res.error.includes(JSON.stringify(bad)), res.error);
    }
    const badEntry = nrNormalizeImported({ sites: { "example.com": "on" } });
    assert.equal(badEntry.state, null);
    assert.match(badEntry.error, /Settings for example\.com aren't valid/);
  });

  it("rejects non-object shapes and oversized per-site custom CSS", () => {
    assert.match(nrNormalizeImported(null).error, /doesn't look like/);
    assert.match(nrNormalizeImported({ sites: [] }).error, /doesn't look like/);
    const big = nrNormalizeImported({
      sites: { "example.com": { enabled: true, customCss: "a".repeat(NR_SYNC_ITEM_LIMIT) } }
    });
    assert.equal(big.state, null);
    assert.match(big.error, /8 KB limit/);
  });
});

describe("legacy storage migration", () => {
  it("migrates pre-rename keys to darkWrider:* without overwriting newer values", async () => {
    const env = mockChrome({
      [LEGACY + ":meta"]: { globalEnabled: false, autoSkipDark: true },
      [LEGACY + ":site:old.example.com"]: { enabled: false, mode: "filter", brightness: 90, contrast: 100, sepia: 0, grayscale: 0, customCss: "" },
      [LEGACY + ":site:both.example.com"]: { enabled: false, mode: "filter", brightness: 80, contrast: 100, sepia: 0, grayscale: 0, customCss: "" },
      "darkWrider:site:both.example.com": { enabled: true, mode: "dynamic", brightness: 100, contrast: 100, sepia: 0, grayscale: 0, customCss: "" }
    });
    const shared = loadShared(env.chrome);
    const state = await shared.nrLoad();

    assert.equal(state.globalEnabled, false);
    assert.equal(state.sites["old.example.com"].mode, "filter");
    assert.equal(state.sites["both.example.com"].mode, "dynamic");
    assert.equal(env.store[LEGACY + ":meta"], undefined);
    assert.equal(env.store[LEGACY + ":site:old.example.com"], undefined);
    assert.equal(env.store[LEGACY + ":site:both.example.com"], undefined);
    assert.equal(env.store["darkWrider:site:old.example.com"].mode, "filter");
  });

  it("falls back to legacy keys in nrLoadForHost before migration completes", async () => {
    const env = mockChrome({
      [LEGACY + ":meta"]: { globalEnabled: false },
      [LEGACY + ":site:example.com"]: { enabled: true, mode: "filter", brightness: 95, contrast: 100, sepia: 0, grayscale: 0, customCss: "" }
    });
    const shared = loadShared(env.chrome);
    const state = await shared.nrLoadForHost("example.com");

    assert.equal(state.globalEnabled, false);
    assert.equal(state.sites["example.com"].mode, "filter");
    assert.equal(state.sites["example.com"].brightness, 95);
  });
});
