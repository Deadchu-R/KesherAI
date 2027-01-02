// Liquify-lite for the image editor: push, bloat, pucker and twirl (Photoshop's Forward Warp, Bloat, Pucker and Twirl
// Clockwise tools; Affinity's Liquify persona). Pure logic on plain RGBA byte arrays, so it is tested without a browser and
// the `liquify_image` chat tool runs the very same code. The editor hands `liquifyDab` a small patch (a dab's box), never a
// whole picture; every dab is a smooth, local re-sampling (each output pixel reads the picture from a nearby place, bilinear
// on premultiplied colour so a transparent edge does not bleed), which is why a stroke can be undone as one step.

/** Most radius (pixels) one dab may have; keeps a dab fast on a phone. */
export const MAX_RADIUS = 200;
/** The modes, in the order of the editor's list. */
export const MODES = ["push", "bloat", "pucker", "twirl"];
/** A push moves the picture at most this share of the radius per dab (more would fold it over itself). */
const MAX_PUSH = 0.6;

/** Falloff of a dab: 1 at the centre, 0 at the rim, flat at both ends (no visible disc edge). */
function falloff(d, r) {
  const q = 1 - (d * d) / (r * r);
  return q <= 0 ? 0 : q * q;
}

/** Bilinear read of premultiplied colour at (x, y), clamped to the patch; writes the straight RGBA into `out`. */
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
 * One liquify dab on a patch of RGBA bytes: inside the disc each pixel is read from where the mode says it came from.
 * Push drags the picture along (dx, dy); bloat swells it from the centre; pucker pulls it to the centre; twirl turns it
 * clockwise. The disc's rim does not move, so the outside is untouched.
 *
 * @param data - RGBA bytes of the patch (changed in place), w*h*4.
 * @param w - Patch width.
 * @param h - Patch height.
 * @param cx - The dab's centre x in the patch.
 * @param cy - The dab's centre y in the patch.
 * @param r - Radius in pixels (1 to {@link MAX_RADIUS}).
 * @param mode - One of {@link MODES}.
 * @param strength - 0 to 1, how much one dab does.
 * @param dx - Push only: how far the picture moves right in this dab (pixels).
 * @param dy - Push only: how far it moves down.
 * @param frozen - Freeze mask of the patch (w*h, 0 to 255): a frozen pixel moves less, a fully frozen one not at all.
 * @returns How many pixels changed.
 */
export function liquifyDab(data, w, h, cx, cy, r, mode, strength = 0.5, dx = 0, dy = 0, frozen = null) {
  if (!(r >= 1) || !MODES.includes(mode)) return 0;
  r = Math.min(MAX_RADIUS, r);
  const s = Math.max(0, Math.min(1, strength));
  let mx = 0, my = 0;
  if (mode === "push") {
    const len = Math.hypot(dx, dy), cap = r * MAX_PUSH;
    const k = len > cap ? cap / len : 1;
    mx = dx * k; my = dy * k;
    if (Math.hypot(mx, my) < 0.05) return 0;
  }
  const src = new Uint8ClampedArray(data); // the dab reads the untouched copy
  const x0 = Math.max(0, Math.floor(cx - r)), x1 = Math.min(w - 1, Math.ceil(cx + r));
  const y0 = Math.max(0, Math.floor(cy - r)), y1 = Math.min(h - 1, Math.ceil(cy + r));
  const px = [0, 0, 0, 0];
  let changed = 0;
  for (let y = y0; y <= y1; y++) {
    for (let x = x0; x <= x1; x++) {
      const ox = x - cx, oy = y - cy, d = Math.hypot(ox, oy);
      if (d >= r) continue;
      const f = falloff(d, r) * (frozen ? 1 - frozen[y * w + x] / 255 : 1);
      if (!f) continue;
      let sx, sy;
      if (mode === "push") { sx = x - mx * f; sy = y - my * f; }
      else if (mode === "bloat") { const k = 1 - 0.8 * s * f; sx = cx + ox * k; sy = cy + oy * k; }
      else if (mode === "pucker") { const k = 1 + 0.8 * s * f; sx = cx + ox * k; sy = cy + oy * k; }
      else { const a = -s * f * 0.6, c = Math.cos(a), sn = Math.sin(a); sx = cx + ox * c - oy * sn; sy = cy + ox * sn + oy * c; }
      sample(src, w, h, sx, sy, px);
      const i = (y * w + x) * 4;
      if (data[i] !== Math.round(px[0]) || data[i + 1] !== Math.round(px[1]) || data[i + 2] !== Math.round(px[2]) || data[i + 3] !== Math.round(px[3])) changed++;
      data[i] = px[0]; data[i + 1] = px[1]; data[i + 2] = px[2]; data[i + 3] = px[3];
    }
  }
  return changed;
}

