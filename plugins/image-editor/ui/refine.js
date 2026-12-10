// Refine edge for the image editor (Photoshop's Select and Mask: Smart Radius, Shift Edge, Contrast, Decontaminate Colors;
// Affinity's Refine Selection). No model: the soft edge of a cut-out (its alpha) is snapped to the real edge in the picture
// with a guided filter (He, Sun and Tang), then shifted in or out, sharpened or softened, and the colour of the half-clear
// rim is replaced by the colour of the solid pixels next to it, so no old background shows as a halo. Pure logic on plain
// RGBA bytes, so it is tested without a browser and the `refine_edge` chat tool runs the very same code.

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
