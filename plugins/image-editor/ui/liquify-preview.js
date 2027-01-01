// Fast low-resolution preview of a liquify stroke (library only, not wired into the editor yet). The stroke's displacement
// is worked out on a coarse grid (1/4 of the picture by default), dab after dab, and only then mapped back to every full-size
// pixel with bilinear interpolation, so the live view can show the stroke before the full-resolution pass (`liquifyDab`)
// has run. Same modes, radius cap, falloff and strength as liquify.js.
import { MAX_RADIUS, MODES, strokeDabs } from "./liquify.js";

/** Default size of one coarse cell, in picture pixels (a field of 1/4 the size). */
export const PREVIEW_SCALE = 4;
/** A push moves the picture at most this share of the radius per dab (as in liquify.js). */
const MAX_PUSH = 0.6;

/** Falloff of a dab: 1 at the centre, 0 at the rim (as in liquify.js). */
function falloff(d, r) {
  const q = 1 - (d * d) / (r * r);
  return q <= 0 ? 0 : q * q;
}

/**
 * Creates the identity field: every grid node reads the picture at its own place.
 *
 * @param w - Picture width.
 * @param h - Picture height.
 * @param scale - Picture pixels per coarse cell.
 * @returns `{w, h, scale, gw, gh, map}`; `map` holds the source x, y of each node (gw*gh*2 numbers).
 */
export function createPreviewField(w, h, scale = PREVIEW_SCALE) {
  const sc = Math.max(1, Math.round(scale) || PREVIEW_SCALE);
  const gw = Math.ceil((w - 1) / sc) + 1, gh = Math.ceil((h - 1) / sc) + 1;
  const map = new Float32Array(gw * gh * 2);
  for (let gy = 0; gy < gh; gy++) {
    for (let gx = 0; gx < gw; gx++) { map[(gy * gw + gx) * 2] = gx * sc; map[(gy * gw + gx) * 2 + 1] = gy * sc; }
  }
  return { w, h, scale: sc, gw, gh, map };
}

/** Reads the field at picture position (x, y) by bilinear interpolation between the four nodes around it; writes [sx, sy] to `out`. */
function lookup(field, x, y, out) {
  const { gw, gh, scale, map } = field;
  let u = x / scale, v = y / scale;
  u = u < 0 ? 0 : u > gw - 1 ? gw - 1 : u;
  v = v < 0 ? 0 : v > gh - 1 ? gh - 1 : v;
  const u0 = Math.floor(u), v0 = Math.floor(v), u1 = Math.min(gw - 1, u0 + 1), v1 = Math.min(gh - 1, v0 + 1);
  const fu = u - u0, fv = v - v0;
  for (let c = 0; c < 2; c++) {
    const a = map[(v0 * gw + u0) * 2 + c], b = map[(v0 * gw + u1) * 2 + c];
    const d = map[(v1 * gw + u0) * 2 + c], e = map[(v1 * gw + u1) * 2 + c];
    out[c] = (a * (1 - fu) + b * fu) * (1 - fv) + (d * (1 - fu) + e * fu) * fv;
  }
}

/**
 * Applies one dab to the coarse field (changed in place). After the dab, a node reads the picture where the earlier dabs
 * would have read the place this dab points to, so dabs compose like the full pass, where each dab reads the last result.
 *
 * @param field - A field from {@link createPreviewField}.
 * @param cx - The dab's centre x in picture pixels.
 * @param cy - The dab's centre y.
 * @param r - Radius in pixels (1 to {@link MAX_RADIUS}).
 * @param mode - One of {@link MODES}.
 * @param strength - 0 to 1, how much one dab does.
 * @param dx - Push only: how far the picture moves right in this dab.
 * @param dy - Push only: how far it moves down.
 * @returns How many grid nodes were re-pointed.
 */
