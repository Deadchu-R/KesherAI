import assert from "node:assert/strict";
import { test } from "node:test";
import { groupLibraries } from "./library-groups";
import { categoryHue } from "./category-hue";

const cat = [
  { id: 1, category: "ai", installed: null },
  { id: 2, category: "engine", installed: { files: 1 } },
  { id: 3, category: "zzz", installed: null },
  { id: 4, category: "engine", installed: null },
  { id: 5, category: "web", installed: { files: 2 } },
];

test("groups follow the known order, then others, keeping the catalog order inside", () => {
  assert.deepEqual(groupLibraries(cat).map((g) => [g.category, g.entries.map((e) => e.id)]), [["engine", [2, 4]], ["web", [5]], ["ai", [1]], ["zzz", [3]]]);
});

test("the filter keeps installed or available entries and drops empty groups", () => {
  assert.deepEqual(groupLibraries(cat, "installed").map((g) => g.category), ["engine", "web"]);
  assert.deepEqual(groupLibraries(cat, "available").map((g) => [g.category, g.entries.length]), [["engine", 1], ["ai", 1], ["zzz", 1]]);
  assert.deepEqual(groupLibraries([], "all"), []);
});

test("the four known categories have different hues", () => {
  assert.equal(new Set(["engine", "language", "web", "ai"].map(categoryHue)).size, 4);
});
