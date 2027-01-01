// Tiles for the picture live view: split the picture into fixed-size tiles, find the tiles a
// change touches, find the tiles a view shows, and order them from the view's center outward.
// Pure helpers, no page access, so they are tested on their own (packages/core/src/image-tiles.test.ts).

/** The default tile edge, in picture pixels. */
export const TILE_SIZE = 256;

/**
 * Split a picture into fixed-size tiles, row by row from the top-left. The last column and
 * the last row are smaller when the size is not a multiple of the tile size.
 * @param {number} width picture width in pixels
 * @param {number} height picture height in pixels
 * @param {number} [tileSize] tile edge in pixels (default {@link TILE_SIZE})
 * @returns {{ col: number, row: number, x: number, y: number, width: number, height: number }[]}
 *   one entry per tile, in row-major order; empty when the size or the tile size is not positive
 */
export function splitIntoTiles(width, height, tileSize = TILE_SIZE) {
  const size = Math.floor(tileSize);
  if (!(width > 0) || !(height > 0) || !(size > 0)) return [];
  const tiles = [];
  for (let y = 0, row = 0; y < height; y += size, row++) {
    for (let x = 0, col = 0; x < width; x += size, col++) {
      tiles.push({
        col,
        row,
        x,
        y,
        width: Math.min(size, width - x),
        height: Math.min(size, height - y),
      });
    }
  }
  return tiles;
}

/**
 * The tiles a changed rectangle touches, in row-major order. A rectangle that starts before
 * the picture's edge is clamped to the edge; a rectangle with no area touches nothing.
 * @param {{ x: number, y: number, width: number, height: number }} rect the changed area, in picture pixels
 * @param {number} [tileSize] tile edge in pixels (default {@link TILE_SIZE})
 * @returns {{ col: number, row: number }[]} the touched tiles, top row first, left to right
 */
export function tilesForRect(rect, tileSize = TILE_SIZE) {
  const size = Math.floor(tileSize);
  if (!(size > 0) || !(rect.width > 0) || !(rect.height > 0)) return [];
  const firstCol = Math.max(0, Math.floor(rect.x / size));
  const lastCol = Math.floor((rect.x + rect.width - 1) / size);
  const firstRow = Math.max(0, Math.floor(rect.y / size));
  const lastRow = Math.floor((rect.y + rect.height - 1) / size);
  const tiles = [];
  for (let row = firstRow; row <= lastRow; row++) {
    for (let col = firstCol; col <= lastCol; col++) {
      tiles.push({ col, row });
    }
  }
  return tiles;
}

/**
 * The tiles visible in a view: the viewport's rectangle in picture pixels, clamped to the
 * picture. The offset is the picture point shown at the viewport's top-left corner, and the
 * zoom scales the viewport (a zoom of 2 shows half its width and height in picture pixels).
 * @param {{ offsetX: number, offsetY: number, zoom: number, viewportWidth: number,
 *   viewportHeight: number, imageWidth: number, imageHeight: number, tileSize?: number }} view
 * @returns {{ col: number, row: number }[]} the visible tiles, top row first, left to right
 */
export function visibleTiles(view) {
  const size = Math.floor(view.tileSize ?? TILE_SIZE);
  const zoom = view.zoom > 0 ? view.zoom : 1;
  if (!(size > 0) || !(view.viewportWidth > 0) || !(view.viewportHeight > 0)) return [];
  if (!(view.imageWidth > 0) || !(view.imageHeight > 0)) return [];
  const rect = {
    x: Math.max(0, view.offsetX),
    y: Math.max(0, view.offsetY),
    width: view.viewportWidth / zoom,
    height: view.viewportHeight / zoom,
  };
  // The view may run past the picture's far edge; only tiles inside the picture count.
  rect.width = Math.min(rect.width, view.imageWidth - rect.x);
  rect.height = Math.min(rect.height, view.imageHeight - rect.y);
  if (!(rect.width > 0) || !(rect.height > 0)) return [];
  return tilesForRect(rect, size);
}

/**
 * Order tiles from the view's center outward, so the nearest tile redraws first. Tiles are
 * compared by the distance from their center to the given center, in picture pixels; ties
 * keep the row-major order (top row first, left to right). The input array is not changed.
 * @param {{ col: number, row: number, x: number, y: number, width: number, height: number }[]} tiles
 *   tiles as returned by {@link splitIntoTiles}
 * @param {{ x: number, y: number }} center the view's center, in picture pixels
 * @returns {typeof tiles} a new array, nearest tile first
 */
export function orderTilesFromCenter(tiles, center) {
  const distance = (tile) => {
    const dx = tile.x + tile.width / 2 - center.x;
    const dy = tile.y + tile.height / 2 - center.y;
    return dx * dx + dy * dy;
  };
  return [...tiles].sort(
    (a, b) => distance(a) - distance(b) || a.row - b.row || a.col - b.col,
  );
}
