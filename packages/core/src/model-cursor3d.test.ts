import { test } from "node:test";
import assert from "node:assert/strict";
// @ts-expect-error plain browser module (no types)
import { SNAPS, cleanSnap, placeCursor, selectionToCursor } from "../../../plugins/model-editor/ui/cursor3d.js";
// @ts-expect-error plain browser module (no types)
import { originPoint } from "../../../plugins/model-editor/ui/origin.js";

// Two triangles: (10,0,0) (14,0,0) (10,4,0) and (14,0,0) (14,4,0) (10,4,0).
const pos = new Float32Array([10, 0, 0, 14, 0, 0, 10, 4, 0, 14, 0, 0, 14, 4, 0, 10, 4, 0]);
const near = (a: number[] | null, b: number[]) => {
  assert.ok(a);
  a.forEach((v, i) => assert.ok(Math.abs(v - b[i]) < 1e-6, `${a} vs ${b}`));
};

test("the cursor lands on a tapped point or snaps to a corner, edge middle or face middle", () => {
  assert.deepEqual(SNAPS.map(cleanSnap), SNAPS);
  assert.equal(cleanSnap("nope"), null);
  near(placeCursor(pos, null, "surface", [11, 1, 0]), [11, 1, 0]);
  near(placeCursor(pos, null, "vertex", [13.5, 0.4, 0]), [14, 0, 0]);
  near(placeCursor(pos, null, "vertex", [13.5, 0.4, 0], { tri: 0 }), [14, 0, 0]);
  near(placeCursor(pos, null, "edge", [12, 0.3, 0]), [12, 0, 0]);
  near(placeCursor(pos, null, "edge", [10.3, 2.1, 0]), [10, 2, 0]);
  near(placeCursor(pos, null, "face", [10.5, 0.5, 0]), [34 / 3, 4 / 3, 0]);
  near(placeCursor(pos, null, "face", [13.5, 3.5, 0]), [38 / 3, 8 / 3, 0]);
  near(placeCursor(pos, [0, 1, 2, 3, 4, 5], "face", [13, 3, 0], { tri: 1 }), [38 / 3, 8 / 3, 0]);
  assert.equal(placeCursor(pos, null, "vertex", null), null);
  assert.equal(placeCursor(pos, null, "edge", [1, 1, NaN]), null);
  assert.equal(placeCursor(pos, null, "face", [0, 0, 0], { tri: 9 }), null);
});

test("the cursor snaps to the world origin and to the selection's centre", () => {
  assert.deepEqual(placeCursor(pos, null, "world", null), [0, 0, 0]);
  assert.deepEqual(placeCursor(pos, null, "world", null, { world: [1, 2, 3] }), [1, 2, 3]);
  near(placeCursor(pos, null, "selection", null), [12, 2, 0]);
  near(placeCursor(pos, null, "selection", null, { selection: [0, 0, 0, 2, 4, 6] }), [1, 2, 3]);
  assert.equal(placeCursor(new Float32Array(0), null, "selection", null), null);
  assert.equal(placeCursor(pos, null, "nope", [0, 0, 0]), null);
});

test("selection to cursor gives the offset, and moving by it puts the centre on the cursor", () => {
  near(selectionToCursor(pos, [0, 0, 0]), [-12, -2, 0]);
  near(selectionToCursor(pos, [12, 2, 0]), [0, 0, 0]);
  const off = selectionToCursor(pos, [20, 5, 1]) as number[];
  const moved = Array.from(pos, (v, i) => v + off[i % 3]);
  near(originPoint(moved, "center"), [20, 5, 1]);
  assert.equal(selectionToCursor(new Float32Array(0), [0, 0, 0]), null);
  assert.equal(selectionToCursor(pos, [0, 0] as unknown as number[]), null);
});
