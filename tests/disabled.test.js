const { describe, it } = require("node:test");
const assert = require("node:assert/strict");
const path = require("node:path");
const { spawnSync } = require("node:child_process");

const fixture = path.join(__dirname, "..", "tools", "disabled_fixture.py");
const res = spawnSync("python3", [fixture], { encoding: "utf8", timeout: 180000 });
if (res.status !== 0 && !(res.status === 3 && process.env.DW_REQUIRE_BROWSER !== "1")) {
  throw new Error("disabled fixture failed: " + (res.stderr || res.stdout || res.error));
}
const r = res.status === 0 ? JSON.parse(res.stdout.trim().split(String.fromCharCode(10)).pop()) : null;
const skip = r === null;

function assertInactive(state) {
  assert.equal(state.active, false);
  assert.equal(state.observers, 0);
  assert.equal(state.hoverListeners, 0);
}

describe("disabled and already-dark pages", { skip }, () => {
  const cases = {
    disabled: "site disabled in Dynamic mode",
    disabled_filter: "site disabled in Filter mode",
    disabled_no_skip: "site disabled with automatic skipping off",
    global_off: "extension disabled globally",
    defaults_off: "extension disabled by default",
    outside_schedule: "outside scheduled hours",
    skip_dark: "native dark page skipped in Dynamic mode",
    skip_dark_filter: "native dark page skipped in Filter mode"
  };

  for (const [name, label] of Object.entries(cases)) {
    for (const early of [false, true]) {
      it(label + (early ? " from document start" : " after page load") + " leaves the page untouched", () => {
        const c = r[name + (early ? "_early" : "")];
        assert.deepEqual(c.errors, []);
        assert.deepEqual(c.initialRecords, []);
        assert.deepEqual(c.attributeRecords, []);
        assert.deepEqual(c.styles, []);
        assert.equal(c.marks, 0);
        assert.equal(c.late, "color: rgb(34, 34, 34);");
        assertInactive(c.state);
        if (early) assert.equal(c.initial.body, false);
        if (!name.startsWith("skip_dark")) {
          assertInactive(c.initial);
          assert.equal(c.initial.styles, 0);
          assert.equal(c.state.createdObservers, 0);
        } else {
          assert.equal(c.state.skippedDark, true);
        }
      });
    }
  }

  for (const mode of ["dynamic", "filter"]) {
    it("turning off " + mode + " mode during hover restores the exact original page", () => {
      const c = r["cleanup_" + mode];
      assert.deepEqual(c.errors, []);
      assert.equal(c.active.active, true);
      assert.deepEqual(c.active.styles, ["dark-wrider-style", "dark-wrider-custom"]);
      assert.equal(c.after, c.before);
      assert.equal(c.again.active, true);
      assert.equal(c.afterAgain, c.before);
      assertInactive(c.stopped);
      assert.deepEqual(c.records, []);
      if (mode === "dynamic") { const channels = c.hovered.match(/[0-9]+/g).map(Number); assert.ok(channels.slice(0, 3).every(ch => ch <= 60), "cross-origin hover is dark: " + c.hovered); }
    });
  }

  it("restores a hover-only element when the pointer leaves", () => {
    const channels = r.hover_release.hover.match(/[0-9]+/g).map(Number); assert.ok(channels.slice(0, 3).every(ch => ch <= 60), "cross-origin hover is dark: " + r.hover_release.hover);
    assert.equal(r.hover_release.released, "background:#181818;color:#eee;border-color:#181818");
  });

  it("preserves inline style changes made by the site while themed", () => {
    assert.deepEqual(r.site_edits, {
      display: "flex",
      color: "red",
      priority: "important",
      background: "rgb(255, 255, 255)",
      replacement: null
    });
  });

  it("cancels pending scans and hover refreshes when turned off", () => {
    assert.deepEqual(r.pending.errors, []);
    assert.equal(r.pending.after, r.pending.before);
    assertInactive(r.pending.state);
  });

  it("stops waiting for the body when disabled during startup", () => {
    const c = r.disable_during_startup;
    assert.deepEqual(c.errors, []);
    assertInactive(c.disabled);
    assert.equal(c.disabled.styles, 0);
    assertInactive(c.after);
    assert.equal(c.marks, 0);
  });

  it("still allows an explicit override on a native dark page and restores it", () => {
    const c = r.skip_cycle;
    assert.deepEqual(c.errors, []);
    assert.equal(c.enabled.active, true);
    assertInactive(c.disabled);
    assertInactive(c.reset);
    assert.equal(c.reset.skippedDark, true);
    assert.equal(c.same, true);
  });

  for (const mode of ["dynamic", "filter"]) {
    it("stops theming when the site switches to native dark in automatic " + mode + " mode", () => {
      const c = r["late_" + mode];
      assert.deepEqual(c.errors, []);
      assert.equal(c.initial.active, true);
      assertInactive(c.state);
      assert.equal(c.state.skippedDark, true);
      assert.equal(c.styles, 0);
      assert.equal(c.marks, 0);
    });
  }

  it("keeps explicit overrides and disabled automatic skipping when the site turns dark", () => {
    for (const name of ["late_explicit", "late_auto_skip_off"]) {
      assert.deepEqual(r[name].errors, []);
      assert.equal(r[name].state.active, true);
      assert.equal(r[name].styles, 1);
    }
  });
});
