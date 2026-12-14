// Tests for the copy-on-write tile store (node:test, no browser needed).
// Run: node --test plugins/image-editor/ui/tile-store.test.js
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { TileStore, TileLayer, TILE_SIZE } from "./tile-store.js";

// Minimal ImageData / canvas stub for Node (no DOM).
class StubImageData {
  constructor(dataOrW, wOrH, h) {
    if (typeof dataOrW === "number") {
      this.width = dataOrW;
      this.height = wOrH;
      this.data = new Uint8ClampedArray(this.width * this.height * 4);
    } else {
      this.data = dataOrW;
      this.width = wOrH;
      this.height = h;
    }
  }
}
globalThis.ImageData = StubImageData;

/** Build a fake canvas whose getImageData returns a controlled pattern. */
function fakeCanvas(w, h, fill) {
  const data = new Uint8ClampedArray(w * h * 4);
  if (fill) fill(data, w, h);
  return {
    width: w,
    height: h,
    getContext() {
      return {
        getImageData(x, y, tw, th) {
          const out = new Uint8ClampedArray(tw * th * 4);
          for (let py = 0; py < th; py++) {
            for (let px = 0; px < tw; px++) {
              const si = ((y + py) * w + (x + px)) * 4;
              const di = (py * tw + px) * 4;
              out[di] = data[si];
              out[di + 1] = data[si + 1];
              out[di + 2] = data[si + 2];
              out[di + 3] = data[si + 3];
            }
          }
          return new StubImageData(out, tw, th);
        },
        clearRect() {},
        putImageData() {},
      };
    },
  };
}

describe("TileStore", () => {
  it("skips fully transparent tiles (sparse)", () => {
    const store = new TileStore(64);
    const canvas = fakeCanvas(128, 128, () => {}); // all zeros
    const layer = store.capture(canvas);
    assert.equal(layer.size, 0, "empty canvas should produce no tiles");
  });

  it("captures only non-empty tiles", () => {
    const store = new TileStore(64);
    // Paint one pixel in the top-left tile only.
    const canvas = fakeCanvas(128, 128, (d) => {
      d[3] = 255; // alpha of pixel (0,0)
    });
    const layer = store.capture(canvas);
    assert.equal(layer.size, 1, "only the touched tile should be stored");
    assert.ok(layer.get(0, 0), "tile (0,0) must exist");
    assert.equal(layer.get(1, 0), undefined, "untouched tile (1,0) must be absent");
  });

  it("restores tiles back onto a canvas-sized buffer", () => {
    const store = new TileStore(64);
    const canvas = fakeCanvas(128, 64, (d, w) => {
      // Fill the right half (tile tx=1) with opaque red.
      for (let y = 0; y < 64; y++) {
        for (let x = 64; x < w; x++) {
          const i = (y * w + x) * 4;
          d[i] = 255; d[i + 3] = 255;
        }
      }
    });
    const layer = store.capture(canvas);
    assert.equal(layer.size, 1);

    const puts = [];
    const target = {
      width: 0, height: 0,
      getContext() {
        return {
          clearRect() {},
          putImageData(id, x, y) { puts.push({ x, y, w: id.width, h: id.height }); },
        };
      },
    };
    store.restore(layer, target);
    assert.equal(target.width, 128);
    assert.equal(target.height, 64);
    assert.equal(puts.length, 1);
    assert.equal(puts[0].x, 64);
    assert.equal(puts[0].y, 0);
  });

  it("CoW set shares unchanged tiles by reference", () => {
    const a = new TileLayer(128, 128);
    const tile = { data: new Uint8ClampedArray(64 * 64 * 4), width: 64, height: 64 };
    const b = a.set(0, 0, tile);
    const c = b.set(1, 0, tile);
    // b and c share tile (0,0) by reference.
    assert.strictEqual(b.get(0, 0), c.get(0, 0));
    // Original a is untouched.
    assert.equal(a.size, 0);
    assert.equal(b.size, 1);
    assert.equal(c.size, 2);
  });

  it("diff reports only changed tiles", () => {
    const store = new TileStore(64);
    const t1 = { data: new Uint8ClampedArray(64 * 64 * 4), width: 64, height: 64 };
    const t2 = { data: new Uint8ClampedArray(64 * 64 * 4), width: 64, height: 64 };
    const before = new TileLayer(128, 64).set(0, 0, t1).set(1, 0, t2);
    const after = new TileLayer(128, 64).set(0, 0, t1); // tile (1,0) removed
    const d = store.diff(before, after);
    assert.equal(d.size, 1);
    assert.equal(d.has("1,0"), true);
    assert.equal(d.get("1,0"), undefined); // removed
  });

  it("memory: 30 states on 1024x1024 with small edits stay sparse", () => {
    const store = new TileStore(TILE_SIZE);
    const size = 1024;
    // Each state paints one new 64px tile; after 30 states we have 30 unique tiles total.
    let layer = new TileLayer(size, size);
    const states = [];
    for (let i = 0; i < 30; i++) {
      const tx = i % store.cols(size);
      const ty = Math.floor(i / store.cols(size));
      const tile = { data: new Uint8ClampedArray(64 * 64 * 4).fill(i & 255), width: 64, height: 64 };
      layer = layer.set(tx, ty, tile);
      states.push(layer);
    }
    // Total unique tiles across all states == 30 (each set adds one, never overwrites here).
    const unique = new Set();
    for (const s of states) for (const t of s.tiles.values()) unique.add(t);
    assert.equal(unique.size, 30, "CoW must share tiles: 30 states → 30 unique tiles");
    // Bytes: 30 tiles × 64×64×4 = 480 KB, far below the 1.2 GB full-snapshot baseline.
    const bytes = unique.size * 64 * 64 * 4;
    assert.ok(bytes < 1_000_000, `expected <1 MB, got ${bytes}`);
  });
});