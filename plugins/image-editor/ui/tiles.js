// Tile splitting for the picture editor's live view: a large picture is drawn tile by tile, so a change only redraws
// the tiles it touches instead of the whole picture. Pure maths, no DOM: the editor turns a tile into a canvas rect and
// draws it, and this file only says which tiles exist, which ones a change touches and which ones are on screen.
// A tile is { col, row, x, y, w, h }: x, y is its top-left corner in picture pixels, w and h its size (smaller at the
// picture's edges, so the tiles cover the picture exactly, with no gaps and no overlaps).

/** The tile size the live view uses when the caller does not say one. */
export const DEFAULT_TILE_SIZE = 256;

/**
 * Splits a picture of `w` x `h` pixels into tiles of at most `tileSize` on a side. The last column and row are smaller
 * when the size does not divide evenly, so every pixel belongs to exactly one tile.
 *
 * @param w - Picture width in pixels (a positive whole number).
 * @param h - Picture height in pixels (a positive whole number).
 * @param tileSize - The tile side in pixels (a positive whole number).
 * @returns The tiles, row by row from the top-left.
 */
export function tileGrid(w, h, tileSize) {
  checkSize(w, h, tileSize);
  const cols = Math.ceil(w / tileSize);
  const rows = Math.ceil(h / tileSize);
  const tiles = [];
  for (let row = 0; row < rows; row++) {
    for (let col = 0; col < cols; col++) {
      const x = col * tileSize;
      const y = row * tileSize;
      tiles.push({ col, row, x, y, w: Math.min(tileSize, w - x), h: Math.min(tileSize, h - y) });
    }
  }
  return tiles;
}

/**
 * The tiles a changed rectangle touches. The rectangle is grown by `margin` pixels on every side first (an effect that
 * reads neighbours, like a blur of radius `margin`, changes pixels that far outside the change), then clamped to the
 * picture, so a tile is never outside it. An empty rectangle (no width or height) or one fully outside the picture
 * touches nothing.
 *
 * @param w - Picture width in pixels (a positive whole number).
 * @param h - Picture height in pixels (a positive whole number).
 * @param tileSize - The tile side in pixels (a positive whole number).
 * @param rect - The changed rectangle in picture pixels: `{ x, y, w, h }` (x, y its top-left corner).
 * @param margin - Extra pixels on every side (a whole number, 0 by default).
 * @returns The touched tiles, row by row from the top-left.
 */
export function tilesForRect(w, h, tileSize, rect, margin = 0) {
  checkSize(w, h, tileSize);
  if (!rect || typeof rect !== "object") throw new TypeError("tilesForRect: rect is required");
  const { x, y } = rect;
  const rw = Number(rect.w);
  const rh = Number(rect.h);
  if (!Number.isFinite(x) || !Number.isFinite(y) || !Number.isFinite(rw) || !Number.isFinite(rh)) {
    throw new TypeError("tilesForRect: rect x, y, w and h must be finite numbers");
  }
  if (!Number.isInteger(margin) || margin < 0) throw new RangeError("tilesForRect: margin must be a whole number of 0 or more");
  if (rw <= 0 || rh <= 0) return [];
  const x0 = Math.max(0, x - margin);
  const y0 = Math.max(0, y - margin);
  const x1 = Math.min(w, x + rw + margin);
  const y1 = Math.min(h, y + rh + margin);
  if (x1 <= x0 || y1 <= y0) return [];
  const col0 = Math.floor(x0 / tileSize);
  const row0 = Math.floor(y0 / tileSize);
  // The right and bottom edges are exclusive: a rect ending exactly on a tile border does not touch the next tile.
  const col1 = Math.min(Math.ceil(w / tileSize) - 1, Math.floor((x1 - 1e-9) / tileSize));
  const row1 = Math.min(Math.ceil(h / tileSize) - 1, Math.floor((y1 - 1e-9) / tileSize));
  const tiles = [];
  for (let row = row0; row <= row1; row++) {
    for (let col = col0; col <= col1; col++) {
      const tx = col * tileSize;
      const ty = row * tileSize;
      tiles.push({ col, row, x: tx, y: ty, w: Math.min(tileSize, w - tx), h: Math.min(tileSize, h - ty) });
    }
  }
  return tiles;
}

/**
 * The tiles visible for a zoom and a scroll position. `scrollX` and `scrollY` are screen pixels from the picture's
 * top-left corner (negative when the picture is scrolled past its edge); the visible picture rectangle is the scroll
 * divided by the zoom, sized by the viewport divided by the zoom, and the tiles it touches are returned.
 *
 * @param w - Picture width in pixels (a positive whole number).
 * @param h - Picture height in pixels (a positive whole number).
 * @param tileSize - The tile side in pixels (a positive whole number).
 * @param view - `{ zoom, scrollX, scrollY, viewportW, viewportH }`: zoom is screen pixels per picture pixel (a
 *   positive number), the scroll in screen pixels, and the viewport size in screen pixels.
 * @returns The visible tiles, row by row from the top-left; none when the viewport has no size.
 */
export function visibleTiles(w, h, tileSize, view) {
  checkSize(w, h, tileSize);
  if (!view || typeof view !== "object") throw new TypeError("visibleTiles: view is required");
  const { zoom, scrollX, scrollY, viewportW, viewportH } = view;
  if (!Number.isFinite(zoom) || zoom <= 0) throw new RangeError("visibleTiles: zoom must be a positive number");
  if (!Number.isFinite(scrollX) || !Number.isFinite(scrollY)) throw new TypeError("visibleTiles: scrollX and scrollY must be finite numbers");
  if (!Number.isFinite(viewportW) || !Number.isFinite(viewportH) || viewportW < 0 || viewportH < 0) {
    throw new RangeError("visibleTiles: viewportW and viewportH must be numbers of 0 or more");
  }
  if (viewportW === 0 || viewportH === 0) return [];
  return tilesForRect(w, h, tileSize, { x: scrollX / zoom, y: scrollY / zoom, w: viewportW / zoom, h: viewportH / zoom });
}

/**
 * Orders tiles from the centre outwards: the tile whose centre is nearest to (`cx`, `cy`) comes first, then the next
 * nearest, and so on. Ties go by row, then column, so the order is the same every time. The input array is not changed.
 *
 * @param tiles - The tiles to order (each with `x`, `y`, `w`, `h`, `col` and `row`).
 * @param cx - The centre x in picture pixels (a finite number).
 * @param cy - The centre y in picture pixels (a finite number).
 * @returns A new array with the same tiles, nearest to the centre first.
 */
export function orderTiles(tiles, cx, cy) {
  if (!Array.isArray(tiles)) throw new TypeError("orderTiles: tiles must be an array");
  if (!Number.isFinite(cx) || !Number.isFinite(cy)) throw new TypeError("orderTiles: cx and cy must be finite numbers");
  const dist = (t) => {
    const dx = t.x + t.w / 2 - cx;
    const dy = t.y + t.h / 2 - cy;
    return dx * dx + dy * dy;
  };
  return [...tiles].sort((a, b) => dist(a) - dist(b) || a.row - b.row || a.col - b.col);
}

/** @param w - @param h - @param tileSize - */
function checkSize(w, h, tileSize) {
  if (!Number.isInteger(w) || w <= 0 || !Number.isInteger(h) || h <= 0) {
    throw new RangeError("tile size: picture width and height must be positive whole numbers");
  }
  if (!Number.isInteger(tileSize) || tileSize <= 0) throw new RangeError("tile size: tileSize must be a positive whole number");
}
