/**
 * Pure helpers for the disk manager's treemap: the squarified layout (Bruls, Huizing, van Wijk) and the growth lookup.
 * No DOM here, so it is tested on its own; DiskTreemap.tsx draws the result on a canvas.
 */

/** A rectangle in the canvas' own pixels. */
export interface Rect {
  x: number;
  y: number;
  w: number;
  h: number;
}

/** One thing to lay out: a key (to find it again) and its size. Zero and negative sizes are left out. */
export interface TreeItem {
  key: string;
  value: number;
}

/** The worst (largest) aspect ratio of a row of areas laid along a side of length `side`. */
function worst(row: number[], side: number): number {
  const sum = row.reduce((a, b) => a + b, 0);
  const max = Math.max(...row);
  const min = Math.min(...row);
  return Math.max((side * side * max) / (sum * sum), (sum * sum) / (side * side * min));
}

/**
 * Lays items out as a squarified treemap: tiles as close to squares as possible, area proportional to `value`, filling
 * the rectangle exactly, largest first.
 *
 * @param items - What to place (sizes of 0 or less, and non-finite, are dropped).
 * @param box - The rectangle to fill.
 * @returns A tile per kept item, in the order of the input sorted by size (descending).
 */
export function squarify(items: readonly TreeItem[], box: Rect): Array<{ key: string; value: number; rect: Rect }> {
  const kept = items.filter((i) => Number.isFinite(i.value) && i.value > 0).sort((a, b) => b.value - a.value);
  const total = kept.reduce((t, i) => t + i.value, 0);
  if (!kept.length || box.w <= 0 || box.h <= 0) return [];
  const scale = (box.w * box.h) / total;
  const out: Array<{ key: string; value: number; rect: Rect }> = [];
  let { x, y, w, h } = box;
  let i = 0;
  while (i < kept.length) {
    const side = Math.min(w, h);
    const row: number[] = [];
    let j = i;
    // Grow the row while the worst ratio does not get worse.
    while (j < kept.length) {
      const next = [...row, kept[j]!.value * scale];
      if (row.length && worst(next, side) > worst(row, side)) break;
      row.push(kept[j]!.value * scale);
      j++;
    }
    const sum = row.reduce((a, b) => a + b, 0);
    const thick = sum / side;
    let pos = 0;
    for (let k = 0; k < row.length; k++) {
      const len = row[k]! / thick;
      const it = kept[i + k]!;
      out.push({ key: it.key, value: it.value, rect: w >= h ? { x, y: y + pos, w: thick, h: len } : { x: x + pos, y, w: len, h: thick } });
      pos += len;
    }
    if (w >= h) {
      x += thick;
      w -= thick;
    } else {
      y += thick;
      h -= thick;
    }
    i = j;
  }
  return out;
}

/** A path in "/" form, lower case, no trailing slash (Windows and POSIX paths compare alike). */
const key = (p: string) => p.replace(/\\/g, "/").replace(/\/+$/, "").toLowerCase();

/**
 * How much a folder grew, from the "fastest growing" list: the biggest growth among list items that are the folder or
 * inside it (not summed: a parent and its child in the list are the same bytes).
 *
 * @param path - The folder.
 * @param items - The growth list (`path`, `grew` bytes).
 * @returns Bytes grown, 0 when none.
 */
export function growthFor(path: string, items: ReadonlyArray<{ path: string; grew: number }>): number {
  const p = key(path);
  let best = 0;
  for (const g of items) {
    const q = key(g.path);
    if ((q === p || q.startsWith(p + "/")) && g.grew > best) best = g.grew;
  }
  return best;
}
