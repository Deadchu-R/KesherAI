import { test } from "node:test";
import assert from "node:assert/strict";
// @ts-expect-error plain browser module (no types)
import { cursorToSelection, placeFromRay, placeSnapped, rayHit, selectionToCursor, snapPoint } from "../../../plugins/model-editor/ui/cursor3d.js";

/** A unit cube from 8 shared corners, 12 triangles. */
function cube() {
  const positions = new Float32Array([0, 0, 0, 1, 0, 0, 1, 1, 0, 0, 1, 0, 0, 0, 1, 1, 0, 1, 1, 1, 1, 0, 1, 1]);
  const index = new Uint32Array([0, 2, 1, 0, 3, 2, 4, 5, 6, 4, 6, 7, 0, 1, 5, 0, 5, 4, 3, 7, 6, 3, 6, 2, 0, 4, 7, 0, 7, 3, 1, 2, 6, 1, 6, 5]);
  return { positions, index };
}
function near(a: number[], b: number[]) {
  assert.equal(a.length, 3);
  for (let i = 0; i < 3; i++) assert.ok(Math.abs(a[i]! - b[i]!) < 1e-5, `${a} vs ${b}`);
}

test("a ray from above hits the top face at the closest point", () => {
  const { positions, index } = cube();
  const hit = rayHit(positions, index, [0.3, 0.6, 5], [0, 0, -1]);
  assert.ok(hit);
  near(hit.point, [0.3, 0.6, 1]);
  assert.ok(Math.abs(hit.t - 4) < 1e-6);
  near(hit.normal, [0, 0, 1]);
  near(placeFromRay(positions, index, [0.3, 0.6, 5], [0, 0, -2]), [0.3, 0.6, 1]);
});

test("a ray that misses gives null", () => {
  const { positions, index } = cube();
  assert.equal(placeFromRay(positions, index, [3, 3, 5], [0, 0, -1]), null);
  assert.equal(placeFromRay(positions, index, [0.5, 0.5, 5], [0, 0, 1]), null);
});

test("snap to the nearest vertex", () => {
  const { positions, index } = cube();
  const s = snapPoint([0.96, 0.04, 1.02], positions, index, { kinds: ["vertex"], maxDist: 0.2 });
  assert.equal(s.kind, "vertex");
  near(s.point, [1, 0, 1]);
});

test("snap to an edge midpoint", () => {
  const { positions, index } = cube();
  const s = snapPoint([0.52, 0.03, 0], positions, index, { kinds: ["edge"], maxDist: 0.1 });
  assert.equal(s.kind, "edge");
  near(s.point, [0.5, 0, 0]);
});

test("snap to a face centre", () => {
  const { positions, index } = cube();
  // triangle 0,2,1 lies in z=0: centroid (2/3, 1/3, 0)
  const s = snapPoint([0.66, 0.35, 0.02], positions, index, { kinds: ["face"], maxDist: 0.1 });
  assert.equal(s.kind, "face");
  near(s.point, [2 / 3, 1 / 3, 0]);
});

test("snap to the grid, and nothing out of range", () => {
  const { positions, index } = cube();
  const s = snapPoint([0.24, 0.51, 0.76], positions, index, { kinds: ["grid"], grid: 0.25, maxDist: 0.1 });
  assert.equal(s.kind, "grid");
  near(s.point, [0.25, 0.5, 0.75]);
  assert.equal(snapPoint([0.5, 0.5, 0.5], positions, index, { kinds: ["vertex", "edge"], maxDist: 0.1 }), null);
});

test("placeSnapped snaps the hit to a close vertex", () => {
  const { positions, index } = cube();
  near(placeSnapped(positions, index, [0.98, 0.97, 5], [0, 0, -1], { maxDist: 0.1 }), [1, 1, 1]);
  near(placeSnapped(positions, index, [0.3, 0.6, 5], [0, 0, -1], { kinds: ["vertex"], maxDist: 0.05 }), [0.3, 0.6, 1]);
});

test("cursor to selection: bounds centre and median", () => {
  const { positions } = cube();
  assert.equal(cursorToSelection(positions, []), null);
  near(cursorToSelection(positions, [0, 1, 2, 3]), [0.5, 0.5, 0]);
  near(cursorToSelection(positions, [0, 1, 2]), [0.5, 0.5, 0]);
  near(cursorToSelection(positions, [0, 1, 2], "median"), [2 / 3, 1 / 3, 0]);
});

test("selection to cursor moves the selection and leaves the input alone", () => {
  const { positions } = cube();
  const before = Array.from(positions);
  const moved = selectionToCursor(positions, [4, 5, 6, 7], [0.5, 0.5, 3]);
  near(Array.from(moved.slice(12, 15)), [0, 0, 3]);
  near(Array.from(moved.slice(21, 24)), [0, 1, 3]);
  near(Array.from(moved.slice(0, 3)), [0, 0, 0]);
  assert.deepEqual(Array.from(positions), before);
  const snapped = selectionToCursor(positions, [0, 1], [2, 2, 2], { keepOffset: false });
  near(Array.from(snapped.slice(3, 6)), [2, 2, 2]);
});
