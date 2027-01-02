// Refine edge for the image editor (Photoshop's Select and Mask: Smart Radius, Shift Edge, Contrast, Decontaminate Colors;
// Affinity's Refine Selection). No model: the soft edge of a cut-out (its alpha) is snapped to the real edge in the picture
// with a guided filter (He, Sun and Tang), then shifted in or out, sharpened or softened, and the colour of the half-clear
// rim is replaced by the colour of the solid pixels next to it, so no old background shows as a halo. Pure logic on plain
// RGBA bytes, so it is tested without a browser and the `refine_edge` chat tool runs the very same code.

import { growMask } from "./select.js";

/** Largest radius (pixels) of the guided filter and the colour clean-up; keeps a big picture fast on a phone. */
export const MAX_RADIUS = 64;

/**
 * Mean over a (2r+1) square window, edges averaged over the part inside the picture (separable running sums).
 *
 * @param src - Float32Array w*h.
 * @param w - Width.
 * @param h - Height.
 * @param r - Window radius in pixels.
 * @returns A new Float32Array w*h.
 */
export function boxMean(src, w, h, r) {
  const tmp = new Float32Array(w * h), out = new Float32Array(w * h);
  for (let y = 0; y < h; y++) {
    let sum = 0;
    const row = y * w;
    for (let x = 0; x <= Math.min(r, w - 1); x++) sum += src[row + x];
    for (let x = 0; x < w; x++) {
      const lo = Math.max(0, x - r), hi = Math.min(w - 1, x + r);
      tmp[row + x] = sum / (hi - lo + 1);
      if (x + r + 1 < w) sum += src[row + x + r + 1];
      if (x - r >= 0) sum -= src[row + x - r];
    }
  }
  for (let x = 0; x < w; x++) {
    let sum = 0;
    for (let y = 0; y <= Math.min(r, h - 1); y++) sum += tmp[y * w + x];
    for (let y = 0; y < h; y++) {
      const lo = Math.max(0, y - r), hi = Math.min(h - 1, y + r);
      out[y * w + x] = sum / (hi - lo + 1);
      if (y + r + 1 < h) sum += tmp[(y + r + 1) * w + x];
      if (y - r >= 0) sum -= tmp[(y - r) * w + x];
    }
  }
  return out;
}

/**
 * Guided filter of one channel: `p` is smoothed but follows the edges of `guide`.
 *
 * @param guide - Float32Array w*h in 0..1 (the picture's brightness).
 * @param p - Float32Array w*h in 0..1 (the alpha).
 * @param w - Width.
 * @param h - Height.
 * @param r - Window radius.
 * @param eps - Smoothness: small keeps every edge of the picture, large blurs over weak edges.
 * @returns The filtered Float32Array, clamped to 0..1.
 */
export function guidedFilter(guide, p, w, h, r, eps) {
  const n = w * h;
  const mI = boxMean(guide, w, h, r), mP = boxMean(p, w, h, r);
  const ii = new Float32Array(n), ip = new Float32Array(n);
  for (let i = 0; i < n; i++) { ii[i] = guide[i] * guide[i]; ip[i] = guide[i] * p[i]; }
  const mII = boxMean(ii, w, h, r), mIP = boxMean(ip, w, h, r);
  const a = new Float32Array(n), b = new Float32Array(n);
  for (let i = 0; i < n; i++) {
    const varI = mII[i] - mI[i] * mI[i], cov = mIP[i] - mI[i] * mP[i];
    a[i] = cov / (varI + eps);
    b[i] = mP[i] - a[i] * mI[i];
  }
  const mA = boxMean(a, w, h, r), mB = boxMean(b, w, h, r), q = new Float32Array(n);
  for (let i = 0; i < n; i++) { const v = mA[i] * guide[i] + mB[i]; q[i] = v < 0 ? 0 : v > 1 ? 1 : v; }
  return q;
}

/** Keeps a number inside a range; a non-number becomes `dflt`. */
function num(v, lo, hi, dflt) { v = Number(v); return Number.isFinite(v) ? Math.min(hi, Math.max(lo, v)) : dflt; }

/**
 * Refines the edge of the picture's alpha in place.
 *
 * @param data - RGBA bytes (changed in place), w*h*4.
 * @param w - Width.
 * @param h - Height.
 * @param o - Options: `radius` 1-{@link MAX_RADIUS} (how far from the edge the filter looks, default 6); `detail` 0-1 (1 = follow every
 *   edge of the picture, 0 = smoother; default 0.7); `shift` -1..1 (negative takes the edge in, positive lets it out; default 0);
 *   `contrast` 0-1 (a harder edge; default 0.3); `decontaminate` (default true).
 * @returns How many pixels changed their alpha or colour.
 */
