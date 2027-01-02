const { describe, it } = require("node:test");
const assert = require("node:assert/strict");
const path = require("node:path");
const { spawnSync } = require("node:child_process");

const fixture = path.join(__dirname, "..", "tools", "dark_detect_fixture.py");
const res = spawnSync("python3", [fixture], { encoding: "utf8", timeout: 180000 });
if (res.status !== 0 && !(res.status === 3 && process.env.DW_REQUIRE_BROWSER !== "1")) {
  throw new Error("dark detection fixture failed: " + (res.stderr || res.stdout || res.error));
}
const r = res.status === 0 ? JSON.parse(res.stdout.trim().split(String.fromCharCode(10)).pop()) : null;
const skip = r === null;

describe("already-dark detection on pages with a transparent body", { skip }, () => {
  for (const mode of ["filter", "dynamic"]) {
    it("leaves a dark wrapper page alone in " + mode + " mode, even when light card backgrounds sit under photos", () => {
      const c = r["dark_wrapper_" + mode];
      assert.deepEqual(c.errors, []);
      assert.equal(c.late.style, false);
      assert.equal(c.late.skipped, true);
      assert.equal(c.late.active, false);
      assert.equal(c.late.filter, "none");
    });

    it("still themes the same layout when the wrapper is light in " + mode + " mode", () => {
      const c = r["light_wrapper_" + mode];
      assert.deepEqual(c.errors, []);
      assert.equal(c.late.style, true);
      assert.equal(c.late.active, true);
    });

    it("still themes a plain light page in " + mode + " mode", () => {
      const c = r["light_" + mode];
      assert.deepEqual(c.errors, []);
      assert.equal(c.late.style, true);
      assert.equal(c.late.active, true);
    });

    it("still themes a light page with a dark header in " + mode + " mode", () => {
      const c = r["light_dark_header_" + mode];
      assert.deepEqual(c.errors, []);
      assert.equal(c.late.style, true);
      assert.equal(c.late.active, true);
    });

    it("stops theming when a dark wrapper is rendered after load in " + mode + " mode", () => {
      const c = r["late_paint_" + mode];
      assert.deepEqual(c.errors, []);
      assert.equal(c.early.style, true);
      assert.equal(c.early.active, true);
      assert.equal(c.late.style, false);
      assert.equal(c.late.skipped, true);
      assert.equal(c.late.active, false);
    });

    it("stops theming when a late stylesheet turns the page dark in " + mode + " mode", () => {
      const c = r["late_style_" + mode];
      assert.deepEqual(c.errors, []);
      assert.equal(c.early.style, true);
      assert.equal(c.late.style, false);
      assert.equal(c.late.skipped, true);
    });
  }
});
