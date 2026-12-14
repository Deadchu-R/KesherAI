// @ts-check
/**
 * Copy-on-write tile store for picture undo history.
 * Replaces full-canvas snapshots with shared 64×64 RGBA tiles so that
 * unchanged regions between states cost only a reference, not memory.
 *
 * Public API (kept tiny on purpose):
 *   TileStore.capture(canvas)        → State
 *   TileStore.restore(state, canvas) → void
 *   TileStore.memoryBytes(states)    → number  (approx live heap)
 *
 * Tiles are keyed by content hash (FNV-1a over RGBA bytes). Two canvases
 * that share an identical 64×64 block share the same Uint8Array. A state
 * is just an array of tile keys plus width/height; the tile pool lives
 * on the store singleton and is reference-counted so unused tiles drop.
 */

const TILE = 64; // px per side — matches research X-4
const BPP = 4; // RGBA
const TILE_BYTES = TILE * TILE * BPP;

/** FNV-1a 32-bit, returned as unsigned 32-bit integer. */
function fnv1a(bytes) {
	let h = 0x811c9dc5 >>> 0;
	for (let i = 0; i < bytes.length; i++) {
		h ^= bytes[i];
		h = Math.imul(h, 0x01000193) >>> 0;
	}
	return h;
}

class TilePool {
	constructor() {
		/** @type {Map<number, { buf: Uint8Array, refs: number }>} */
		this.map = new Map();
	}

	/** Return a shared buffer for these bytes; caller must release(). */
	acquire(bytes) {
		const key = fnv1a(bytes);
		let entry = this.map.get(key);
		if (!entry || !byteEqual(entry.buf, bytes)) {
			// Collision or first insert: copy bytes into a fresh buffer.
			const copy = new Uint8Array(TILE_BYTES);
			copy.set(bytes);
			entry = { buf: copy, refs: 0 };
			this.map.set(key, entry);
		}
		entry.refs++;
		return { key, buf: entry.buf };
	}

	release(key) {
		const entry = this.map.get(key);
		if (!entry) return;
		entry.refs--;
		if (entry.refs <= 0) this.map.delete(key);
	}

	/** Approximate live heap used by unique tiles. */
	bytes() {
		let n = 0;
		for (const e of this.map.values()) n += e.buf.byteLength;
		return n;
	}
}

function byteEqual(a, b) {
	if (a.length !== b.length) return false;
	for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) return false;
	return true;
}

const pool = new TilePool();

/**
 * @typedef {{ w: number, h: number, cols: number, rows: number, keys: number[] }} State
 */

/** Capture a canvas into a CoW state. */
function capture(/** @type {HTMLCanvasElement | OffscreenCanvas} */ canvas) {
	const w = canvas.width;
	const h = canvas.height;
	const cols = Math.ceil(w / TILE);
	const rows = Math.ceil(h / TILE);
	const ctx = /** @type {CanvasRenderingContext2D} */ (canvas.getContext("2d"));
	const keys = new Array(cols * rows);
	const tmp = new Uint8Array(TILE_BYTES);

	for (let y = 0; y < rows; y++) {
		for (let x = 0; x < cols; x++) {
			const tw = Math.min(TILE, w - x * TILE);
			const th = Math.min(TILE, h - y * TILE);
			const id = ctx.getImageData(x * TILE, y * TILE, tw, th);
			tmp.fill(0);
			// Copy row-by-row when the tile is narrower than TILE.
			if (tw === TILE && th === TILE) {
				tmp.set(id.data);
			} else {
				for (let r = 0; r < th; r++) {
					const srcOff = r * tw * BPP;
					const dstOff = r * TILE * BPP;
					for (let c = 0; c < tw * BPP; c++) tmp[dstOff + c] = id.data[srcOff + c];
				}
			}
			keys[y * cols + x] = pool.acquire(tmp).key;
		}
	}
	return { w, h, cols, rows, keys };
}

/** Paint a captured state back onto a canvas (resizes it to match). */
function restore(/** @type {State} */ state, /** @type {HTMLCanvasElement | OffscreenCanvas} */ canvas) {
	canvas.width = state.w;
	canvas.height = state.h;
	const ctx = /** @type {CanvasRenderingContext2D} */ (canvas.getContext("2d"));
	ctx.clearRect(0, 0, state.w, state.h);
	for (let y = 0; y < state.rows; y++) {
		for (let x = 0; x < state.cols; x++) {
			const key = state.keys[y * state.cols + x];
			const entry = pool.map.get(key);
			if (!entry) continue; // should never happen while state is alive
			const tw = Math.min(TILE, state.w - x * TILE);
			const th = Math.min(TILE, state.h - y * TILE);
			const id = ctx.createImageData(tw, th);
			for (let r = 0; r < th; r++) {
				const srcOff = r * TILE * BPP;
				const dstOff = r * tw * BPP;
				for (let c = 0; c < tw * BPP; c++) id.data[dstOff + c] = entry.buf[srcOff + c];
			}
			ctx.putImageData(id, x * TILE, y * TILE);
		}
	}
}

/** Drop every tile key in a state (call when the state leaves undo/redo stacks). */
function release(/** @type {State} */ state) {
	for (const k of state.keys) pool.release(k);
}

/** Approximate live heap for a list of states (unique tiles only). */
function memoryBytes(/** @type {State[]} */ _states) {
	return pool.bytes();
}

export const TileStore = { TILE, capture, restore, release, memoryBytes, _pool: pool };