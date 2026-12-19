import { test } from "node:test";
import assert from "node:assert/strict";
// @ts-expect-error plain browser JS, no types
import { TILE, assembleTiles, captureTiles, tileBytes } from "../../../plugins/image-editor/ui/tile-store.js";

type St = { width: number; height: number; tiles: Uint8ClampedArray[] };

test("tiles round-trip a picture whose size is not a multiple of 64", () => {
  const w = 150, h = 70;
  const d = new Uint8ClampedArray(w * h * 4).map((_, i) => (i * 7) % 256);
  const out = assembleTiles(captureTiles(d, w, h)) as Uint8ClampedArray;
  assert.deepEqual(out, d);
});

test("an unchanged tile is shared with the state before", () => {
  const w = 128, h = 128;
  const d = new Uint8ClampedArray(w * h * 4);
  const a = captureTiles(d, w, h) as St;
  d[0] = 255; // one pixel in the top-left tile
  const b = captureTiles(d, w, h, a) as St;
  assert.notEqual(b.tiles[0], a.tiles[0]);
  for (let i = 1; i < 4; i++) assert.equal(b.tiles[i], a.tiles[i]);
  assert.equal(assembleTiles(a)[0], 0, "the old state keeps its pixel");
  assert.equal(assembleTiles(b)[0], 255);
});

test("a different size is not matched against the old state", () => {
  const a = captureTiles(new Uint8ClampedArray(64 * 64 * 4), 64, 64) as St;
  const b = captureTiles(new Uint8ClampedArray(32 * 32 * 4), 32, 32, a) as St;
  assert.equal(b.tiles.length, 1);
  assert.equal(b.tiles[0]!.length, 32 * 32 * 4);
});

test("30 states of a 2048x2048 picture with a small brush stroke each stay far below full snapshots", () => {
  const w = 2048, h = 2048;
  const d = new Uint8ClampedArray(w * h * 4);
  const states: St[] = [];
  let prev: St | null = null;
  for (let s = 0; s < 30; s++) {
    // a 40x40 stroke at a new place each step: touches at most 4 tiles
    const x0 = (s * 61) % (w - 40), y0 = (s * 97) % (h - 40);
    for (let y = 0; y < 40; y++) for (let x = 0; x < 40; x++) d[((y0 + y) * w + x0 + x) * 4] = s + 1;
    prev = captureTiles(d, w, h, prev) as St;
    states.push(prev);
  }
  const full = 30 * w * h * 4; // 503 MB as full snapshots
  const used = tileBytes(states) as number;
  assert.ok(used < w * h * 4 + 30 * 4 * TILE * TILE * 4, `used ${used}`);
  assert.ok(used < full / 20, `${used} vs ${full}`);
});
