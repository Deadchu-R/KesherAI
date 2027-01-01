import { test } from "node:test";
import assert from "node:assert/strict";
// @ts-expect-error plain browser JS, no types
import {
  blendCreasePosition,
  childCreaseWeight,
  clampCreaseWeight,
  creaseWeightsFromEntries,
  edgeKey,
  getCreaseWeight,
  parseEdgeKey,
  setCreaseWeight,
  splitCreaseWeights,
} from "../../../plugins/model-editor/ui/crease-weight.js";

test("weights are clamped to 0..1 and non-finite counts as 0", () => {
  assert.equal(clampCreaseWeight(0.5), 0.5);
  assert.equal(clampCreaseWeight(-0.2), 0);
  assert.equal(clampCreaseWeight(1.4), 1);
  assert.equal(clampCreaseWeight(Number.NaN), 0);
  assert.equal(clampCreaseWeight(Infinity), 0);
});

test("edge names are order-independent and parse back", () => {
  assert.equal(edgeKey(3, 1), "1|3");
  assert.equal(edgeKey(1, 3), "1|3");
  assert.deepEqual(parseEdgeKey("3|1"), [1, 3]);
  assert.deepEqual(parseEdgeKey("0|2"), [0, 2]);
  assert.equal(parseEdgeKey("1|1"), null);
  assert.equal(parseEdgeKey("junk"), null);
  assert.equal(parseEdgeKey("1|"), null);
});

test("setting a weight stores it, 0 removes it, and the old map is untouched", () => {
  const empty = new Map<string, number>();
  const one = setCreaseWeight(empty, 2, 0, 0.7);
  assert.equal(empty.size, 0);
  assert.equal(getCreaseWeight(one, 0, 2), 0.7);
  assert.equal(getCreaseWeight(one, 2, 0), 0.7);
  assert.equal(getCreaseWeight(one, 0, 1), 0);
  const removed = setCreaseWeight(one, 0, 2, 0);
  assert.equal(removed.size, 0);
  assert.equal(getCreaseWeight(one, 0, 2), 0.7);
  assert.equal(setCreaseWeight(one, 0, 2, 2).get("0|2"), 1);
  assert.equal(setCreaseWeight(one, 1, 1, 1).size, 1);
});

test("entries build a map, last weight wins, 0 stores nothing", () => {
  const w = creaseWeightsFromEntries([[0, 1, 0.4], [1, 0, 0.9], [2, 3, 0], [4, 5, 1.5]]);
  assert.equal(w.size, 2);
  assert.equal(getCreaseWeight(w, 0, 1), 0.9);
  assert.equal(getCreaseWeight(w, 4, 5), 1);
  assert.equal(creaseWeightsFromEntries(undefined).size, 0);
});

test("child edges halve the weight each level", () => {
  assert.equal(childCreaseWeight(1), 0.5);
  assert.equal(childCreaseWeight(0.5), 0.25);
  assert.equal(childCreaseWeight(0), 0);
  assert.equal(childCreaseWeight(2), 0.5);
});

test("splitting gives both halves the child weight and skips uncreased edges", () => {
  const w = creaseWeightsFromEntries([[0, 1, 1], [2, 3, 0.4]]);
  const halves = splitCreaseWeights(w, [[0, 10, 1], [2, 11, 3], [4, 12, 5]]);
  assert.equal(halves.size, 4);
  assert.equal(getCreaseWeight(halves, 0, 10), 0.5);
  assert.equal(getCreaseWeight(halves, 10, 1), 0.5);
  assert.equal(getCreaseWeight(halves, 2, 11), 0.2);
  assert.equal(getCreaseWeight(halves, 11, 3), 0.2);
  assert.equal(getCreaseWeight(halves, 4, 12), 0);
  assert.equal(splitCreaseWeights(w, undefined).size, 0);
});

test("blending a position goes from smooth at 0 to sharp at 1", () => {
  const smooth = [0, 0, 0];
  const sharp = [2, 4, 6];
  assert.deepEqual(blendCreasePosition(smooth, sharp, 0), [0, 0, 0]);
  assert.deepEqual(blendCreasePosition(smooth, sharp, 1), [2, 4, 6]);
  assert.deepEqual(blendCreasePosition(smooth, sharp, 0.5), [1, 2, 3]);
  assert.deepEqual(blendCreasePosition(smooth, sharp, 0.25), [0.5, 1, 1.5]);
  assert.deepEqual(blendCreasePosition(smooth, sharp, 2), [2, 4, 6]);
  assert.deepEqual(smooth, [0, 0, 0]);
  assert.throws(() => blendCreasePosition([0, 0], sharp, 0.5), RangeError);
  assert.throws(() => blendCreasePosition(smooth, [1, 2, 3, 4], 0.5), RangeError);
});
