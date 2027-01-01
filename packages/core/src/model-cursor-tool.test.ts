import { test } from "node:test";
import assert from "node:assert/strict";
import {
  boundsCentreOf,
  createCursor,
  meanOf,
  moveSelectionToCursor,
  nearestVertexTo,
  placeCursor,
  setCursorRotation,
  snapPointToGrid,
  snapToGrid,
  snapToNearestVertex,
  snapToOrigin,
  snapToSelectionBoundsCentre,
  snapToSelectionMean,
  type Vec3,
} from "./model-cursor-tool.js";

const v = (x: number, y: number, z: number): Vec3 => ({ x, y, z });

test("createCursor defaults to the origin with no rotation, and copies its inputs", () => {
  assert.deepEqual(createCursor(), { position: v(0, 0, 0), rotation: v(0, 0, 0) });
  const p = v(1, 2, 3), r = v(10, 20, 30);
  const c = createCursor(p, r);
  p.x = 99; r.x = 99;
  assert.deepEqual(c, { position: v(1, 2, 3), rotation: v(10, 20, 30) });
});

test("placeCursor moves the position and keeps the rotation, without mutating the old cursor", () => {
  const before = createCursor(v(1, 1, 1), v(5, 6, 7));
  const after = placeCursor(before, v(4, 5, 6));
  assert.deepEqual(after, { position: v(4, 5, 6), rotation: v(5, 6, 7) });
  assert.deepEqual(before, { position: v(1, 1, 1), rotation: v(5, 6, 7) });
});

test("snapToOrigin puts the cursor at (0, 0, 0) and keeps the rotation", () => {
  assert.deepEqual(snapToOrigin(createCursor(v(9, -2, 3), v(1, 2, 3))), { position: v(0, 0, 0), rotation: v(1, 2, 3) });
});

test("meanOf averages a selection and is undefined for an empty one", () => {
  assert.deepEqual(meanOf([v(0, 0, 0), v(2, 4, 6)]), v(1, 2, 3));
  assert.deepEqual(meanOf([v(3, -1, 2)]), v(3, -1, 2));
  assert.equal(meanOf([]), undefined);
});

test("boundsCentreOf is the bounding-box midpoint, not the mean", () => {
  // Mean would be (1, 1, 1); the box runs 0..4 on x, so its centre is 2.
  assert.deepEqual(boundsCentreOf([v(0, 0, 0), v(4, 2, 2), v(1, 1, 1)]), v(2, 1, 1));
  assert.deepEqual(boundsCentreOf([v(3, -1, 2)]), v(3, -1, 2));
  assert.equal(boundsCentreOf([]), undefined);
});

test("nearestVertexTo picks the closest vertex, first on a tie, undefined when empty", () => {
  const verts = [v(10, 0, 0), v(1, 1, 0), v(2, 0, 0)];
  assert.deepEqual(nearestVertexTo(verts, v(0, 0, 0)), v(1, 1, 0));
  assert.deepEqual(nearestVertexTo([v(1, 0, 0), v(-1, 0, 0)], v(0, 0, 0)), v(1, 0, 0));
  assert.equal(nearestVertexTo([], v(0, 0, 0)), undefined);
});

test("snapPointToGrid rounds each axis to the nearest step", () => {
  assert.deepEqual(snapPointToGrid(v(1.2, -1.7, 2.5), 1), v(1, -2, 3));
  assert.deepEqual(snapPointToGrid(v(0.4, 0.6, -0.4), 0.5), v(0.5, 0.5, -0.5));
  assert.deepEqual(snapPointToGrid(v(1.2, 2.3, 3.4), 0), v(1.2, 2.3, 3.4));
  assert.deepEqual(snapPointToGrid(v(1.2, 2.3, 3.4), -1), v(1.2, 2.3, 3.4));
  assert.deepEqual(snapPointToGrid(v(1.2, 2.3, 3.4), Number.NaN), v(1.2, 2.3, 3.4));
});

test("snapToSelectionMean and snapToSelectionBoundsCentre move the cursor, empty selection leaves it", () => {
  const c = createCursor(v(9, 9, 9), v(1, 2, 3));
  const verts = [v(0, 0, 0), v(4, 2, 2), v(1, 1, 1)];
  assert.deepEqual(snapToSelectionMean(c, verts).position, v(5 / 3, 1, 1));
  assert.deepEqual(snapToSelectionBoundsCentre(c, verts).position, v(2, 1, 1));
  assert.deepEqual(snapToSelectionMean(c, verts).rotation, v(1, 2, 3));
  assert.deepEqual(snapToSelectionMean(c, []), c);
  assert.deepEqual(snapToSelectionBoundsCentre(c, []), c);
});

test("snapToNearestVertex snaps from the cursor's own position by default, or from a given point", () => {
  const c = createCursor(v(0.1, 0, 0), v(4, 5, 6));
  const verts = [v(10, 0, 0), v(1, 1, 0)];
  assert.deepEqual(snapToNearestVertex(c, verts).position, v(1, 1, 0));
  assert.deepEqual(snapToNearestVertex(c, verts, v(9, 0, 0)).position, v(10, 0, 0));
  assert.deepEqual(snapToNearestVertex(c, verts).rotation, v(4, 5, 6));
  assert.deepEqual(snapToNearestVertex(c, []), c);
});

test("snapToGrid snaps the cursor and keeps the rotation", () => {
  assert.deepEqual(snapToGrid(createCursor(v(1.2, -1.7, 2.5), v(3, 2, 1)), 1), { position: v(1, -2, 3), rotation: v(3, 2, 1) });
  assert.deepEqual(snapToGrid(createCursor(v(1.2, 2.3, 3.4)), 0).position, v(1.2, 2.3, 3.4));
});

test("setCursorRotation turns the cursor and keeps its position", () => {
  assert.deepEqual(setCursorRotation(createCursor(v(1, 2, 3)), v(90, 45, 0)), { position: v(1, 2, 3), rotation: v(90, 45, 0) });
});

test("moveSelectionToCursor shifts the selection so its bounds centre lands on the cursor", () => {
  const verts = [v(0, 0, 0), v(2, 2, 2)];
  const moved = moveSelectionToCursor(verts, createCursor(v(10, 10, 10)));
  assert.deepEqual(moved, [v(9, 9, 9), v(11, 11, 11)]);
  assert.deepEqual(verts, [v(0, 0, 0), v(2, 2, 2)], "the input is not mutated");
});

test("moveSelectionToCursor: a single vertex lands exactly on the cursor, an empty selection stays empty", () => {
  assert.deepEqual(moveSelectionToCursor([v(5, 5, 5)], createCursor(v(1, 2, 3))), [v(1, 2, 3)]);
  assert.deepEqual(moveSelectionToCursor([], createCursor(v(1, 2, 3))), []);
});
