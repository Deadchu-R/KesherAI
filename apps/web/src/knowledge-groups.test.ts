import assert from "node:assert/strict";
import { test } from "node:test";
import { groupBases, kbKind } from "./knowledge-groups";
import { categoryHue } from "./category-hue";

test("kbKind derives the group from the sources", () => {
  assert.equal(kbKind({ folders: ["a"], urls: [] }), "folders");
  assert.equal(kbKind({ folders: [], urls: ["https://x"] }), "web");
  assert.equal(kbKind({ folders: ["a"], urls: ["https://x"] }), "mixed");
  assert.equal(kbKind({ folders: [], urls: [] }), "folders");
});

test("groupBases keeps the order, drops empty groups and filters", () => {
  const bs = [{ id: 1, folders: [], urls: ["u"] }, { id: 2, folders: ["f"], urls: [] }, { id: 3, folders: ["f"], urls: ["u"] }, { id: 4, folders: ["g"], urls: [] }];
  assert.deepEqual(groupBases(bs).map((g) => [g.kind, g.bases.map((b) => b.id)]), [["folders", [2, 4]], ["web", [1]], ["mixed", [3]]]);
  assert.deepEqual(groupBases(bs, "web").map((g) => g.kind), ["web"]);
  assert.deepEqual(groupBases([], "all"), []);
});

test("every group has its own hue", () => {
  assert.equal(new Set(["folders", "web", "mixed"].map(categoryHue)).size, 3);
});
