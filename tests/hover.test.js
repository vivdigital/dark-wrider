const { describe, it } = require("node:test");
const assert = require("node:assert/strict");
const path = require("node:path");
const { spawnSync } = require("node:child_process");

const fixture = path.join(__dirname, "..", "tools", "hover_fixture.py");
const res = spawnSync("python3", [fixture], { encoding: "utf8", timeout: 180000 });
if (res.status !== 0 && !(res.status === 3 && process.env.DW_REQUIRE_BROWSER !== "1")) {
  throw new Error("hover fixture failed: " + (res.stderr || res.stdout || res.error));
}
const r = res.status === 0 ? JSON.parse(res.stdout.trim().split(String.fromCharCode(10)).pop()) : null;

describe("Dynamic mode hover, focus and active colors (browser)", { skip: r === null }, () => {
  it("returns every element to its resting colors after hover", () => {
    assert.deepEqual(r.errors, []);
    for (const id of ["card", "plain", "js", "inline", "nested", "late", "edited"]) {
      assert.deepEqual(r[id].immediate, r[id].settled, id + " does not change while hovered");
      assert.deepEqual(r[id].after, r.before, id + " restores resting colors");
    }
  });

  it("maps hover colors to the same colors as identical resting colors", () => {
    const c = r.card.settled;
    assert.deepEqual(c.card, r.before.ref);
    assert.equal(r.plain.settled.plain.bg, r.before.ref.bg);
    assert.equal(r.nested.settled.nested.bg, r.before["ref-focus"].bg);
    assert.equal(r.late.settled.inline.bg, r.before.ref.bg);
    assert.equal(r.late.settled.inline.color, r.before.ref.color);
    assert.equal(r.edited.settled.inline.bg, r.before["ref-focus"].bg);
  });

  it("leaves ancestors and unrelated elements unchanged and writes no inline styles", () => {
    for (const id of ["card", "plain", "js", "inline", "nested", "late", "edited"]) {
      for (const other of ["ancestor", "inner", "ref", "js"]) {
        if (other !== id) assert.deepEqual(r[id].settled[other], r.before[other], id + " changed " + other);
      }
    }
    assert.deepEqual(r.inline.settled, r.before);
    assert.deepEqual(r.js.settled, r.before);
    assert.deepEqual(r.writes, []);
  });

  it("maps focus and active colors consistently and restores them afterwards", () => {
    assert.deepEqual(r.focus.card, r.before["ref-focus"]);
    assert.deepEqual(r.blur, r.before);
    assert.equal(r.active.card.bg, r.before["ref-active"].bg);
    assert.deepEqual(r.active.ancestor, r.before.ancestor);
    assert.deepEqual(r.active.inner, r.before.inner);
    assert.deepEqual(r.final, r.before);
  });
});
