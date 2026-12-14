// @ts-check
import { describe, it } from "node:test";
import assert from "node:assert/strict";

// Minimal canvas stub for Node (no DOM). The store only needs width/height,
// getContext("2d") returning getImageData/createImageData/putImageData/clearRect,
// and Uint8Array-backed ImageData.
class FakeImageData {
	constructor(w, h) {
		this.width = w;
		this.height = h;
		this.data = new Uint8Array(w * h * 4);
	}
}

function makeCanvas(w, h, fill) {
	const data = new Uint8Array(w * h * 4);
	if (fill) {
		for (let i = 0; i < data.length; i++) data[i] = fill(i);
	}
	return {
		width: w,
		height: h,
		getContext() {
			return {
				getImageData(x, y, tw, th) {
					const id = new FakeImageData(tw, th);
					for (let r = 0; r < th; r++) {
						for (let c = 0; c < tw; c++) {
							const src = ((y + r) * w + (x + c)) * 4;
							const dst = (r * tw + c) * 4;
							id.data[dst] = data[src];
							id.data[dst + 1] = data[src + 1];
							id.data[dst + 2] = data[src + 2];
							id.data[dst + 3] = data[src + 3];
						}
					}
					return id;
				},
				createImageData(tw, th) {
					return new FakeImageData(tw, th);
				},
				putImageData(id, x, y) {
					for (let r = 0; r < id.height; r++) {
						for (let c = 0; c < id.width; c++) {
							const src = (r * id.width + c) * 4;
							const dst = ((y + r) * w + (x + c)) * 4;
							data[dst] = id.data[src];
							data[dst + 1] = id.data[src + 1];
							data[dst + 2] = id.data[src + 2];
							data[dst + 3] = id.data[src + 3];
						}
					}
				},
				clearRect() {},
			};
		},
		_data: data,
	};
}

// Dynamic import so the test file can live next to the source without
// touching the editor bundle. The module is plain ESM with no DOM imports.
const { TileStore } = await import("./tile-store.js");

describe("TileStore", () => {
	it("capture → restore round-trips pixel data", () => {
		const canvas = makeCanvas(200, 150, (i) => i % 251);
		const state = TileStore.capture(canvas);
		const out = makeCanvas(1, 1, () => 0);
		TileStore.restore(state, out);
		assert.equal(out.width, 200);
		assert.equal(out.height, 150);
		const a = canvas._data;
		const b = out._data;
		assert.equal(a.length, b.length);
		for (let i = 0; i < a.length; i++) assert.equal(a[i], b[i], `byte ${i}`);
		TileStore.release(state);
	});

	it("shares identical tiles across states (CoW)", () => {
		const a = makeCanvas(128, 128, () => 42);
		const sa = TileStore.capture(a);
		const sb = TileStore.capture(a); // same content → same tiles
		assert.equal(sa.keys.length, sb.keys.length);
		for (let i = 0; i < sa.keys.length; i++) assert.equal(sa.keys[i], sb.keys[i]);
		// Pool should hold each unique tile once.
		assert.equal(TileStore._pool.map.size, sa.keys.length);
		TileStore.release(sa);
		// After releasing one copy, tiles still alive because sb holds refs.
		assert.equal(TileStore._pool.map.size, sb.keys.length);
		TileStore.release(sb);
		assert.equal(TileStore._pool.map.size, 0);
	});

	it("memoryBytes stays bounded across 30 mostly-identical states", () => {
		// 512×512 canvas = 64 tiles. Full snapshot would be 1 MB per state.
		// With CoW, changing one tile per state should keep unique tiles
		// near 64 + 30, not 64 × 30.
		const W = 512, H = 512;
		const base = makeCanvas(W, H, () => 7);
		const states = [];
		for (let i = 0; i < 30; i++) {
			// Mutate one tile's worth of pixels so each state differs by ~1 tile.
			const ctx = base.getContext("2d");
			const id = ctx.getImageData(0, 0, 64, 64);
			const v = (i * 13) % 256;
			for (let k = 0; k < id.data.length; k++) id.data[k] = v;
			ctx.putImageData(id, 0, 0);
			states.push(TileStore.capture(base));
		}
		const bytes = TileStore.memoryBytes(states);
		const fullSnapshotBytes = W * H * 4 * 30; // 30 MB
		// Allow generous headroom but require at least 5× saving.
		assert.ok(
			bytes < fullSnapshotBytes / 5,
			`expected < ${fullSnapshotBytes / 5} bytes, got ${bytes}`,
		);
		// Sanity floor: must hold at least the unique tiles we wrote.
		assert.ok(bytes >= 64 * 64 * 4 * 30, `too small: ${bytes}`);
		for (const s of states) TileStore.release(s);
		assert.equal(TileStore._pool.map.size, 0);
	});

	it("handles non-tile-aligned canvas sizes", () => {
		const c = makeCanvas(70, 50, (i) => (i * 3) % 256);
		const s = TileStore.capture(c);
		assert.equal(s.cols, Math.ceil(70 / TileStore.TILE));
		assert.equal(s.rows, Math.ceil(50 / TileStore.TILE));
		const out = makeCanvas(1, 1, () => 0);
		TileStore.restore(s, out);
		assert.equal(out.width, 70);
		assert.equal(out.height, 50);
		for (let i = 0; i < c._data.length; i++) assert.equal(c._data[i], out._data[i]);
		TileStore.release(s);
	});
});