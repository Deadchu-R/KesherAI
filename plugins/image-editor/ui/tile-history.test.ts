import assert from "node:assert/strict";
import { test } from "node:test";
// @ts-expect-error The editor serves plain browser JS without TypeScript declarations.
import { captureTiles, paintTiles } from "./tile-history.js";

function raster(width: number, height: number) {
  const data = new Uint8ClampedArray(width * height * 4);
  return {
    canvas: { width, height },
    data,
    getImageData: () => ({ data: data.slice() }),
    createImageData: (w: number, h: number) => ({ width: w, height: h, data: new Uint8ClampedArray(w * h * 4) }),
    putImageData(tile: { width: number; height: number; data: Uint8ClampedArray }, x: number, y: number) {
      for (let row = 0; row < tile.height; row++) {
        const start = row * tile.width * 4;
        data.set(tile.data.subarray(start, start + tile.width * 4), ((y + row) * width + x) * 4);
      }
    },
  };
}

test("30 states of ten 1024 px layers retain only the base tiles and one tile per local edit", () => {
  const size = 1024;
  const layers = Array.from({ length: 10 }, () => raster(size, size));
  for (const layer of layers) layer.data.fill(255);
  const states: ReturnType<typeof captureTiles>[][] = [];
  for (let step = 0; step < 30; step++) {
    layers[0]!.data[0] = step;
    states.push(layers.map((layer, i) => captureTiles(layer, states.at(-1)?.[i])));
  }

  const buffers = new Set<ArrayBufferLike>();
  for (const state of states) {
    for (const layer of state) {
      for (const tile of layer.tiles) if (tile) buffers.add(tile.data.buffer);
    }
  }
  const baseBytes = 10 * size * size * 4;
  const retainedBytes = [...buffers].reduce((sum, buffer) => sum + buffer.byteLength, 0);
  assert.equal(retainedBytes, baseBytes + 29 * 64 * 64 * 4);
  assert.ok(retainedBytes < (30 * baseBytes) / 25);

  const restored = raster(size, size);
  for (const step of [29, 0, 15, 29]) {
    paintTiles(restored, states[step]![0]);
    assert.equal(restored.data[0], step);
    assert.equal(restored.data.at(-1), 255);
  }
});

test("edge tiles, transparent clears and resized captures restore independently", () => {
  const source = raster(65, 67);
  source.data.set([0, 0, 0, 63], (65 * 67 - 1) * 4);
  const original = source.data.slice();
  const painted = captureTiles(source);
  assert.equal(painted.tiles.filter(Boolean).length, 1);
  assert.equal(painted.tiles[3].data.byteLength, 1 * 3 * 4);
  assert.equal(captureTiles(source, painted), painted);

  source.data.fill(0);
  const cleared = captureTiles(source, painted);
  assert.equal(cleared.tiles.filter(Boolean).length, 0);
  const restored = raster(painted.width, painted.height);
  paintTiles(restored, painted);
  assert.deepEqual(restored.data, original);
  restored.data.fill(0);
  paintTiles(restored, cleared);
  assert.deepEqual(restored.data, source.data);

  const resized = raster(67, 65);
  resized.data.set([255, 0, 0, 127], (67 * 65 - 1) * 4);
  const afterResize = captureTiles(resized, painted);
  const restoredResize = raster(afterResize.width, afterResize.height);
  paintTiles(restoredResize, afterResize);
  assert.deepEqual(restoredResize.data, resized.data);
});
