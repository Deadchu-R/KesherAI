import assert from "node:assert/strict";
import { test } from "node:test";
import { reorderOver } from "./list-order.js";

test("dragging down puts the row after the one it passes", () => {
  assert.deepEqual(reorderOver(["a", "b", "c", "d"], "a", "c"), ["b", "c", "a", "d"]);
});

test("dragging up puts the row before the one it passes", () => {
  assert.deepEqual(reorderOver(["a", "b", "c", "d"], "d", "b"), ["a", "d", "b", "c"]);
});

test("neighbours swap", () => {
  assert.deepEqual(reorderOver(["a", "b", "c"], "b", "c"), ["a", "c", "b"]);
  assert.deepEqual(reorderOver(["a", "b", "c"], "b", "a"), ["b", "a", "c"]);
});

test("no change for the same row or an unknown id", () => {
  assert.equal(reorderOver(["a", "b"], "a", "a"), null);
  assert.equal(reorderOver(["a", "b"], "a", "x"), null);
  assert.equal(reorderOver(["a", "b"], "x", "a"), null);
});

test("the input list is not changed", () => {
  const list = ["a", "b", "c"];
  reorderOver(list, "a", "c");
  assert.deepEqual(list, ["a", "b", "c"]);
});
