// Selections as input to Refine Edge (WORK_PARTS 13, F1 "selections in refine").
// A selection from select.js (a rectangle, an ellipse, a lasso polygon or a mask array) is rasterized to the
// 0/1 mask select.js uses, then expanded, contracted and feathered, and a border band round the edge is marked
// "unknown" for the edge refining. Pure logic on plain typed arrays, so it is tested without a browser
// (refine-selection.test.js next to this file). Library only: nothing here is wired into the editor yet.
// The trimap is what refine.js's guided filter refines: 0 = background, 1 = unknown (the band to snap),
// 2 = foreground. The feathered alpha is the soft edge refineEdge works on.

import { growMask, featherMask } from "./select.js";

/**
 * A pixel is inside a shape when its centre is: the same rule a canvas fill uses, so a rect of width 2
 * covers exactly two columns.
 */
function insideRect(px, py, r) {
  return px + 0.5 >= r.x && px + 0.5 < r.x + r.w && py + 0.5 >= r.y && py + 0.5 < r.y + r.h;
}

/** Even-odd ray casting: is the pixel centre inside the polygon? */
function insidePolygon(px, py, pts) {
  const x = px + 0.5, y = py + 0.5;
  let inside = false;
  for (let i = 0, j = pts.length - 1; i < pts.length; j = i++) {
    const a = pts[i], b = pts[j];
    if ((a.y > y) !== (b.y > y) && x < ((b.x - a.x) * (y - a.y)) / (b.y - a.y) + a.x) inside = !inside;
  }
  return inside;
}

/**
 * Rasterizes a selection to select.js's mask: a Uint8Array of w*h bytes, 1 = selected, 0 = not.
 * @param sel `{ type: "rect", x, y, w, h }` (picture pixels, may be fractional or partly off the picture),
 *   `{ type: "ellipse", cx, cy, rx, ry }` (centre and radii in pixels), `{ type: "lasso", points: [{x, y}] }`
 *   (a closed polygon, in picture pixels), or `{ type: "mask", mask }` (a w*h 0/1 array, copied).
 * @param w picture width in pixels.
 * @param h picture height in pixels.
 * @returns A new mask; an unknown shape, a bad size or a mask of the wrong length gives nothing selected.
 */
export function rasterizeSelection(sel, w, h) {
  const out = new Uint8Array(Math.max(0, w) * Math.max(0, h));
  if (!(w > 0 && h > 0) || !sel || typeof sel !== "object") return out;
  if (sel.type === "mask") {
    if (Array.isArray(sel.mask) || ArrayBuffer.isView(sel.mask)) {
      if (sel.mask.length === w * h) for (let i = 0; i < out.length; i++) out[i] = sel.mask[i] ? 1 : 0;
    }
    return out;
  }
  if (sel.type === "rect") {
    const r = { x: Number(sel.x) || 0, y: Number(sel.y) || 0, w: Number(sel.w) || 0, h: Number(sel.h) || 0 };
    if (r.w <= 0 || r.h <= 0) return out;
    for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) if (insideRect(x, y, r)) out[y * w + x] = 1;
    return out;
  }
  if (sel.type === "ellipse") {
    const cx = Number(sel.cx), cy = Number(sel.cy), rx = Number(sel.rx), ry = Number(sel.ry);
    if (![cx, cy, rx, ry].every(Number.isFinite) || rx <= 0 || ry <= 0) return out;
    for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
      const dx = (x + 0.5 - cx) / rx, dy = (y + 0.5 - cy) / ry;
      if (dx * dx + dy * dy <= 1) out[y * w + x] = 1;
    }
    return out;
  }
  if (sel.type === "lasso") {
    const pts = (Array.isArray(sel.points) ? sel.points : []).filter((p) => p && Number.isFinite(p.x) && Number.isFinite(p.y));
    if (pts.length < 3) return out;
    for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) if (insidePolygon(x, y, pts)) out[y * w + x] = 1;
    return out;
  }
  return out;
}

/**
 * The trimap of a hard mask: 0 = background, 1 = unknown, 2 = foreground. Foreground is the mask itself;
 * the unknown band is every pixel within `unknown` pixels of both a foreground and a background pixel
 * (the edge the refining snaps), so a band of width 1 marks the edge pixels on both sides of it.
 * @param m the selection, 1 = selected (select.js's mask).
 * @param w picture width in pixels.
 * @param h picture height in pixels.
 * @param unknown band half-width in pixels (0 = no band: foreground and background only).
 * @returns A new Uint8Array of w*h bytes, 0, 1 or 2.
 */
export function trimapFromMask(m, w, h, unknown) {
  const out = new Uint8Array(Math.max(0, w) * Math.max(0, h));
  if (!(w > 0 && h > 0) || !m || m.length !== w * h) return out;
  const band = Math.min(Math.max(0, Math.round(Number(unknown) || 0)), 200);
  const fg = Uint8Array.from(m, (v) => (v ? 1 : 0));
  if (band === 0) {
    for (let i = 0; i < out.length; i++) out[i] = fg[i] ? 2 : 0;
    return out;
  }
  const nearFg = growMask(fg, w, h, band);
  const bg = Uint8Array.from(fg, (v) => (v ? 0 : 1));
  const nearBg = growMask(bg, w, h, band);
  for (let i = 0; i < out.length; i++) out[i] = nearFg[i] && nearBg[i] ? 1 : fg[i] ? 2 : 0;
  return out;
}

/**
 * Turns a selection into the input refine.js expects: the selection rasterized, expanded by `expand`
 * pixels, contracted by `contract` pixels, feathered by `feather` pixels, and a trimap whose unknown
 * band is `unknown` pixels wide round the edge.
 * @param sel a selection, see {@link rasterizeSelection}.
 * @param w picture width in pixels.
 * @param h picture height in pixels.
 * @param o `expand` and `contract` in pixels (default 0), `feather` in pixels (default 0), `unknown`
 *   band half-width in pixels (default 1). All are clamped to the ranges select.js already uses.
 * @returns `{ w, h, trimap, alpha }`: the trimap (0 background, 1 unknown, 2 foreground) and the
 *   feathered alpha, 0 to 255 (Uint8ClampedArray), the soft edge refineEdge refines.
 */
export function selectionToTrimap(sel, w, h, o = {}) {
  const expand = Math.min(Math.max(0, Math.round(Number(o.expand) || 0)), 200);
  const contract = Math.min(Math.max(0, Math.round(Number(o.contract) || 0)), 200);
  const feather = Math.min(Math.max(0, Number(o.feather) || 0), 250);
  const unknown = Math.min(Math.max(0, Math.round(Number(o.unknown) || 0)), 200);
  let mask = rasterizeSelection(sel, w, h);
  if (expand > 0) mask = growMask(mask, w, h, expand);
  if (contract > 0) mask = growMask(mask, w, h, -contract);
  const alpha = featherMask(mask, w, h, feather);
  const hard = Uint8Array.from(alpha, (v) => (v >= 128 ? 1 : 0));
  return { w: Math.max(0, w), h: Math.max(0, h), trimap: trimapFromMask(hard, w, h, unknown), alpha };
}
