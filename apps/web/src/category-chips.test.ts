import { test } from "node:test";
import assert from "node:assert/strict";
import { TASK_CATEGORIES } from "@kesher/shared";
import { categoryChips } from "./category-chips.js";

test("categories with tasks come first, both groups in the work list's order", () => {
  const out = categoryChips({ "2": 3, "0b": 1 });
  assert.deepEqual(out.slice(0, 2), [{ id: "0b", count: 1 }, { id: "2", count: 3 }]);
  assert.equal(out.length, TASK_CATEGORIES.length);
  assert.equal(out[2]!.id, TASK_CATEGORIES[0]);
});

test("without counts the order is the work list's", () => {
  assert.deepEqual(categoryChips(undefined).map((c) => c.id), [...TASK_CATEGORIES]);
});
