import assert from "node:assert/strict";
import test from "node:test";
import { captureTiles, restoreTiles } from "./tile-history.js";

function raster(width: number, height: number, fill = 0) {
  return { width, height, data: new Uint8ClampedArray(width * height * 4).fill(fill) };
}

function capture(image: ReturnType<typeof raster>, previous?: ReturnType<typeof captureTiles>) {
  const ctx = {
    canvas: image,
    getImageData(x: number, y: number, w: number, h: number) {
      assert.equal(x, 0);
      assert.equal(w, image.width);
      assert.ok(h <= 64);
      return { width: w, height: h, data: image.data.slice(y * w * 4, (y + h) * w * 4) };
    },
  };
  return captureTiles(ctx as Parameters<typeof captureTiles>[0], previous);
}

function restored(snapshot: ReturnType<typeof captureTiles>) {
  const image = raster(snapshot.width, snapshot.height);
  const ctx = {
    createImageData: raster,
    putImageData(tile: ReturnType<typeof raster>, x: number, y: number) {
      const stride = tile.width * 4;
      for (let row = 0; row < tile.height; row++) {
        const start = row * stride;
        image.data.set(tile.data.subarray(start, start + stride), ((y + row) * image.width + x) * 4);
      }
    },
  };
  restoreTiles(ctx as Parameters<typeof restoreTiles>[0], snapshot);
  return image;
}

test("30 history states share unchanged tiles across ten 1024 × 1024 layers", () => {
  const images = Array.from({ length: 10 }, (_, i) => raster(1024, 1024, i + 1));
  const states: ReturnType<typeof captureTiles>[][] = [];
  for (let step = 0; step < 30; step++) {
    images[0].data[0] = step + 1;
    const previous = states.at(-1);
    states.push(images.map((image, i) => capture(image, previous?.[i])));
  }

  const unique = new Set(states.flatMap((state) => state.flatMap(({ tiles }) => [...tiles.values()])));
  const retainedBytes = [...unique].reduce((bytes, tile) => bytes + tile.buffer.byteLength, 0);
  assert.equal(retainedBytes, 10 * 1024 * 1024 * 4 + 29 * 64 * 64 * 4);
  for (const [step, state] of states.entries()) {
    const firstTile = state[0].tiles.get(0)!;
    assert.equal(new Uint8ClampedArray(firstTile.buffer)[0], step + 1);
  }
});

test("restores edge tiles, transparent clears, and resized rasters independently", () => {
  const image = raster(65, 67);
  image.data.set([2, 30, 70, 140], 0);
  image.data.set([5, 25, 80, 200], image.data.length - 4);
  const before = capture(image);
  const original = image.data.slice();
  assert.equal(before.tiles.size, 2);

  image.data.fill(0, 0, 4);
  const after = capture(image, before);
  assert.equal(after.tiles.size, 1);
  assert.equal(after.tiles.get(3), before.tiles.get(3));
  assert.deepEqual(restored(after), image);
  assert.deepEqual(restored(before).data, original);

  const smaller = raster(64, 66, 31);
  assert.deepEqual(restored(capture(smaller, after)), smaller);
});
