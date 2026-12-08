import assert from "node:assert/strict";
import { test } from "node:test";
import { countByState, filterByState, pluginState } from "./plugin-store-filter";
import { categoryHue } from "./category-hue";

const items = [
  { id: "a", installedVersion: null, updateAvailable: false },
  { id: "b", installedVersion: "1.0.0", updateAvailable: false },
  { id: "c", installedVersion: "1.0.0", updateAvailable: true },
  { id: "d", installedVersion: null, updateAvailable: true },
];

test("pluginState tells installed, update and available apart", () => {
  assert.deepEqual(items.map(pluginState), ["available", "installed", "update", "available"]);
});

test("filterByState keeps the order and `all` keeps everything", () => {
  assert.deepEqual(filterByState(items, "available").map((p) => p.id), ["a", "d"]);
  assert.deepEqual(filterByState(items, "update").map((p) => p.id), ["c"]);
  assert.equal(filterByState(items, "all").length, 4);
});

test("countByState counts each state", () => {
  assert.deepEqual(countByState(items), { installed: 1, update: 1, available: 2 });
  assert.deepEqual(countByState([]), { installed: 0, update: 0, available: 0 });
});

test("the three states have different hues", () => {
  assert.equal(new Set(["installed", "update", "available"].map(categoryHue)).size, 3);
});
