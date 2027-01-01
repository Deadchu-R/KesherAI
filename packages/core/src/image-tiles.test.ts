import { test } from "node:test";
import assert from "node:assert/strict";
// @ts-expect-error plain browser JS, no types
import { TILE_SIZE, splitIntoTiles, tilesForRect, visibleTiles, orderTilesFromCenter } from "../../../plugins/image-editor/ui/tiles.js";

test("splitIntoTiles: exact multiples give full tiles", () => {
  const tiles = splitIntoTiles(512, 512);
  assert.equal(tiles.length, 4);
  assert.deepEqual(tiles[0], { col: 0, row: 0, x: 0, y: 0, width: 256, height: 256 });
  assert.deepEqual(tiles[1], { col: 1, row: 0, x: 256, y: 0, width: 256, height: 256 });
  assert.deepEqual(tiles[2], { col: 0, row: 1, x: 0, y: 256, width: 256, height: 256 });
  assert.deepEqual(tiles[3], { col: 1, row: 1, x: 256, y: 256, width: 256, height: 256 });
});

test("splitIntoTiles: last row and column are smaller", () => {
  const tiles = splitIntoTiles(600, 300);
  assert.equal(tiles.length, 6); // 3 columns x 2 rows
  assert.deepEqual(tiles[2], { col: 2, row: 0, x: 512, y: 0, width: 88, height: 256 });
  assert.deepEqual(tiles[5], { col: 2, row: 1, x: 512, y: 256, width: 88, height: 44 });
  assert.equal(TILE_SIZE, 256);
});

test("splitIntoTiles: custom size and empty sizes", () => {
  assert.equal(splitIntoTiles(100, 100, 50).length, 4);
  assert.deepEqual(splitIntoTiles(0, 100), []);
  assert.deepEqual(splitIntoTiles(100, 0), []);
  assert.deepEqual(splitIntoTiles(100, 100, 0), []);
});

test("tilesForRect: a rect inside one tile touches only it", () => {
  assert.deepEqual(tilesForRect({ x: 10, y: 10, width: 20, height: 20 }), [{ col: 0, row: 0 }]);
});

test("tilesForRect: a rect crossing edges touches all crossed tiles, row-major", () => {
  assert.deepEqual(tilesForRect({ x: 200, y: 200, width: 200, height: 200 }), [
    { col: 0, row: 0 },
    { col: 1, row: 0 },
    { col: 0, row: 1 },
    { col: 1, row: 1 },
  ]);
});

test("tilesForRect: clamps to the picture edge and empty rects touch nothing", () => {
  assert.deepEqual(tilesForRect({ x: -10, y: -10, width: 20, height: 20 }), [{ col: 0, row: 0 }]);
  assert.deepEqual(tilesForRect({ x: 0, y: 0, width: 0, height: 10 }), []);
  assert.deepEqual(tilesForRect({ x: 0, y: 0, width: 10, height: 0 }), []);
});

test("visibleTiles: zoom 1 shows the viewport's tiles", () => {
  const view = {
    offsetX: 0, offsetY: 0, zoom: 1,
    viewportWidth: 300, viewportHeight: 300,
    imageWidth: 1024, imageHeight: 1024,
  };
  assert.deepEqual(visibleTiles(view), [
    { col: 0, row: 0 },
    { col: 1, row: 0 },
    { col: 0, row: 1 },
    { col: 1, row: 1 },
  ]);
});

test("visibleTiles: zoom 2 shows half the viewport in picture pixels", () => {
  const view = {
    offsetX: 0, offsetY: 0, zoom: 2,
    viewportWidth: 512, viewportHeight: 512,
    imageWidth: 1024, imageHeight: 1024,
  };
  assert.deepEqual(visibleTiles(view), [{ col: 0, row: 0 }]);
});

test("visibleTiles: offset past the far edge clamps to the picture", () => {
  const view = {
    offsetX: 1000, offsetY: 1000, zoom: 1,
    viewportWidth: 300, viewportHeight: 300,
    imageWidth: 1024, imageHeight: 1024,
  };
  assert.deepEqual(visibleTiles(view), [{ col: 3, row: 3 }]);
  assert.deepEqual(visibleTiles({ ...view, offsetX: 2000 }), []);
});

test("orderTilesFromCenter: nearest first, ties keep row-major order", () => {
  const tiles = splitIntoTiles(512, 512);
  const ordered = orderTilesFromCenter(tiles, { x: 256, y: 256 });
  // All four tile centers are the same distance from (256, 256): row-major order stays.
  assert.deepEqual(ordered.map((t) => [t.col, t.row]), [[0, 0], [1, 0], [0, 1], [1, 1]]);
  const near = orderTilesFromCenter(tiles, { x: 10, y: 10 });
  assert.deepEqual(near.map((t) => [t.col, t.row]), [[0, 0], [1, 0], [0, 1], [1, 1]]);
  assert.deepEqual(tiles.map((t) => [t.col, t.row]), [[0, 0], [1, 0], [0, 1], [1, 1]]);
});

test("orderTilesFromCenter: a center in one tile puts that tile first", () => {
  const tiles = splitIntoTiles(768, 256);
  const ordered = orderTilesFromCenter(tiles, { x: 600, y: 100 });
  assert.deepEqual(ordered.map((t) => [t.col, t.row]), [[2, 0], [1, 0], [0, 0]]);
});
