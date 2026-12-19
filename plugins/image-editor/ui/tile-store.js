// Copy-on-write tile history for the image editor's undo (X-4, research c-01 §2: full snapshots passed 1.2 GB).
// A layer's pixels are cut into 64 px tiles. A new state shares every tile that did not change since the state
// before it (the same Uint8ClampedArray object), so a brush stroke costs a few tiles, not the whole picture.
// Pure logic on plain RGBA byte arrays, so it is tested without a browser (packages/core/src/image-tiles.test.ts).

/** Tile edge in pixels. */
export const TILE = 64;

/** True when two byte arrays hold the same bytes. */
function same(a, b) {
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) return false;
  return true;
}

/**
 * Cuts RGBA pixels into tiles. Tiles equal to the same tile of `prev` are shared with it (no copy).
 * @param {Uint8ClampedArray} data RGBA, width*height*4 bytes
 * @param {number} width
 * @param {number} height
 * @param {{width:number,height:number,tiles:Uint8ClampedArray[]}|null} [prev] the state before (same size, else ignored)
 * @returns {{width:number,height:number,tiles:Uint8ClampedArray[]}}
 */
export function captureTiles(data, width, height, prev = null) {
  const cols = Math.ceil(width / TILE);
  const rows = Math.ceil(height / TILE);
  const usePrev = prev && prev.width === width && prev.height === height && prev.tiles.length === cols * rows;
  const tiles = [];
  for (let ty = 0; ty < rows; ty++) {
    for (let tx = 0; tx < cols; tx++) {
      const x0 = tx * TILE, y0 = ty * TILE;
      const tw = Math.min(TILE, width - x0), th = Math.min(TILE, height - y0);
      const t = new Uint8ClampedArray(tw * th * 4);
      for (let y = 0; y < th; y++) {
        const from = ((y0 + y) * width + x0) * 4;
        t.set(data.subarray(from, from + tw * 4), y * tw * 4);
      }
      const old = usePrev ? prev.tiles[ty * cols + tx] : null;
      tiles.push(old && same(old, t) ? old : t);
    }
  }
  return { width, height, tiles };
}

/**
 * Puts the tiles back together.
 * @param {{width:number,height:number,tiles:Uint8ClampedArray[]}} st
 * @returns {Uint8ClampedArray} RGBA, width*height*4 bytes
 */
export function assembleTiles(st) {
  const { width, height, tiles } = st;
  const cols = Math.ceil(width / TILE);
  const out = new Uint8ClampedArray(width * height * 4);
  tiles.forEach((t, i) => {
    const x0 = (i % cols) * TILE, y0 = Math.floor(i / cols) * TILE;
    const tw = Math.min(TILE, width - x0), th = Math.floor(t.length / 4 / tw);
    for (let y = 0; y < th; y++) out.set(t.subarray(y * tw * 4, (y + 1) * tw * 4), ((y0 + y) * width + x0) * 4);
  });
  return out;
}

/**
 * Bytes held by a set of states, counting a shared tile once.
 * @param {{tiles:Uint8ClampedArray[]}[]} states
 */
export function tileBytes(states) {
  const seen = new Set();
  let n = 0;
  for (const s of states) for (const t of s.tiles) if (!seen.has(t)) { seen.add(t); n += t.length; }
  return n;
}
