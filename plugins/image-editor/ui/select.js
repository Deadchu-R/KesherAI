// Pixel selections for the image editor (Photoshop's Magic Wand and Colour Range, Affinity's Flood Select).
// Pure logic on plain typed arrays, so it is tested without a browser: a selection here is a Uint8Array of w*h
// bytes, 1 = selected, 0 = not. The editor turns it into its outline path (maskToSelection in editor.js).

/** Colour distance used by the Fill tool and the Wand: the sum of the four channel differences. */
export function colorDistance(d, i, r, g, b, a) {
  return Math.abs(d[i] - r) + Math.abs(d[i + 1] - g) + Math.abs(d[i + 2] - b) + Math.abs(d[i + 3] - a);
}

/** The slider's tolerance (0-255) as a distance limit; the same scale the Fill tool already uses. */
export const toleranceLimit = (tolerance) => Math.max(0, Math.min(255, Number(tolerance) || 0)) * 1.5;

/**
 * Magic wand: the pixels whose colour is near the one at (x, y).
 * @param d RGBA bytes (w*h*4), @param w width, @param h height, @param x,y the clicked pixel (outside = nothing)
 * @param opts `tolerance` 0-255 (slider), `contiguous` true = only the connected area (flood), false = every
 *   matching pixel of the picture (Colour Range).
 * @returns a w*h mask, 1 = selected.
 */
export function wandMask(d, w, h, x, y, { tolerance = 32, contiguous = true } = {}) {
  const out = new Uint8Array(w * h);
  x = Math.floor(x); y = Math.floor(y);
  if (!(w > 0 && h > 0) || x < 0 || y < 0 || x >= w || y >= h) return out;
  const s = (y * w + x) * 4;
  const r = d[s], g = d[s + 1], b = d[s + 2], a = d[s + 3];
  const limit = toleranceLimit(tolerance);
  const near = (p) => colorDistance(d, p * 4, r, g, b, a) <= limit;
  if (!contiguous) {
    for (let p = 0; p < w * h; p++) if (near(p)) out[p] = 1;
    return out;
  }
  // Scanline flood fill: one span at a time, so a big picture does not push a million points.
  const stack = [y * w + x];
  while (stack.length) {
    const start = stack.pop();
    const row = Math.floor(start / w);
    if (out[start] || !near(start)) continue;
    let lo = start % w, hi = lo;
    while (lo > 0 && !out[row * w + lo - 1] && near(row * w + lo - 1)) lo--;
    while (hi < w - 1 && !out[row * w + hi + 1] && near(row * w + hi + 1)) hi++;
    for (let i = lo; i <= hi; i++) out[row * w + i] = 1;
    for (const nr of [row - 1, row + 1]) {
      if (nr < 0 || nr >= h) continue;
      let open = false;
      for (let i = lo; i <= hi; i++) {
        const p = nr * w + i;
        const can = !out[p] && near(p);
        if (can && !open) stack.push(p);
        open = can;
      }
    }
  }
  return out;
}

/**
 * Joins two selections: "add" (Shift), "subtract" (Alt), "intersect" (Shift+Alt), or "replace".
 * @returns a new mask; the inputs are not changed. A missing `base` counts as nothing selected.
 */
export function combineMasks(base, add, mode = "replace") {
  const out = new Uint8Array(add.length);
  for (let i = 0; i < add.length; i++) {
    const a = base ? base[i] : 0, b = add[i];
    out[i] = mode === "add" ? a | b : mode === "subtract" ? (a & (b ^ 1)) : mode === "intersect" ? a & b : b;
  }
  return out;
}

/** Which way the modifier keys combine a new selection with the old one (Photoshop's rule). */
export const selectMode = (shift, alt) => (shift && alt ? "intersect" : shift ? "add" : alt ? "subtract" : "replace");

/** How many pixels are selected. */
export function maskCount(m) {
  let n = 0;
  for (let i = 0; i < m.length; i++) n += m[i];
  return n;
}

/**
 * Grows (n > 0) or shrinks (n < 0) a selection by |n| pixels (Photoshop's Select > Modify > Expand / Contract),
 * a square step each time, so it is fast and exact.
 */
export function growMask(m, w, h, n) {
  const grow = n > 0;
  let cur = m;
  for (let k = Math.min(Math.abs(Math.round(n)), 200); k > 0; k--) {
    const next = new Uint8Array(cur.length);
    for (let y = 0; y < h; y++) {
      for (let x = 0; x < w; x++) {
        let any = 0, all = 1;
        for (let dy = -1; dy <= 1; dy++) {
          for (let dx = -1; dx <= 1; dx++) {
            const xx = x + dx, yy = y + dy;
            // Past the picture's edge counts as selected when shrinking (the edge does not eat the selection).
            const v = xx < 0 || yy < 0 || xx >= w || yy >= h ? (grow ? 0 : 1) : cur[yy * w + xx];
            any |= v; all &= v;
          }
        }
        next[y * w + x] = grow ? any : all;
      }
    }
    cur = next;
  }
  return cur;
}

/** The mask as RGBA bytes (white opaque where selected, black opaque elsewhere), for drawing onto a canvas. */
export function maskToRgba(m) {
  const out = new Uint8ClampedArray(m.length * 4);
  for (let i = 0; i < m.length; i++) {
    const v = m[i] ? 255 : 0;
    out[i * 4] = v; out[i * 4 + 1] = v; out[i * 4 + 2] = v; out[i * 4 + 3] = 255;
  }
  return out;
}
