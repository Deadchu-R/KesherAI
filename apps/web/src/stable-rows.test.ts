import assert from "node:assert/strict";
import { test } from "node:test";
import { mergeById, sameItems } from "./stable-rows.js";

test("mergeById keeps the old array when nothing changed", () => {
  const prev = [{ id: "a", n: 1 }, { id: "b", n: 2 }];
  assert.equal(mergeById(prev, [{ id: "a", n: 1 }, { id: "b", n: 2 }]), prev);
});

test("mergeById keeps unchanged row objects and takes the changed one", () => {
  const prev = [{ id: "a", n: 1 }, { id: "b", n: 2 }];
  const out = mergeById(prev, [{ id: "a", n: 1 }, { id: "b", n: 3 }]);
  assert.notEqual(out, prev);
  assert.equal(out[0], prev[0]);
  assert.deepEqual(out[1], { id: "b", n: 3 });
});

test("mergeById follows the new order, additions and removals", () => {
  const prev = [{ id: "a", n: 1 }, { id: "b", n: 2 }];
  const out = mergeById(prev, [{ id: "b", n: 2 }, { id: "c", n: 9 }]);
  assert.equal(out[0], prev[1]);
  assert.deepEqual(out.map((r) => r.id), ["b", "c"]);
  assert.equal(mergeById(undefined, prev), prev);
  assert.deepEqual(mergeById(prev, []), []);
});

test("sameItems compares by identity and order", () => {
  const a = {};
  const b = {};
  assert.equal(sameItems([a, b], [a, b]), true);
  assert.equal(sameItems([a, b], [b, a]), false);
  assert.equal(sameItems([a], [a, b]), false);
  assert.equal(sameItems(undefined, undefined), true);
});

test("mergeById keeps a run row whose nested lines are equal but freshly parsed", () => {
  const run = (n: number) => ({ id: "r1", state: "working", lines: [{ t: "step", n }] });
  const prev = [run(1)];
  assert.equal(mergeById(prev, [run(1)]), prev);
  assert.notEqual(mergeById(prev, [run(2)]), prev);
});
