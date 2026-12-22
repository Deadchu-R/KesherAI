const TILE_SIZE = 64;

/** Capture a canvas, sharing unchanged tiles with the previous capture of this canvas when supplied. */
export function captureTiles(ctx, previous) {
  const { width, height } = ctx.canvas;
  if (previous?.width !== width || previous?.height !== height) previous = undefined;
  const tiles = [];
  if (!width || !height) return { width, height, tiles };

  // Read once per canvas. Only the changed tiles get buffers that outlive this capture.
  const { data } = ctx.getImageData(0, 0, width, height);
  const pixels = new Uint32Array(data.buffer, data.byteOffset, data.byteLength / 4);
  let unchanged = !!previous;
  for (let y = 0; y < height; y += TILE_SIZE) {
    const h = Math.min(TILE_SIZE, height - y);
    for (let x = 0; x < width; x += TILE_SIZE) {
      const w = Math.min(TILE_SIZE, width - x);
      const old = previous?.tiles[tiles.length];
      const oldPixels = old && new Uint32Array(old.data.buffer, old.data.byteOffset, w * h);
      let same = true;
      let empty = true;
      for (let row = 0; row < h && (same || empty); row++) {
        const start = (y + row) * width + x;
        for (let col = 0; col < w; col++) {
          const pixel = pixels[start + col];
          if (pixel !== 0) empty = false;
          if (pixel !== (oldPixels?.[row * w + col] ?? 0)) same = false;
        }
      }
      if (same) {
        tiles.push(old);
        continue;
      }
      unchanged = false;
      if (empty) {
        tiles.push(undefined);
        continue;
      }
      const tile = ctx.createImageData(w, h);
      for (let row = 0; row < h; row++) {
        const start = ((y + row) * width + x) * 4;
        tile.data.set(data.subarray(start, start + w * 4), row * w * 4);
      }
      tiles.push(tile);
    }
  }
  return unchanged ? previous : { width, height, tiles };
}

/** Paint a capture into a new, transparent canvas context with the capture's dimensions. */
export function paintTiles(ctx, { width, tiles }) {
  const cols = Math.ceil(width / TILE_SIZE);
  tiles.forEach((tile, i) => {
    if (tile) ctx.putImageData(tile, (i % cols) * TILE_SIZE, Math.floor(i / cols) * TILE_SIZE);
  });
}