export function refineEdge(data, w, h, o = {}) {
  const r = Math.round(num(o.radius, 1, MAX_RADIUS, 6)), detail = num(o.detail, 0, 1, 0.7);
  const shift = num(o.shift, -1, 1, 0), contrast = num(o.contrast, 0, 1, 0.3);
  const n = w * h;
  const guide = new Float32Array(n), alpha = new Float32Array(n);
  for (let i = 0; i < n; i++) {
    guide[i] = (0.299 * data[i * 4] + 0.587 * data[i * 4 + 1] + 0.114 * data[i * 4 + 2]) / 255;
    alpha[i] = data[i * 4 + 3] / 255;
  }
  const eps = 0.0005 + (1 - detail) * (1 - detail) * 0.05;
  const q = guidedFilter(guide, alpha, w, h, r, eps);
  const k = 1 + 4 * contrast, mid = 0.5 - shift * 0.5;
  let changed = 0;
  for (let i = 0; i < n; i++) {
    let v = (q[i] - mid) * k + 0.5;
    v = v < 0 ? 0 : v > 1 ? 1 : v;
    q[i] = v;
    const a = Math.round(v * 255);
    if (a !== data[i * 4 + 3]) { data[i * 4 + 3] = a; changed++; }
  }
  if (o.decontaminate !== false) changed += decontaminate(data, w, h, q, Math.max(2, Math.min(r, 8)));
  return changed;
}

/**
 * Replaces the colour of every not-quite-solid pixel by the average colour of the solid pixels round it.
 *
 * @param data - RGBA bytes (changed in place).
 * @param w - Width.
 * @param h - Height.
 * @param alpha - The refined alpha, Float32Array 0..1.
 * @param r - How far to look for solid colour.
 * @returns How many pixels got a new colour.
 */
export function decontaminate(data, w, h, alpha, r) {
  const n = w * h, wt = new Float32Array(n);
  const ch = [new Float32Array(n), new Float32Array(n), new Float32Array(n)];
  for (let i = 0; i < n; i++) {
    if (alpha[i] >= 0.95) {
      wt[i] = 1;
      for (let c = 0; c < 3; c++) ch[c][i] = data[i * 4 + c];
    }
  }
  const mw = boxMean(wt, w, h, r), mc = ch.map((a) => boxMean(a, w, h, r));
  let changed = 0;
  for (let i = 0; i < n; i++) {
    if (alpha[i] >= 0.95 || mw[i] < 1e-4) continue;
    for (let c = 0; c < 3; c++) {
      const v = Math.round(mc[c][i] / mw[i]);
      if (v !== data[i * 4 + c]) { data[i * 4 + c] = v; changed++; }
    }
  }
  return changed;
}

/** Longest side of the live preview copy (pixels): small enough to refine again at every slider move, even on a phone. */
export const PREVIEW_SIDE = 320;

/**
 * The size of a downscaled copy for the live preview and how much the pixel-based options shrink with it, so the preview
 * shows what the full-size run will do (a range of 12 px on a 1280 px layer is 3 px on a 320 px copy).
 *
 * @param w - Layer width.
 * @param h - Layer height.
 * @param o - The options of {@link refineEdge} (only `radius` is pixel-based).
 * @param side - Longest side of the copy (default {@link PREVIEW_SIDE}).
 * @returns `{ w, h, k, options }`: the copy's size, the scale (1 = no shrink; a layer is never enlarged) and the options for the
 *   copy.
 */
export function previewPlan(w, h, o = {}, side = PREVIEW_SIDE) {
  if (!(w > 0 && h > 0)) throw new Error("The layer has no size.");
  const k = Math.min(1, side / Math.max(w, h));
  const pw = Math.max(1, Math.round(w * k)), ph = Math.max(1, Math.round(h * k));
  const radius = Math.max(1, Math.min(MAX_RADIUS, Math.round(num(o.radius, 1, MAX_RADIUS, 6) * k)));
  return { w: pw, h: ph, k, options: { ...o, radius } };
}

/**
 * How much a brush stroke covers each pixel of the box round it (Photoshop's Refine Edge brush: the effect is painted where
 * the user brushes, with a soft rim).
 *
 * @param w - Layer width.
 * @param h - Layer height.
 * @param points - The stroke's points `{ x, y }` in layer pixels (one point = a tap; consecutive points are joined by a straight line).
 * @param radius - Brush radius in pixels (at least 1).
 * @param hardness - 0-1: the share of the radius that is fully covered (default 0.5); the rest fades out.
 * @returns `{ x0, y0, w, h, cov }`: the box (clipped to the layer) and its coverage 0..1 (Float32Array w*h); `null` when the stroke
 *   is empty or lies wholly outside the layer.
 */