/**
 * A Reconstruct dab (Photoshop's Reconstruct Tool): inside the disc each pixel goes back toward the picture as it was
 * before liquifying, most at the centre and not at all at the rim. Colour is mixed premultiplied by alpha.
 *
 * @param data - RGBA bytes of the patch now (changed in place), w*h*4.
 * @param orig - RGBA bytes of the same patch before liquifying.
 * @param w - Patch width.
 * @param h - Patch height.
 * @param cx - The dab's centre x in the patch.
 * @param cy - The dab's centre y in the patch.
 * @param r - Radius in pixels (1 to {@link MAX_RADIUS}).
 * @param strength - 0 to 1, how much one dab brings back.
 * @param frozen - Freeze mask of the patch (w*h, 0 to 255), as for {@link liquifyDab}.
 * @returns How many pixels changed.
 */
export function reconstructDab(data, orig, w, h, cx, cy, r, strength = 0.5, frozen = null) {
  if (!(r >= 1) || orig.length !== data.length) return 0;
  r = Math.min(MAX_RADIUS, r);
  const s = Math.max(0, Math.min(1, strength));
  const x0 = Math.max(0, Math.floor(cx - r)), x1 = Math.min(w - 1, Math.ceil(cx + r));
  const y0 = Math.max(0, Math.floor(cy - r)), y1 = Math.min(h - 1, Math.ceil(cy + r));
  let changed = 0;
  for (let y = y0; y <= y1; y++) {
    for (let x = x0; x <= x1; x++) {
      const k = s * falloff(Math.hypot(x - cx, y - cy), r) * (frozen ? 1 - frozen[y * w + x] / 255 : 1);
      if (!k) continue;
      const i = (y * w + x) * 4, a0 = data[i + 3] * (1 - k), a1 = orig[i + 3] * k, a = a0 + a1;
      let diff = false;
      for (let c = 0; c < 4; c++) {
        const v = c === 3 ? a : a > 0 ? (data[i + c] * a0 + orig[i + c] * a1) / a : 0;
        // Step at least one level toward the original, so repeated dabs really arrive (rounding would stall).
        const goal = c === 3 || a > 0 ? orig[i + c] : 0;
        let n = Math.round(v);
        if (n === data[i + c] && goal !== n) n += goal > n ? 1 : -1;
        if (n !== data[i + c]) { data[i + c] = n; diff = true; }
      }
      if (diff) changed++;
    }
  }
  return changed;
}

/**
 * A Freeze or Thaw dab (Photoshop's Freeze Mask and Thaw Mask tools) on the freeze mask: the inner 70% of the disc is
 * set fully, the rim fades out. Painting over a place again never takes away what is already there.
 *
 * @param mask - The layer's freeze mask (w*h, 0 free to 255 frozen), changed in place.
 * @param w - Mask width.
 * @param h - Mask height.
 * @param cx - The dab's centre x.
 * @param cy - The dab's centre y.
 * @param r - Radius in pixels (1 to {@link MAX_RADIUS}).
 * @param thaw - True frees instead of freezing.
 * @returns How many mask pixels changed.
 */
export function freezeDab(mask, w, h, cx, cy, r, thaw = false) {
  if (!(r >= 1) || mask.length !== w * h) return 0;
  r = Math.min(MAX_RADIUS, r);
  const x0 = Math.max(0, Math.floor(cx - r)), x1 = Math.min(w - 1, Math.ceil(cx + r));
  const y0 = Math.max(0, Math.floor(cy - r)), y1 = Math.min(h - 1, Math.ceil(cy + r));
  let changed = 0;
  for (let y = y0; y <= y1; y++) {
    for (let x = x0; x <= x1; x++) {
      const v = Math.round(255 * Math.max(0, Math.min(1, (r - Math.hypot(x - cx, y - cy)) / (r * 0.3))));
      const i = y * w + x, n = thaw ? Math.min(mask[i], 255 - v) : Math.max(mask[i], v);
      if (n !== mask[i]) { mask[i] = n; changed++; }
    }
  }
  return changed;
}

/**
 * The dabs of one stroke: a push is a run of small dabs along the line, each carrying the step it moves the picture; the
 * other modes are the same dab at the start, `repeat` times (a tap and hold), or along the line when it has an end.
 *
 * @param s - `{mode, x, y, toX?, toY?, radius, strength?, repeat?}` in picture pixels.
 * @returns The dabs `{x, y, dx, dy}` in order (at most 400).
 */
export function strokeDabs(s) {
  const r = Math.max(1, Math.min(MAX_RADIUS, +s.radius || 20));
  const x = +s.x, y = +s.y, tx = s.toX === undefined ? x : +s.toX, ty = s.toY === undefined ? y : +s.toY;
  const len = Math.hypot(tx - x, ty - y), step = Math.max(1, r / 4);
  const n = Math.min(400, Math.max(1, Math.ceil(len / step)));
  const dabs = [];
  if (s.mode === "push") {
    if (!len) return dabs;
    for (let i = 0; i < n; i++) dabs.push({ x: x + ((tx - x) * i) / n, y: y + ((ty - y) * i) / n, dx: (tx - x) / n, dy: (ty - y) / n });
    return dabs;
  }
  const times = len ? n : Math.max(1, Math.min(20, Math.round(+s.repeat || 1)));
  for (let i = 0; i < times; i++) dabs.push({ x: len ? x + ((tx - x) * i) / n : x, y: len ? y + ((ty - y) * i) / n : y, dx: 0, dy: 0 });
  return dabs;
}

