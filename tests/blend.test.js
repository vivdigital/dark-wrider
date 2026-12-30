const { describe, it } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { spawnSync } = require("node:child_process");

const ROOT = path.join(__dirname, "..");
const content = fs.readFileSync(path.join(ROOT, "content.js"), "utf8");

function baseSheetSource() {
  const start = content.indexOf("function baseSheet(s)");
  const end = content.indexOf("function filterSheet(s)");
  assert.ok(start > 0 && end > start);
  return content.slice(start, end);
}

describe("retail product image blend modes (source)", () => {
  it("resets mix-blend-mode on media in the Dynamic stylesheet only", () => {
    assert.match(baseSheetSource(), /img, picture, canvas, video, svg \{ mix-blend-mode: normal !important; \}/);
    const filter = content.slice(content.indexOf("function filterSheet(s)"), content.indexOf("// ---------- hover backgrounds"));
    assert.doesNotMatch(filter, /mix-blend-mode/);
  });

  it("neutralises multiply/darken/color-burn on media, image wrappers, and photo backgrounds", () => {
    assert.match(content, /CRUSH_BLEND = new Set\(\["multiply", "darken", "color-burn"\]\)/);
    assert.match(content, /function fixMediaBlend/);
    assert.match(content, /function fixWrapperBlend/);
    assert.match(content, /setProp\(el, "mix-blend-mode", "normal"\)/);
    assert.match(content, /setProp\(el, "background-blend-mode", "normal"\)/);
  });

  it("records blend overrides through setProp so clearDynamic restores them", () => {
    // setProp saves the exact original style attribute before writing,
    // and clearDynamic restores it when theming turns off.
    assert.match(content, /function setProp[\s\S]*?beginStyleWrite\(el\)[\s\S]*?originals\.set\(el, o\)/);
    assert.match(content, /function restoreStyle[\s\S]*?restoreAttribute\(el, "style", snap\.original\)/);
    assert.match(content, /function clearDynamic[\s\S]*?restoreStyle\(el\)[\s\S]*?el\.removeAttribute\(ATTR\)/);
  });
});

const fixture = path.join(ROOT, "tools", "blend_fixture.py");
function runFixture() {
  const res = spawnSync("python3", [fixture], { encoding: "utf8", timeout: 120000 });
  if (res.status === 3) {
    if (process.env.DW_REQUIRE_BROWSER === "1") throw new Error(`browser fixture unavailable: ${res.stderr || res.stdout}`);
    return null;
  }
  if (res.status !== 0) throw new Error(`fixture failed: ${res.stderr || res.stdout}`);
  return JSON.parse(res.stdout.trim().split("\n").pop());
}

const lum = ([r, g, b]) => (0.2126 * r + 0.7152 * g + 0.0722 * b) / 255;

describe("retail product image blend modes (browser)", () => {
  const r = runFixture();
  const skip = r === null;
  const blended = ["img1", "img2", "img3", "img4", "img5"];

  it("reproduces the bug: multiply crushes product photos on the light card before the fix", { skip }, () => {
    // Sanity: the fixture really uses crushing blend modes.
    assert.equal(r.before.img1.mix, "multiply");
    assert.equal(r.before.wrap2.mix, "multiply");
    assert.equal(r.before.img3.mix, "multiply");
    assert.equal(r.before.wrap4.mix, "darken");
    assert.equal(r.before.img5.mix, "color-burn");
    assert.equal(r.before.bg6.bgBlend, "multiply");
  });

  it("darkens the retail cards in Dynamic mode", { skip }, () => {
    assert.equal(r.dynamic.styleTag, true);
    for (const id of ["c1", "c2"]) {
      const m = r.dynamic[id].bg.match(/\d+/g).map(Number);
      assert.ok(lum(m) < 0.25, id + " card " + r.dynamic[id].bg);
    }
  });

  it("neutralises mix-blend-mode on product images and wrappers in Dynamic mode", { skip }, () => {
    assert.equal(r.dynamic.img1.mix, "normal");
    assert.equal(r.dynamic.wrap2.mix, "normal");
    assert.equal(r.dynamic.img2.mix, "normal");
    assert.equal(r.dynamic.img3.mix, "normal");
    assert.equal(r.dynamic.wrap4.mix, "normal");
    assert.equal(r.dynamic.img5.mix, "normal");
    assert.equal(r.dynamic.bg6.bgBlend, "normal");
  });

  it("keeps product photos bright and visible inside darkened cards", { skip }, () => {
    for (const id of [...blended, "bg6", "img7"]) {
      const px = r.dynamicPx[id];
      const [pr, pg, pb] = px.product;
      // Orange product body stays orange and bright, not crushed to near-black.
      assert.ok(lum(px.product) > 0.35, id + " product " + px.product);
      assert.ok(pr > pb + 60 && pr > pg + 20, id + " product stays orange " + px.product);
      assert.ok(lum(px.photoBg) > 0.8, id + " photo background " + px.photoBg);
    }
  });

  it("restores the page cleanly when Dark Wrider is turned off", { skip }, () => {
    assert.equal(r.off.styleTag, false);
    assert.deepEqual(r.off.fixed, []);
    assert.equal(r.off.img1.mix, "multiply");
    assert.equal(r.off.wrap2.mix, "multiply");
    assert.equal(r.off.img3.mix, "multiply");
    assert.equal(r.off.img3.inline, "mix-blend-mode:multiply !important");
    assert.equal(r.off.wrap4.mix, "darken");
    assert.equal(r.off.img5.mix, "color-burn");
    assert.equal(r.off.bg6.bgBlend, "multiply");
    assert.ok(!r.off.wrap2.inline, "wrap2 inline " + r.off.wrap2.inline);
    assert.ok(!r.off.bg6.inline, "bg6 inline " + r.off.bg6.inline);
    assert.equal(r.off.c1.bg, "rgb(245, 245, 245)");
    assert.deepEqual(r.offPx, r.beforePx);
  });
});
