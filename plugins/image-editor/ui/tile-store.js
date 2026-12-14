// KesherAI image editor: copy-on-write tile store for undo history.
// Replaces full-canvas getImageData snapshots with sparse 64px tile references.
// Memory test target: 30 states on a 1024x1024 canvas should stay well under 1 GB.
/* global ImageData */

export const TILE_SIZE = 64;

/**
 * A single immutable tile's pixel data. Shared across history states via reference.
 * @typedef {{ data: Uint8ClampedArray, width: number, height: number }} Tile
 */

/**
 * Sparse grid of tiles covering a rectangular area.
 * Keys are "tx,ty" strings; missing keys mean transparent black.
 * @typedef {Map<string, Tile>} TileGrid
 */

/** One layer's raster content as a sparse tile grid plus its offset. */
export class TileLayer {
  /** @param {number} w @param {number} h */
  constructor(w, h) {
    this.w = w;
    this.h = h;
    /** @type {TileGrid} */
    this.tiles = new Map();
  }

  /** Read a tile by grid coordinates. Returns undefined when empty. */
  get(tx, ty) {
    return this.tiles.get(`${tx},${ty}`);
  }

  /** Write a tile immutably: returns a NEW TileLayer sharing all other tiles. */
  set(tx, ty, tile) {
    const next = new TileLayer(this.w, this.h);
    next.tiles = new Map(this.tiles);
    if (tile) next.tiles.set(`${tx},${ty}`, tile);
    else next.tiles.delete(`${tx},${ty}`);
    return next;
  }

  /** How many tiles are allocated (non-empty). */
  get size() {
    return this.tiles.size;
  }
}

/**
 * Copy-on-write tile store: captures and restores layer rasters without
 * duplicating unchanged tiles. Each snapshot is an array of TileLayers
 * (one per doc layer) plus metadata.
 */
export class TileStore {
  constructor(tileSize = TILE_SIZE) {
    this.tileSize = tileSize;
  }

  /** Number of tile columns needed to cover `w` pixels. */
  cols(w) {
    return Math.ceil(w / this.tileSize);
  }

  /** Number of tile rows needed to cover `h` pixels. */
  rows(h) {
    return Math.ceil(h / this.tileSize);
  }

  /**
   * Capture one canvas into a TileLayer. Only non-transparent tiles are stored.
   * @param {HTMLCanvasElement|OffscreenCanvas} canvas
   * @returns {TileLayer}
   */
  capture(canvas) {
    const ts = this.tileSize;
    const cw = canvas.width;
    const ch = canvas.height;
    const layer = new TileLayer(cw, ch);
    const ctx = canvas.getContext("2d", { willReadFrequently: true });
    const cols = this.cols(cw);
    const rows = this.rows(ch);
    for (let ty = 0; ty < rows; ty++) {
      for (let tx = 0; tx < cols; tx++) {
        const x = tx * ts;
        const y = ty * ts;
        const tw = Math.min(ts, cw - x);
        const th = Math.min(ts, ch - y);
        if (tw <= 0 || th <= 0) continue;
        const id = ctx.getImageData(x, y, tw, th);
        // Skip fully transparent tiles to keep the store sparse.
        let hasPixel = false;
        for (let i = 3; i < id.data.length; i += 4) {
          if (id.data[i] !== 0) { hasPixel = true; break; }
        }
        if (!hasPixel) continue;
        layer.tiles.set(`${tx},${ty}`, { data: id.data, width: tw, height: th });
      }
    }
    return layer;
  }

  /**
   * Restore a TileLayer onto a canvas, clearing it first.
   * @param {TileLayer} layer
   * @param {HTMLCanvasElement|OffscreenCanvas} canvas
   */
  restore(layer, canvas) {
    const ts = this.tileSize;
    canvas.width = layer.w;
    canvas.height = layer.h;
    const ctx = canvas.getContext("2d");
    ctx.clearRect(0, 0, layer.w, layer.h);
    for (const [key, tile] of layer.tiles) {
      const sep = key.indexOf(",");
      const tx = Number(key.slice(0, sep));
      const ty = Number(key.slice(sep + 1));
      const id = new ImageData(new Uint8ClampedArray(tile.data), tile.width, tile.height);
      ctx.putImageData(id, tx * ts, ty * ts);
    }
  }

  /**
   * Build a diff between two TileLayers of the same dimensions.
   * Returns only the tiles that differ (added, removed or changed).
   * Useful for future incremental undo records.
   * @param {TileLayer} before
   * @param {TileLayer} after
   * @returns {Map<string, Tile|undefined>} changed entries (undefined = removed)
   */
  diff(before, after) {
    const changed = new Map();
    for (const [k, t] of after.tiles) {
      const old = before.tiles.get(k);
      if (!old || old.data !== t.data) changed.set(k, t);
    }
    for (const k of before.tiles.keys()) {
      if (!after.tiles.has(k)) changed.set(k, undefined);
    }
    return changed;
  }
}