/**
 * Runs whole strokes on a picture (what the chat tool does).
 *
 * @param data - RGBA bytes of the picture (changed in place).
 * @param w - Width.
 * @param h - Height.
 * @param strokes - Strokes as for {@link strokeDabs}, each also with `mode`, `radius`, `strength`.
 * @returns The number of dabs that changed something.
 */
export function liquifyStrokes(data, w, h, strokes) {
  let used = 0;
  for (const s of strokes) {
    if (!MODES.includes(s.mode)) continue;
    const r = Math.max(1, Math.min(MAX_RADIUS, +s.radius || 20));
    for (const d of strokeDabs(s)) if (liquifyDab(data, w, h, d.x, d.y, r, s.mode, s.strength ?? 0.5, d.dx, d.dy)) used++;
  }
  return used;
}

/**
 * Starts a live preview of a drag: a downscaled copy of the picture that the dabs warp cheaply, plus the list of full-size
 * dabs (the stroke's accumulated displacement, kept as the dabs that made it). The full picture is not touched until
 * {@link commitLiquifyPreview}, which replays the same dabs once, so the final pixels equal what {@link liquifyStrokes}
 * gives for the same strokes.
 *
 * @param data - RGBA bytes of the picture (read only here).
 * @param w - Width.
 * @param h - Height.
 * @param scale - Size of the small copy, 0 to 1 (default 0.25).
 * @returns The preview: `{small, sw, sh, scale, dabs}`; `small` holds the RGBA bytes to show.
 */
export function startLiquifyPreview(data, w, h, scale = 0.25) {
  const sc = Math.max(1 / Math.max(w, h), Math.min(1, +scale || 0.25));
  const sw = Math.max(1, Math.round(w * sc)), sh = Math.max(1, Math.round(h * sc));
  const small = new Uint8ClampedArray(sw * sh * 4), px = [0, 0, 0, 0];
  for (let y = 0; y < sh; y++) {
    for (let x = 0; x < sw; x++) {
      sample(data, w, h, ((x + 0.5) * w) / sw - 0.5, ((y + 0.5) * h) / sh - 0.5, px);
      small.set([px[0], px[1], px[2], px[3]], (y * sw + x) * 4);
    }
  }
  return { small, sw, sh, w, h, scale: sc, dabs: [] };
}

/**
 * One dab of the preview: warps only the small copy (inside the dab's box) and records the dab at full size for the commit.
 *
 * @param pv - The preview from {@link startLiquifyPreview}.
 * @param d - The dab `{x, y, dx, dy}` in picture pixels, as {@link strokeDabs} gives.
 * @param r - Radius in picture pixels.
 * @param mode - One of {@link MODES}.
 * @param strength - 0 to 1.
 * @returns The changed box of the small copy `{x, y, w, h}` (to redraw), or null when the dab did nothing.
 */
export function previewLiquifyDab(pv, d, r, mode, strength = 0.5) {
  if (!MODES.includes(mode) || !(r >= 1)) return null;
  const rr = Math.min(MAX_RADIUS, r), k = pv.scale;
  pv.dabs.push({ x: d.x, y: d.y, dx: d.dx || 0, dy: d.dy || 0, r: rr, mode, strength });
  const sr = Math.max(1, rr * k);
  if (!liquifyDab(pv.small, pv.sw, pv.sh, d.x * k, d.y * k, sr, mode, strength, (d.dx || 0) * k, (d.dy || 0) * k)) return null;
  const x = Math.max(0, Math.floor(d.x * k - sr)), y = Math.max(0, Math.floor(d.y * k - sr));
  return { x, y, w: Math.min(pv.sw, Math.ceil(d.x * k + sr) + 1) - x, h: Math.min(pv.sh, Math.ceil(d.y * k + sr) + 1) - y };
}

/**
 * Applies the recorded dabs of a preview to the full picture, once, in order (the same calls as {@link liquifyStrokes}).
 *
 * @param pv - The preview.
 * @param data - RGBA bytes of the full picture as it was when the preview began (changed in place).
 * @param w - Width.
 * @param h - Height.
 * @param frozen - Optional freeze mask (w*h), as for {@link liquifyDab}.
 * @returns The number of dabs that changed something.
 */
export function commitLiquifyPreview(pv, data, w, h, frozen = null) {
  let used = 0;
  for (const d of pv.dabs) if (liquifyDab(data, w, h, d.x, d.y, d.r, d.mode, d.strength, d.dx, d.dy, frozen)) used++;
  return used;
}
