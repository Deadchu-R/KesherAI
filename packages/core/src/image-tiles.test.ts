import { test } from "node:test";
import assert from "node:assert/strict";
// @ts-expect-error plain browser JS, no types
import { DEFAULT_TILE_SIZE, tileGrid, tilesForRect, visibleTiles, orderTiles } from "../../../plugins/image-editor/ui/tiles.js";

test("tileGrid covers the picture exactly: no gaps, no overlaps, edges smaller", () => {
  const tiles = tileGrid(1000, 700, 256);
  assert.equal(tiles.length, 4 * 3); // ceil(1000/256) x ceil(700/256)
  assert.deepEqual(tiles[0], { col: 0, row: 0, x: 0, y: 0, w: 256, h: 256 });
  assert.deepEqual(tiles[3], { col: 3, row: 0, x: 768, y: 0, w: 232, h: 256 }); // right edge is smaller
  assert.deepEqual(tiles.at(-1), { col: 3, row: 2, x: 768, y: 512, w: 232, h: 188 }); // bottom-right corner
  // Every pixel belongs to exactly one tile: count coverage per pixel.
  const seen = new Uint8Array(1000 * 700);
  for (const t of tiles) {
    for (let y = t.y; y < t.y + t.h; y++) {
      for (let x = t.x; x < t.x + t.w; x++) {
        const i = y * 1000 + x;
        assert.equal(seen[i], 0, `pixel ${x},${y} covered twice`);
        seen[i] = 1;
      }
    }
  }
  assert.equal(seen.reduce((a, b) => a + b, 0), 1000 * 700);
});

test("tileGrid: a picture smaller than one tile is a single tile, bad input is refused", () => {
  assert.deepEqual(tileGrid(10, 5, 256), [{ col: 0, row: 0, x: 0, y: 0, w: 10, h: 5 }]);
  assert.equal(DEFAULT_TILE_SIZE, 256);
  assert.throws(() => tileGrid(0, 10, 256), RangeError);
  assert.throws(() => tileGrid(10, -1, 256), RangeError);
  assert.throws(() => tileGrid(10.5, 10, 256), RangeError);
  assert.throws(() => tileGrid(10, 10, 0), RangeError);
  assert.throws(() => tileGrid(10, 10, 1.5), RangeError);
});

test("tilesForRect: only the touched tiles, a border edge does not pull in the next tile", () => {
  const one = tilesForRect(1000, 700, 256, { x: 10, y: 10, w: 100, h: 100 });
  assert.deepEqual(one, [{ col: 0, row: 0, x: 0, y: 0, w: 256, h: 256 }]);
  const two = tilesForRect(1000, 700, 256, { x: 200, y: 10, w: 100, h: 100 }); // crosses x = 256
  assert.deepEqual(two.map((t: { col: number }) => t.col), [0, 1]);
  const edge = tilesForRect(1000, 700, 256, { x: 0, y: 0, w: 256, h: 256 }); // ends exactly on the border
  assert.equal(edge.length, 1);
  const outside = tilesForRect(1000, 700, 256, { x: 2000, y: 0, w: 10, h: 10 });
  assert.deepEqual(outside, []);
});

test("tilesForRect: margin grows the rect for neighbour-reading effects, clamped to the picture", () => {
  const grown = tilesForRect(1000, 700, 256, { x: 10, y: 10, w: 100, h: 100 }, 200); // reaches -190..310 on both axes
  assert.deepEqual(grown.map((t: { col: number; row: number }) => [t.col, t.row]), [[0, 0], [1, 0], [0, 1], [1, 1]]);
  const corner = tilesForRect(1000, 700, 256, { x: 0, y: 0, w: 10, h: 10 }, 300); // margin past the top-left corner
  assert.deepEqual(corner.map((t: { col: number; row: number }) => [t.col, t.row]), [[0, 0], [1, 0], [0, 1], [1, 1]]);
  assert.throws(() => tilesForRect(1000, 700, 256, { x: 0, y: 0, w: 10, h: 10 }, -1), RangeError);
  assert.throws(() => tilesForRect(1000, 700, 256, { x: 0, y: 0, w: 10, h: 10 }, 1.5), RangeError);
  assert.throws(() => tilesForRect(1000, 700, 256, null), TypeError);
});

test("tilesForRect: an empty rectangle touches nothing", () => {
  assert.deepEqual(tilesForRect(1000, 700, 256, { x: 10, y: 10, w: 0, h: 10 }), []);
  assert.deepEqual(tilesForRect(1000, 700, 256, { x: 10, y: 10, w: 10, h: 0 }), []);
  assert.deepEqual(tilesForRect(1000, 700, 256, { x: 10, y: 10, w: -5, h: 10 }), []);
});

test("visibleTiles: zoom and scroll pick the tiles on screen, never outside the picture", () => {
  const all = visibleTiles(1000, 700, 256, { zoom: 1, scrollX: 0, scrollY: 0, viewportW: 1000, viewportH: 700 });
  assert.equal(all.length, 12);
  const half = visibleTiles(1000, 700, 256, { zoom: 1, scrollX: 0, scrollY: 0, viewportW: 500, viewportH: 350 });
  assert.deepEqual(half.map((t: { col: number; row: number }) => [t.col, t.row]), [[0, 0], [1, 0], [0, 1], [1, 1]]);
  // Zoomed in 2x, 513 screen pixels show 256.5 picture pixels: just past the first tile border.
  const zoomed = visibleTiles(1000, 700, 256, { zoom: 2, scrollX: 0, scrollY: 0, viewportW: 513, viewportH: 513 });
  assert.deepEqual(zoomed.map((t: { col: number; row: number }) => [t.col, t.row]), [[0, 0], [1, 0], [0, 1], [1, 1]]);
  // Scrolled past the right edge: only the last column, clamped to the picture.
  const past = visibleTiles(1000, 700, 256, { zoom: 1, scrollX: 900, scrollY: 0, viewportW: 500, viewportH: 256 });
  assert.deepEqual(past.map((t: { col: number; row: number }) => [t.col, t.row]), [[3, 0]]);
  assert.deepEqual(visibleTiles(1000, 700, 256, { zoom: 1, scrollX: 0, scrollY: 0, viewportW: 0, viewportH: 100 }), []);
  assert.throws(() => visibleTiles(1000, 700, 256, { zoom: 0, scrollX: 0, scrollY: 0, viewportW: 10, viewportH: 10 }), RangeError);
  assert.throws(() => visibleTiles(1000, 700, 256, { zoom: 1, scrollX: 0, scrollY: 0, viewportW: -1, viewportH: 10 }), RangeError);
});

test("orderTiles: nearest to the centre first, ties by row then column, input untouched", () => {
  const tiles = tileGrid(1000, 700, 256);
  const ordered = orderTiles(tiles, 500, 350); // the picture's centre
  assert.equal(ordered[0].col, 1); // tile (1,1) centre (384,384) is nearest to (500,350)
  assert.equal(ordered[0].row, 1);
  assert.equal(ordered.at(-1).col, 3); // the farthest corner tile comes last
  assert.equal(ordered.at(-1).row, 2);
  assert.deepEqual(tiles[0], { col: 0, row: 0, x: 0, y: 0, w: 256, h: 256 }); // input not reordered
  const fromCorner = orderTiles(tiles, 0, 0);
  assert.deepEqual(fromCorner[0], { col: 0, row: 0, x: 0, y: 0, w: 256, h: 256 });
  assert.throws(() => orderTiles(tiles, NaN, 0), TypeError);
});
