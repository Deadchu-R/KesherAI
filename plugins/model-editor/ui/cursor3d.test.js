import { test } from "node:test";
import assert from "node:assert/strict";
import { cleanCursor, cursorFromJson, cursorToJson, longPress, placeAt, resetCursor, selectionCenter, snapToVertex } from "./cursor3d.js";
import { originPoint, cleanPickMode } from "./origin.js";

const CUBE = [0, 0, 0, 1, 0, 0, 1, 1, 0, 0, 1, 0, 0, 0, 1, 1, 0, 1, 1, 1, 1, 0, 1, 1];

test("the cursor is placed on a hit, kept when the hit is bad, and reset to the world origin", () => {
  assert.deepEqual(placeAt([0, 0, 0], [1, 2, 3]), [1, 2, 3]);
  assert.deepEqual(placeAt([4, 5, 6], [NaN, 0, 0]), [4, 5, 6]);
  assert.deepEqual(placeAt(null, null), [0, 0, 0]);
  assert.deepEqual(resetCursor(), [0, 0, 0]);
  assert.notEqual(resetCursor(), resetCursor());
  assert.equal(cleanCursor([1, 2]), null);
  assert.equal(cleanCursor([1, 2, "3"]), null);
});

test("snap to the nearest corner and to the selection's center", () => {
  assert.deepEqual(snapToVertex(CUBE, [0.9, 0.9, 0.1]), [1, 1, 0]);
  assert.equal(snapToVertex([], [0, 0, 0]), null);
  assert.equal(snapToVertex(CUBE, [0, 0]), null);
  assert.deepEqual(selectionCenter(CUBE), [0.5, 0.5, 0.5]);
  assert.equal(selectionCenter([]), null);
  assert.equal(selectionCenter([0, 0, NaN]), null);
});

test("the cursor is kept in the project file and comes back; home keeps nothing", () => {
  assert.equal(cursorToJson([0, 0, 0]), null);
  const c = cursorToJson([1, 0, -2]);
  assert.deepEqual(cursorFromJson({ cursor3d: c }), [1, 0, -2]);
  assert.deepEqual(cursorFromJson({}), [0, 0, 0]);
  assert.deepEqual(cursorFromJson({ cursor3d: "x" }), [0, 0, 0]);
});

test("a long-press fires once, and not after a drag or a lifted finger", () => {
  const p = longPress({ ms: 500, slop: 10 });
  p.down(100, 100, 0);
  assert.equal(p.due(400), false);
  assert.equal(p.due(500), true);
  assert.equal(p.due(900), false);
  p.down(100, 100, 0); p.move(130, 100);
  assert.equal(p.due(1000), false);
  p.down(100, 100, 0); p.up();
  assert.equal(p.due(1000), false);
  p.down(1, 2, 0); p.cancel();
  assert.equal(p.due(1000), false);
});

test("origin mode cursor goes to the cursor and needs a real one", () => {
  assert.equal(cleanPickMode("cursor"), "cursor");
  assert.deepEqual(originPoint(CUBE, "cursor", { cursor: [0.25, 0.5, 0.75] }), [0.25, 0.5, 0.75]);
  assert.equal(originPoint(CUBE, "cursor"), null);
  assert.equal(originPoint(CUBE, "cursor", { cursor: [0, 0, NaN] }), null);
});
