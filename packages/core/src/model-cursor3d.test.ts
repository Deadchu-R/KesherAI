import { test } from "node:test";
import assert from "node:assert/strict";
// @ts-expect-error: a plain browser module (no types), shared by the 3D editor's page and this test
import {
  centreOf,
  createCursor,
  cursorFromJSON,
  cursorToJSON,
  moveCursor,
  nearestVertexPoint,
  resetCursor,
  rotateAround,
  scaleAround,
  snapToGrid,
} from "../../../plugins/model-editor/ui/cursor3d.js";

const near = (got: number[] | Float32Array | null, want: number[], eps = 1e-9) => {
  assert.ok(got, "expected a point, got null");
  assert.equal(got.length, want.length);
  for (let i = 0; i < want.length; i++) assert.ok(Math.abs(got[i]! - want[i]!) <= eps, `index ${i}: ${got[i]} != ${want[i]}`);
};

test("create and move: default origin, a given point, bad points refused", () => {
  assert.deepEqual(createCursor(), { position: [0, 0, 0] });
  assert.deepEqual(createCursor([1, 2, 3]), { position: [1, 2, 3] });
  assert.equal(createCursor([1, 2]), null);
  assert.equal(createCursor([1, 2, 3, 4]), null);
  assert.equal(createCursor([1, NaN, 3]), null);
  assert.equal(createCursor([1, Infinity, 3]), null);
  assert.equal(createCursor("1,2,3"), null);
  const c = createCursor([1, 2, 3])!;
  const moved = moveCursor(c, [4, 5, 6])!;
  assert.deepEqual(moved, { position: [4, 5, 6] });
  assert.deepEqual(c, { position: [1, 2, 3] }); // the input is not changed
  assert.equal(moveCursor(c, [1, 2]), null);
  assert.equal(moveCursor(c, [1, NaN, 3]), null);
  assert.deepEqual(resetCursor(), { position: [0, 0, 0] });
  assert.deepEqual(resetCursor(), createCursor());
});

test("snap to the grid: nearest multiple, bad step or point refused", () => {
  assert.deepEqual(snapToGrid([1.4, 2.6, -0.4], 1), [1, 3, 0]);
  assert.deepEqual(snapToGrid([2.4, 2.6, 3.5], 0.5), [2.5, 2.5, 3.5]);
  assert.deepEqual(snapToGrid([0.24, -0.24, 0], 0.5), [0, 0, 0]);
  assert.equal(snapToGrid([1, 2, 3], 0), null);
  assert.equal(snapToGrid([1, 2, 3], -1), null);
  assert.equal(snapToGrid([1, 2, 3], NaN), null);
  assert.equal(snapToGrid([1, 2, NaN], 1), null);
  assert.equal(snapToGrid([1, 2], 1), null);
});

test("centre of points: the average, empty and bad lists refused", () => {
  assert.deepEqual(centreOf([[0, 0, 0], [2, 2, 2]]), [1, 1, 1]);
  assert.deepEqual(centreOf([[1, 2, 3]]), [1, 2, 3]);
  assert.equal(centreOf([]), null);
  assert.equal(centreOf([[0, 0, 0], [1, NaN, 1]]), null);
  assert.equal(centreOf([[0, 0]]), null);
  assert.equal(centreOf("nope"), null);
});

test("nearest vertex: the closest usable vertex, none when there is none", () => {
  const pos = new Float32Array([0, 0, 0, 2, 0, 0, 0, 2, 0]);
  assert.deepEqual(nearestVertexPoint([1.9, 0.1, 0], pos), [2, 0, 0]);
  assert.deepEqual(nearestVertexPoint([0, 1.9, 0], pos), [0, 2, 0]);
  assert.equal(nearestVertexPoint([0, 0, 0], new Float32Array(0)), null);
  assert.equal(nearestVertexPoint([0, 0, 0], [NaN, 0, 0]), null); // a non-finite vertex is skipped
  assert.equal(nearestVertexPoint([0, 0, NaN], pos), null);
});

test("rotate around the cursor: about the pivot, not the origin", () => {
  const c = createCursor([1, 0, 0])!;
  // (2, 0, 0) is one unit from the cursor on +x; a quarter turn about y sends it to (1, 0, -1)
  near(rotateAround(c, [2, 0, 0], "y", Math.PI / 2), [1, 0, -1]);
  // a point on the cursor does not move
  near(rotateAround(c, [1, 0, 0], "z", 1.2), [1, 0, 0]);
  // a full turn brings every point back
  near(rotateAround(c, [2, 3, 4], "x", Math.PI * 2), [2, 3, 4]);
  // the input is not changed
  const input = new Float32Array([2, 0, 0]);
  rotateAround(c, input, "y", Math.PI / 2);
  assert.deepEqual(Array.from(input), [2, 0, 0]);
  assert.equal(rotateAround(c, [2, 0, 0], "w", 1), null);
  assert.equal(rotateAround(c, [2, 0, 0], "y", NaN), null);
  assert.equal(rotateAround(c, [2, 0, NaN], "y", 1), null);
  assert.equal(rotateAround(null, [2, 0, 0], "y", 1), null);
});

test("scale around the cursor: the cursor stays, the rest grows from it", () => {
  const c = createCursor([1, 0, 0])!;
  near(scaleAround(c, [2, 0, 0], 2), [3, 0, 0]);
  near(scaleAround(c, [1, 0, 0], 2), [1, 0, 0]);
  near(scaleAround(c, [0, 0, 0], 0.5), [0.5, 0, 0]);
  assert.equal(scaleAround(c, [2, 0, 0], 0), null);
  assert.equal(scaleAround(c, [2, 0, 0], -1), null);
  assert.equal(scaleAround(c, [2, 0, 0], Infinity), null);
  assert.equal(scaleAround(c, [2, 0, NaN], 2), null);
  const input = new Float32Array([2, 0, 0]);
  scaleAround(c, input, 2);
  assert.deepEqual(Array.from(input), [2, 0, 0]);
});

test("JSON: round trip, and bad values refused not guessed", () => {
  const c = createCursor([1.5, -2, 3])!;
  const json = cursorToJSON(c)!;
  assert.deepEqual(json, { position: [1.5, -2, 3] });
  assert.deepEqual(cursorFromJSON(JSON.parse(JSON.stringify(json))), c);
  assert.deepEqual(cursorFromJSON({ position: [0, 0, 0] }), { position: [0, 0, 0] });
  assert.equal(cursorFromJSON(null), null);
  assert.equal(cursorFromJSON("x"), null);
  assert.equal(cursorFromJSON([1, 2, 3]), null);
  assert.equal(cursorFromJSON({}), null);
  assert.equal(cursorFromJSON({ position: [1, 2] }), null);
  assert.equal(cursorFromJSON({ position: [1, 2, 3, 4] }), null);
  assert.equal(cursorFromJSON({ position: [1, NaN, 3] }), null);
  assert.equal(cursorFromJSON({ position: [1, Infinity, 3] }), null);
  assert.equal(cursorFromJSON({ position: "1,2,3" }), null);
  assert.equal(cursorToJSON({ position: [1, 2] }), null);
  assert.equal(cursorToJSON(null), null);
  // the saved copy is independent of the cursor
  json.position[0] = 99;
  assert.equal(c.position[0], 1.5);
});
