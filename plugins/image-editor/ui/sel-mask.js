// The selection as an 8-bit grayscale mask (255 = fully selected), with a guided-filter edge refine and a
// marching-squares outline for the marching ants. Pure functions, no DOM.
import { guidedFilter } from "./refine.js";

/**
 * Turns a 0/1 selection mask (Uint8Array w*h, as the wand makes) into an 8-bit mask feathered with a box blur.
 *
 * @param m - Selection mask, non-zero = selected.
 * @param w - Width.
 * @param h - Height.
 * @param feather - Feather radius in pixels (0 keeps the edge hard).
 * @returns Uint8ClampedArray w*h, 0..255.
 */
export function maskToGray(m, w, h, feather = 0) {
  const f = new Float32Array(w * h);
  for (let i = 0; i < f.length; i++) f[i] = m[i] ? 1 : 0;
  const r = Math.max(0, Math.min(64, Math.round(Number(feather) || 0)));
  const q = r ? blur(f, w, h, r) : f;
  const out = new Uint8ClampedArray(w * h);
  for (let i = 0; i < out.length; i++) out[i] = Math.round(q[i] * 255);
  return out;
}

/** Box blur with edge clamping (two separable passes). */
function blur(src, w, h, r) {
  const tmp = new Float32Array(w * h), out = new Float32Array(w * h), k = 2 * r + 1;
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    let s = 0;
    for (let d = -r; d <= r; d++) s += src[y * w + Math.min(w - 1, Math.max(0, x + d))];
    tmp[y * w + x] = s / k;
  }
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    let s = 0;
    for (let d = -r; d <= r; d++) s += tmp[Math.min(h - 1, Math.max(0, y + d)) * w + x];
    out[y * w + x] = s / k;
  }
  return out;
}

/**
 * Refines a gray mask so its edge follows the picture (guided filter with the picture's brightness as guide).
 *
 * @param gray - Uint8ClampedArray w*h mask.
 * @param rgba - The picture's RGBA bytes (w*h*4).
 * @param w - Width.
 * @param h - Height.
 * @param radius - Window radius (default 4).
 * @param eps - Smoothness (default 1e-3).
 * @returns The refined 8-bit mask.
 */
export function refineMask(gray, rgba, w, h, radius = 4, eps = 1e-3) {
  const guide = new Float32Array(w * h), p = new Float32Array(w * h);
  for (let i = 0; i < w * h; i++) {
    guide[i] = (0.299 * rgba[i * 4] + 0.587 * rgba[i * 4 + 1] + 0.114 * rgba[i * 4 + 2]) / 255;
    p[i] = gray[i] / 255;
  }
  const q = guidedFilter(guide, p, w, h, Math.max(1, Math.min(32, Math.round(radius))), eps);
  const out = new Uint8ClampedArray(w * h);
  for (let i = 0; i < out.length; i++) out[i] = Math.round(q[i] * 255);
  return out;
}

/**
 * Marching squares: the outline of the mask at a level, as line segments [x1, y1, x2, y2] in pixel-centre
 * coordinates (the crossing is interpolated, so a feathered edge gives a smooth line).
 *
 * @param gray - 8-bit mask w*h.
 * @param w - Width.
 * @param h - Height.
 * @param level - Threshold 0..255 (default 128).
 * @returns Array of segments.
 */
export function marchingSquares(gray, w, h, level = 128) {
  const segs = [];
  const v = (x, y) => (x < 0 || y < 0 || x >= w || y >= h ? 0 : gray[y * w + x]);
  const t = (a, b) => (a === b ? 0.5 : (level - a) / (b - a));
  // Cells run from -1 to w-1 so a mask touching the border is closed.
  for (let y = -1; y < h; y++) for (let x = -1; x < w; x++) {
    const a = v(x, y), b = v(x + 1, y), c = v(x + 1, y + 1), d = v(x, y + 1);
    const code = (a >= level ? 1 : 0) | (b >= level ? 2 : 0) | (c >= level ? 4 : 0) | (d >= level ? 8 : 0);
    if (code === 0 || code === 15) continue;
    const top = [x + t(a, b), y], right = [x + 1, y + t(b, c)], bottom = [x + t(d, c), y + 1], left = [x, y + t(a, d)];
    const add = (p, q) => segs.push([p[0], p[1], q[0], q[1]]);
    switch (code) {
      case 1: case 14: add(left, top); break;
      case 2: case 13: add(top, right); break;
      case 3: case 12: add(left, right); break;
      case 4: case 11: add(right, bottom); break;
      case 6: case 9: add(top, bottom); break;
      case 7: case 8: add(left, bottom); break;
      case 5: add(left, top); add(right, bottom); break;
      case 10: add(top, right); add(left, bottom); break;
    }
  }
  return segs;
}
