const { test } = require("node:test");
const assert = require("node:assert");
const fs = require("node:fs");
const content = fs.readFileSync("content.js", "utf8");
test("disabled site: async work guarded by active dynamic state", () => {
  const guards = content.match(/!isActive \|\| !currentKey \|\| !currentKey\.startsWith\("dynamic\|"\)/g) || [];
  assert.ok(guards.length >= 4, "enqueue/pump/observer/hover-refresh guards present");
});
test("remove cancels pending hover refresh", () => {
  assert.ok(content.includes("clearTimeout(hoverRefreshTimer)"));
});
test("already-dark sampler uses page background vote", () => {
  assert.ok(content.includes("document.documentElement, document.body"));
});
