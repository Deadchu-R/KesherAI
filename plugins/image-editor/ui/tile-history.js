const TILE_SIZE = 64;

/**
 * Captures an RGBA raster as 64-pixel tiles. Equal tiles share the previous state's bytes.
 * @param {Pick<CanvasRenderingContext2D, "canvas" | "getImageData">} ctx raster to capture
 * @param {{ width: number, height: number, tiles: Map<number, Uint32Array> }} [previous] nearby state of the same raster
 */
export function captureTiles(ctx, previous) {
  const { width, height } = ctx.canvas;
  const priorTiles = previous?.width === width && previous.height === height ? previous.tiles : undefined;
  const tiles = new Map();
  let index = 0;
  for (let y = 0; y < height; y += TILE_SIZE) {
    const h = Math.min(TILE_SIZE, height - y);
    // Read a strip at a time to keep the temporary readback smaller than a full layer.
    const { data } = ctx.getImageData(0, y, width, h);
    const pixels = new Uint32Array(data.buffer, data.byteOffset, data.length / 4);
    for (let x = 0; x < width; x += TILE_SIZE, index++) {
      const w = Math.min(TILE_SIZE, width - x);
      const prior = priorTiles?.get(index);
      if (tileMatches(pixels, x, width, w, h, prior)) {
        if (prior) tiles.set(index, prior);
        continue;
      }
      // An absent tile represents an all-zero tile, including after a clear.
      if (prior && tileMatches(pixels, x, width, w, h)) continue;
      const tile = new Uint32Array(w * h);
      for (let row = 0; row < h; row++) {
        const start = x + row * width;
        tile.set(pixels.subarray(start, start + w), row * w);
      }
      tiles.set(index, tile);
    }
  }
  return { width, height, tiles };
}

function tileMatches(pixels, offset, stride, w, h, tile) {
  let i = 0;
  for (let row = 0; row < h; row++) {
    const start = offset + row * stride;
    for (let col = 0; col < w; col++, i++) {
      if (pixels[start + col] !== (tile ? tile[i] : 0)) return false;
    }
  }
  return true;
}

/**
 * Writes stored tiles to a fresh, transparent canvas of the snapshot's dimensions.
 * @param {CanvasRenderingContext2D} ctx context of the fresh canvas
 * @param {ReturnType<typeof captureTiles>} snapshot raster to restore
 */
export function restoreTiles(ctx, { width, height, tiles }) {
  const columns = Math.ceil(width / TILE_SIZE);
  for (const [index, tile] of tiles) {
    const x = (index % columns) * TILE_SIZE;
    const y = Math.floor(index / columns) * TILE_SIZE;
    const image = ctx.createImageData(Math.min(TILE_SIZE, width - x), Math.min(TILE_SIZE, height - y));
    image.data.set(new Uint8ClampedArray(tile.buffer));
    ctx.putImageData(image, x, y);
  }
}