export function previewDab(field, cx, cy, r, mode, strength = 0.5, dx = 0, dy = 0) {
  if (!(r >= 1) || !MODES.includes(mode)) return 0;
  r = Math.min(MAX_RADIUS, r);
  const s = Math.max(0, Math.min(1, strength));
  let mx = 0, my = 0;
  if (mode === "push") {
    const len = Math.hypot(dx, dy), cap = r * MAX_PUSH, k = len > cap ? cap / len : 1;
    mx = dx * k; my = dy * k;
    if (Math.hypot(mx, my) < 0.05) return 0;
  } else if (s === 0) return 0;
  const { gw, gh, scale, map } = field;
  const snap = { ...field, map: new Float32Array(map) }; // this dab reads the field as it was before it
  const g0x = Math.max(0, Math.floor((cx - r) / scale)), g1x = Math.min(gw - 1, Math.ceil((cx + r) / scale));
  const g0y = Math.max(0, Math.floor((cy - r) / scale)), g1y = Math.min(gh - 1, Math.ceil((cy + r) / scale));
  const q = [0, 0];
  let moved = 0;
  for (let gy = g0y; gy <= g1y; gy++) {
    for (let gx = g0x; gx <= g1x; gx++) {
      const x = gx * scale, y = gy * scale, ox = x - cx, oy = y - cy, d = Math.hypot(ox, oy);
      if (d >= r) continue;
      const f = falloff(d, r);
      if (!f) continue;
      let sx, sy;
      if (mode === "push") { sx = x - mx * f; sy = y - my * f; }
      else if (mode === "bloat") { const k = 1 - 0.8 * s * f; sx = cx + ox * k; sy = cy + oy * k; }
      else if (mode === "pucker") { const k = 1 + 0.8 * s * f; sx = cx + ox * k; sy = cy + oy * k; }
      else { const a = -s * f * 0.6, c = Math.cos(a), sn = Math.sin(a); sx = cx + ox * c - oy * sn; sy = cy + ox * sn + oy * c; }
      lookup(snap, sx, sy, q);
      const i = (gy * gw + gx) * 2;
      map[i] = q[0]; map[i + 1] = q[1];
      moved++;
    }
  }
  return moved;
}

/**
 * Builds the coarse field of whole strokes (the same strokes as `liquifyStrokes` takes).
 *
 * @param w - Picture width.
 * @param h - Picture height.
 * @param strokes - Strokes `{mode, x, y, toX?, toY?, radius, strength?, repeat?}` in picture pixels.
 * @param scale - Picture pixels per coarse cell.
 * @returns The field, ready for {@link renderPreview}.
 */
export function buildPreviewField(w, h, strokes, scale = PREVIEW_SCALE) {
  const field = createPreviewField(w, h, scale);
  for (const s of strokes || []) {
    if (!MODES.includes(s.mode)) continue;
    const r = Math.max(1, Math.min(MAX_RADIUS, +s.radius || 20));
    for (const d of strokeDabs(s)) previewDab(field, d.x, d.y, r, s.mode, s.strength ?? 0.5, d.dx, d.dy);
  }
  return field;
}

/** Bilinear read of premultiplied colour at (x, y), clamped to the picture; writes the straight RGBA into `out`. */
function sample(src, w, h, x, y, out) {
  x = x < 0 ? 0 : x > w - 1 ? w - 1 : x;
  y = y < 0 ? 0 : y > h - 1 ? h - 1 : y;
  const x0 = Math.floor(x), y0 = Math.floor(y), x1 = Math.min(w - 1, x0 + 1), y1 = Math.min(h - 1, y0 + 1);
  const fx = x - x0, fy = y - y0;
  let r = 0, g = 0, b = 0, a = 0;
  for (const [px, py, wt] of [[x0, y0, (1 - fx) * (1 - fy)], [x1, y0, fx * (1 - fy)], [x0, y1, (1 - fx) * fy], [x1, y1, fx * fy]]) {
    if (!wt) continue;
    const i = (py * w + px) * 4, al = src[i + 3] * wt;
    r += src[i] * al; g += src[i + 1] * al; b += src[i + 2] * al; a += al;
  }
  if (a <= 0) { out[0] = out[1] = out[2] = out[3] = 0; return; }
  out[0] = r / a; out[1] = g / a; out[2] = b / a; out[3] = a;
}

/**
 * Maps the coarse field back to full size: every pixel's source place is read from the field with bilinear interpolation,
 * then the picture is sampled there.
 *
 * @param data - RGBA bytes of the picture (not changed), w*h*4.
 * @param w - Picture width.
 * @param h - Picture height.
 * @param field - A field from {@link buildPreviewField} made for the same w and h.
 * @returns New RGBA bytes with the preview (a copy of the picture when the field does not fit it).
 */
export function renderPreview(data, w, h, field) {
  const out = new Uint8ClampedArray(data);
  if (field.w !== w || field.h !== h) return out;
  const q = [0, 0], px = [0, 0, 0, 0];
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      lookup(field, x, y, q);
      if (q[0] === x && q[1] === y) continue;
      sample(data, w, h, q[0], q[1], px);
      const i = (y * w + x) * 4;
      out[i] = px[0]; out[i + 1] = px[1]; out[i + 2] = px[2]; out[i + 3] = px[3];
    }
  }
  return out;
}

/**
 * The whole preview in one call: builds the coarse field of the strokes and renders it.
 *
 * @param data - RGBA bytes of the picture (not changed).
 * @param w - Picture width.
 * @param h - Picture height.
 * @param strokes - Strokes as for {@link buildPreviewField}.
 * @param scale - Picture pixels per coarse cell.
 * @returns New RGBA bytes with the preview.
 */
export function liquifyPreview(data, w, h, strokes, scale = PREVIEW_SCALE) {
  return renderPreview(data, w, h, buildPreviewField(w, h, strokes, scale));
}
