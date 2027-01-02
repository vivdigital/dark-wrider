const { describe, it } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { spawnSync } = require("node:child_process");

const ROOT = path.join(__dirname, "..");
const content = fs.readFileSync(path.join(ROOT, "content.js"), "utf8");

function filterSheetSource() {
  const start = content.indexOf("function filterSheet(s)");
  const end = content.indexOf("// ---------- hover backgrounds");
  assert.ok(start > 0 && end > start);
  return content.slice(start, end);
}

describe("Filter mode media re-inversion (source)", () => {
  it("re-inverts img, video, canvas, embed and object, but not picture itself", () => {
    const sheet = filterSheetSource();
    assert.match(sheet, /img, video, canvas, embed:not\(\[type="application\/pdf"\]\), object:not\(\[type="application\/pdf"\]\) \{ filter: invert\(1\) hue-rotate\(180deg\) !important; \}/);
    assert.doesNotMatch(sheet, /img, video, canvas, picture \{/);
  });

  it("re-inverts tagged player frames and cancels a second inversion on nested media", () => {
    const sheet = filterSheetSource();
    assert.match(sheet, /iframe\.dw-media-frame \{ filter: invert\(1\) hue-rotate\(180deg\) !important; \}/);
    assert.match(sheet, /\.dw-photo-bg :is\(img, video, canvas, embed, object, iframe\)/);
    assert.match(sheet, /\.dw-media-nested \{ filter: none !important; \}/);
  });

  it("watches for media added after load and styles open shadow roots", () => {
    assert.match(content, /mediaObserver = new MutationObserver/);
    assert.match(content, /ensureShadowMediaStyle/);
    assert.match(content, /data-dw-shadow-media/);
  });
});

const fixture = path.join(ROOT, "tools", "media_fixture.py");
function runFixture() {
  const res = spawnSync("python3", [fixture], { encoding: "utf8", timeout: 120000 });
  if (res.status === 3) {
    if (process.env.DW_REQUIRE_BROWSER === "1") throw new Error("browser fixture unavailable: " + (res.stderr || res.stdout));
    return null;
  }
  if (res.status !== 0) throw new Error("fixture failed: " + (res.stderr || res.stdout));
  return JSON.parse(res.stdout.trim().split("\n").pop());
}

const near = (px, want, tol = 30) => px && px.every((v, i) => Math.abs(v - want[i]) <= tol);
const ORANGE = [242, 140, 40];

describe("Filter mode media re-inversion (browser)", () => {
  const r = runFixture();
  const skip = r === null;

  it("starts from orange media on a white page", { skip }, () => {
    for (const id of ["img", "picimg", "cv", "emb", "obj", "samevideo", "cross", "bg", "bgfig", "nestedbg", "shadowVideo", "nestedimg"]) {
      assert.ok(near(r.beforePx[id], ORANGE), id + " before " + r.beforePx[id]);
    }
  });

  it("keeps photos, picture images, canvas, embed, object and lazy images orange", { skip }, () => {
    for (const id of ["img", "picimg", "cv", "emb", "obj", "lazy"]) {
      assert.ok(near(r.filterPx[id], ORANGE), id + " " + r.filterPx[id]);
    }
    assert.equal(r.filter.pic, "none");
  });

  it("re-inverts same-site video frames and cross-origin frames, not plain same-site frames", { skip }, () => {
    assert.ok(near(r.filterPx.samevideo, ORANGE), "samevideo " + r.filterPx.samevideo);
    assert.ok(near(r.filterPx.cross, ORANGE), "cross " + r.filterPx.cross);
    assert.match(r.filter.classes.samevideo, /dw-media-frame/);
    assert.match(r.filter.classes.cross, /dw-media-frame/);
    assert.doesNotMatch(r.filter.classes.samepage, /dw-media-frame/);
    assert.ok(r.filterPx.samepage[0] < 40, "plain frame stays darkened " + r.filterPx.samepage);
  });

  it("re-inverts raster background images on any element, but not gradients", { skip }, () => {
    assert.ok(near(r.filterPx.bg, ORANGE), "bg " + r.filterPx.bg);
    assert.ok(near(r.filterPx.bgfig, ORANGE), "figure bg " + r.filterPx.bgfig);
    assert.ok(r.filterPx.grad[0] < 40, "gradient darkened " + r.filterPx.grad);
  });

  it("does not invert media twice inside a re-inverted background", { skip }, () => {
    assert.equal(r.filter.nestedimg, "none");
    assert.ok(near(r.filterPx.nestedimg, ORANGE), "nested img " + r.filterPx.nestedimg);
  });

  it("re-inverts video inside an open shadow root", { skip }, () => {
    assert.equal(r.filter.shadowStyle, true);
    assert.ok(near(r.filterPx.shadowVideo, ORANGE), "shadow video " + r.filterPx.shadowVideo);
  });

  it("fixes player frames and background images added after load", { skip }, () => {
    assert.ok(near(r.filterPx.lateframe, ORANGE), "late frame " + r.filterPx.lateframe);
    assert.ok(near(r.filterPx.latebg, ORANGE), "late bg " + r.filterPx.latebg);
  });

  it("removes its classes and shadow styles when turned off", { skip }, () => {
    assert.equal(r.off.html, "none");
    assert.equal(r.off.shadowStyle, false);
    assert.doesNotMatch(r.off.classes.samevideo, /dw-media-frame/);
    assert.doesNotMatch(r.off.classes.bgfig, /dw-photo-bg/);
    assert.equal(r.off.classes.nestedimg, "");
    assert.ok(near(r.offPx.img, ORANGE), "off img " + r.offPx.img);
  });
});