export function brushCoverage(w, h, points, radius, hardness = 0.5) {
  const r = Math.max(1, Number(radius) || 1), hard = num(hardness, 0, 1, 0.5);
  const pts = (Array.isArray(points) ? points : []).filter((p) => p && Number.isFinite(p.x) && Number.isFinite(p.y));
  if (!pts.length || !(w > 0 && h > 0)) return null;
  let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
  for (const p of pts) { minX = Math.min(minX, p.x); minY = Math.min(minY, p.y); maxX = Math.max(maxX, p.x); maxY = Math.max(maxY, p.y); }
  const x0 = Math.max(0, Math.floor(minX - r)), y0 = Math.max(0, Math.floor(minY - r));
  const x1 = Math.min(w, Math.ceil(maxX + r) + 1), y1 = Math.min(h, Math.ceil(maxY + r) + 1);
  if (x1 <= x0 || y1 <= y0) return null;
  const bw = x1 - x0, bh = y1 - y0, cov = new Float32Array(bw * bh);
  const inner = r * hard;
  for (let s = 0; s < pts.length; s++) {
    const a = pts[s], b = pts[Math.min(s + 1, pts.length - 1)];
    const sx0 = Math.max(x0, Math.floor(Math.min(a.x, b.x) - r)), sx1 = Math.min(x1, Math.ceil(Math.max(a.x, b.x) + r) + 1);
    const sy0 = Math.max(y0, Math.floor(Math.min(a.y, b.y) - r)), sy1 = Math.min(y1, Math.ceil(Math.max(a.y, b.y) + r) + 1);
    const dx = b.x - a.x, dy = b.y - a.y, len2 = dx * dx + dy * dy;
    for (let y = sy0; y < sy1; y++) for (let x = sx0; x < sx1; x++) {
      const px = x + 0.5, py = y + 0.5;
      const t = len2 ? Math.min(1, Math.max(0, ((px - a.x) * dx + (py - a.y) * dy) / len2)) : 0;
      const d = Math.hypot(px - (a.x + dx * t), py - (a.y + dy * t));
      if (d > r) continue;
      const c = d <= inner ? 1 : (r - d) / Math.max(1e-6, r - inner);
      const i = (y - y0) * bw + (x - x0);
      if (c > cov[i]) cov[i] = c;
    }
  }
  return { x0, y0, w: bw, h: bh, cov };
}

/**
 * Refines the edge only where a brush stroke passed. `base` is never changed: the whole stroke is worked again from it on every call,
 * so a longer stroke gives the same result as one pass (and going over a place twice does not harden it twice).
 *
 * @param base - RGBA bytes of the layer before the stroke, w*h*4 (not changed).
 * @param w - Layer width.
 * @param h - Layer height.
 * @param points - The stroke's points, see {@link brushCoverage}.
 * @param o - {@link refineEdge}'s options, plus `size` (brush diameter in pixels, default 40) and `hardness` (0-1, default 0.5).
 * @returns `{ x0, y0, w, h, data, changed }`: the box of the stroke and its new RGBA bytes (the base blended with the refined copy by the
 *   brush's coverage), and how many pixels differ from the base; `null` when the stroke is empty or off the layer.
 */
export function refineBrush(base, w, h, points, o = {}) {
  const radius = Math.max(1, num(o.size, 2, 800, 40) / 2);
  const box = brushCoverage(w, h, points, radius, num(o.hardness, 0, 1, 0.5));
  if (!box) return null;
  // The filter needs the picture round the stroke, so it works on a copy a little bigger than the brush's box.
  const reach = Math.round(num(o.radius, 1, MAX_RADIUS, 6)) + 4;
  const cx0 = Math.max(0, box.x0 - reach), cy0 = Math.max(0, box.y0 - reach);
  const cx1 = Math.min(w, box.x0 + box.w + reach), cy1 = Math.min(h, box.y0 + box.h + reach);
  const cw = cx1 - cx0, ch = cy1 - cy0;
  const crop = new Uint8ClampedArray(cw * ch * 4);
  for (let y = 0; y < ch; y++) crop.set(base.subarray(((cy0 + y) * w + cx0) * 4, ((cy0 + y) * w + cx0 + cw) * 4), y * cw * 4);
  refineEdge(crop, cw, ch, o);
  const data = new Uint8ClampedArray(box.w * box.h * 4);
  let changed = 0;
  for (let y = 0; y < box.h; y++) for (let x = 0; x < box.w; x++) {
    const bi = ((box.y0 + y) * w + box.x0 + x) * 4, ci = ((box.y0 + y - cy0) * cw + box.x0 + x - cx0) * 4, di = (y * box.w + x) * 4;
    const c = box.cov[y * box.w + x];
    let diff = false;
    for (let k = 0; k < 4; k++) {
      const v = c >= 1 ? crop[ci + k] : Math.round(base[bi + k] + (crop[ci + k] - base[bi + k]) * c);
      data[di + k] = c > 0 ? v : base[bi + k];
      if (data[di + k] !== base[bi + k]) diff = true;
    }
    if (diff) changed++;
  }
  return { x0: box.x0, y0: box.y0, w: box.w, h: box.h, data, changed };
}

