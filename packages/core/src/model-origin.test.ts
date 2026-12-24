import { test } from "node:test";
import assert from "node:assert/strict";
// @ts-expect-error plain browser module (no types)
import { MODES, bounds, cleanMode, isAtOrigin, originFromWords, originPoint, recentre, tapMarks } from "../../../plugins/model-editor/ui/origin.js";

// A box from (2, 1, 3) to (4, 5, 9): its middle is (3, 3, 6).
const box = new Float32Array([2, 1, 3, 4, 1, 3, 4, 5, 3, 2, 5, 3, 2, 1, 9, 4, 1, 9, 4, 5, 9, 2, 5, 9]);

test("the box and the origin points", () => {
  assert.deepEqual(bounds(box), { min: [2, 1, 3], max: [4, 5, 9] });
  assert.equal(bounds(new Float32Array(0)), null);
  assert.equal(bounds([1, 2, NaN]), null);
  assert.deepEqual(originPoint(box, "center"), [3, 3, 6]);
  assert.deepEqual(originPoint(box, "bottom"), [3, 1, 6]);
  assert.deepEqual(originPoint(box, "top"), [3, 5, 6]);
  assert.deepEqual(originPoint(box, "mass"), [3, 3, 6]);
  assert.deepEqual(originPoint(box, "world", { world: [0, 0, 0] }), [0, 0, 0]);
  assert.equal(originPoint(box, "world"), null);
  assert.equal(originPoint(box, "nope"), null);
  assert.equal(originPoint(new Float32Array(0), "center"), null);
});

test("mass is the average of the corners that triangles use, not of stray ones", () => {
  const p = new Float32Array([0, 0, 0, 2, 0, 0, 0, 2, 0, 100, 100, 100]); // the last corner has no triangle
  assert.deepEqual(originPoint(p, "mass", { index: [0, 1, 2] }), [2 / 3, 2 / 3, 0]);
  assert.deepEqual(originPoint(p, "mass").map(Math.round), [26, 26, 25]);
});

test("recentring keeps the shape where it was once the position moves by the same point", () => {
  const point = originPoint(box, "bottom")!;
  const moved = recentre(box, point);
  assert.deepEqual(bounds(moved), { min: [-1, 0, -3], max: [1, 4, 3] });
  for (let i = 0; i < box.length; i++) assert.equal(moved[i]! + point[i % 3]!, box[i]); // world = position (= point) + corner
  assert.notEqual(moved, box);
  assert.equal(box[0], 2); // the input is not changed
  assert.equal(isAtOrigin(moved, originPoint(moved, "bottom")!), true);
  assert.equal(isAtOrigin(box, point), false);
});

test("words about the origin, Hebrew and English", () => {
  assert.equal(originFromWords("move the origin to the bottom"), "bottom");
  assert.equal(originFromWords("set pivot at the floor"), "bottom");
  assert.equal(originFromWords("שים את הציר בתחתית"), "bottom");
  assert.equal(originFromWords("origin to the top"), "top");
  assert.equal(originFromWords("pivot center"), "center");
  assert.equal(originFromWords("הציר למרכז"), "center");
  assert.equal(originFromWords("origin to world zero"), "world");
  assert.equal(originFromWords("make it red"), null);
  assert.equal(originFromWords("the bottom is dirty"), null);
  assert.deepEqual(MODES.map(cleanMode), MODES);
  assert.equal(cleanMode("x"), null);
});

test("origin to a vertex, a face or a point, and the nearest ones to a tap", async () => {
  const { PICK_MODES, cleanPickMode, nearestFace, nearestVertex } = await import("../../../plugins/model-editor/ui/origin.js");
  const pos = Float32Array.from([0, 0, 0, 2, 0, 0, 0, 2, 0, 0, 0, 2]);
  const idx = Uint32Array.from([0, 1, 2, 0, 2, 3]);
  assert.deepEqual(originPoint(pos, "vertex", { vertex: 1 }), [2, 0, 0]);
  assert.equal(originPoint(pos, "vertex", { vertex: 4 }), null);
  assert.equal(originPoint(pos, "vertex", {}), null);
  const mid = originPoint(pos, "face", { face: 0, index: idx })!;
  assert.ok(Math.abs(mid[0]! - 2 / 3) < 1e-6 && Math.abs(mid[1]! - 2 / 3) < 1e-6 && mid[2] === 0);
  assert.deepEqual(originPoint(pos, "face", { face: 1, index: idx })!.map((v) => Math.round(v * 3)), [0, 2, 2]);
  assert.equal(originPoint(pos, "face", { face: 2, index: idx }), null);
  assert.deepEqual(originPoint(pos, "point", { point: [1, 2, 3] }), [1, 2, 3]);
  assert.equal(originPoint(pos, "point", { point: [1, NaN, 3] }), null);
  assert.equal(nearestVertex(pos, [1.9, 0.1, 0]), 1);
  assert.equal(nearestVertex(pos, [0, 0, 1.8], { tri: 1, index: idx }), 3);
  assert.equal(nearestVertex(pos, [1.9, 0, 0], { tri: 1, index: idx }), 0, "only the tapped triangle's corners count");
  assert.equal(nearestFace(pos, idx, [0, 0.1, 1.5]), 1);
  assert.equal(nearestFace(new Float32Array(3), null, [0, 0, 0]), -1);
  assert.deepEqual(PICK_MODES.map(cleanPickMode), PICK_MODES);
  assert.equal(cleanPickMode("center"), null);
  // recentre on a picked point leaves the shape where it was
  const p = originPoint(pos, "vertex", { vertex: 3 })!;
  assert.deepEqual(Array.from(recentre(pos, p).subarray(9)), [0, 0, 0]);
});

test("tapMarks: the corners, or each triangle's middle, of an indexed and a plain mesh", () => {
  const pos = [0, 0, 0, 3, 0, 0, 0, 3, 0, 3, 3, 0];
  assert.equal(tapMarks(pos, "vertex").length, 12);
  assert.deepEqual([...tapMarks(pos, "face", [0, 1, 2, 1, 3, 2])], [1, 1, 0, 2, 2, 0]);
  assert.deepEqual([...tapMarks(pos.slice(0, 9), "face")], [1, 1, 0]);
});