/**
 * The refine brush's Restore mode (Photoshop's Refine Edge Eraser): paints the layer back to how it was before it was first
 * refined, where the stroke passes. Like {@link refineBrush} it works from the layer as it was before the stroke.
 *
 * @param base - RGBA bytes of the layer before the stroke, w*h*4 (not changed).
 * @param original - RGBA bytes of the layer before any refining, the same size (not changed).
 * @param w - Layer width.
 * @param h - Layer height.
 * @param points - The stroke's points, see {@link brushCoverage}.
 * @param o - `size` (brush diameter in pixels, default 40) and `hardness` (0-1, default 0.5).
 * @returns As {@link refineBrush}: the stroke's box and its new bytes; `null` when the stroke is empty or off the layer.
 */
export function restoreBrush(base, original, w, h, points, o = {}) {
  const box = brushCoverage(w, h, points, Math.max(1, num(o.size, 2, 800, 40) / 2), num(o.hardness, 0, 1, 0.5));
  if (!box) return null;
  const data = new Uint8ClampedArray(box.w * box.h * 4);
  let changed = 0;
  for (let y = 0; y < box.h; y++) for (let x = 0; x < box.w; x++) {
    const bi = ((box.y0 + y) * w + box.x0 + x) * 4, di = (y * box.w + x) * 4, c = box.cov[y * box.w + x];
    let diff = false;
    for (let k = 0; k < 4; k++) {
      data[di + k] = Math.round(base[bi + k] + (original[bi + k] - base[bi + k]) * c);
      if (data[di + k] !== base[bi + k]) diff = true;
    }
    if (diff) changed++;
  }
  return { x0: box.x0, y0: box.y0, w: box.w, h: box.h, data, changed };
}

/**
 * Refines the edge of a selection made by the selection tools: only a band of `o.band` pixels round its edge is re-cut along the
 * picture's real edge; outside the band the selection stays exactly as it was.
 *
 * @param data - RGBA bytes of the picture (not changed), w*h*4.
 * @param w - Width.
 * @param h - Height.
 * @param mask - The selection, w*h: 0/1 (as made by select.js) or 0-255 soft values.
 * @param o - Options: `band` pixels each side of the edge (default 8, 0-{@link MAX_RADIUS}); `radius`, `detail`, `shift`, `contrast` as in {@link refineEdge}.
 * @returns A soft mask, Uint8ClampedArray w*h, 0-255. An empty mask gives an empty mask.
 */
export function refineSelection(data, w, h, mask, o = {}) {
  const n = w * h, out = new Uint8ClampedArray(n), p = new Float32Array(n);
  let any = false;
  for (let i = 0; i < n; i++) {
    const v = Number(mask[i]) || 0;
    const a = v <= 1 ? (v < 0 ? 0 : v) : Math.min(255, v) / 255;
    p[i] = a;
    out[i] = Math.round(a * 255);
    if (a > 0) any = true;
  }
  const band = Math.round(num(o.band, 0, MAX_RADIUS, 8));
  if (!any || band === 0) return out;
  const r = Math.round(num(o.radius, 1, MAX_RADIUS, 6)), detail = num(o.detail, 0, 1, 0.7);
  const shift = num(o.shift, -1, 1, 0), contrast = num(o.contrast, 0, 1, 0.3);
  const bin = new Uint8Array(n);
  for (let i = 0; i < n; i++) bin[i] = p[i] >= 0.5 ? 1 : 0;
  const wide = growMask(bin, w, h, band), tight = growMask(bin, w, h, -band);
  const guide = new Float32Array(n);
  for (let i = 0; i < n; i++) guide[i] = (0.299 * data[i * 4] + 0.587 * data[i * 4 + 1] + 0.114 * data[i * 4 + 2]) / 255;
  const eps = 0.0005 + (1 - detail) * (1 - detail) * 0.05;
  const q = guidedFilter(guide, p, w, h, r, eps);
  const k = 1 + 4 * contrast, mid = 0.5 - shift * 0.5;
  for (let i = 0; i < n; i++) {
    if (!wide[i] || tight[i]) continue;
    const v = (q[i] - mid) * k + 0.5;
    out[i] = Math.round((v < 0 ? 0 : v > 1 ? 1 : v) * 255);
  }
  return out;
}
