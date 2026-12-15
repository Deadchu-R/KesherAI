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
 * One layer's pixels placed on a picture-sized RGBA buffer at (`x`, `y`), transparent everywhere the layer is not: what the
 * magic wand reads when it samples "this layer only" (Photoshop's Sample: Current Layer). Parts outside the picture are cut.
 * @param src the layer's RGBA bytes, @param sw,sh its size, @param x,y where its corner sits in the picture, @param w,h the picture's size
 * @returns a new Uint8ClampedArray of w*h*4 bytes.
 */
export function placeLayer(src, sw, sh, x, y, w, h) {
  const out = new Uint8ClampedArray(Math.max(0, w) * Math.max(0, h) * 4);
  x = Math.round(x); y = Math.round(y);
  const x0 = Math.max(0, x), x1 = Math.min(w, x + sw);
  if (x1 <= x0) return out;
  for (let row = Math.max(0, y); row < Math.min(h, y + sh); row++) {
    const from = ((row - y) * sw + (x0 - x)) * 4;
    out.set(src.subarray(from, from + (x1 - x0) * 4), (row * w + x0) * 4);
  }
  return out;
}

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

// ---------- crop-and-stitch (Erase object with LaMa): only the part around the selection goes to the model ----------

/** The smallest box around the selected pixels: { x, y, w, h }, or null when nothing is selected. */
export function maskBox(m, w, h) {
  let x0 = w, y0 = h, x1 = -1, y1 = -1;
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      if (!m[y * w + x]) continue;
      if (x < x0) x0 = x;
      if (x > x1) x1 = x;
      if (y < y0) y0 = y;
      if (y > y1) y1 = y;
    }
  }
  return x1 < 0 ? null : { x: x0, y: y0, w: x1 - x0 + 1, h: y1 - y0 + 1 };
}

/**
 * The crop sent to the model: the selection's box with room around it (the model fills the hole from what it sees
 * there), made square when the picture allows (LaMa works on a 512×512 square, so a square is not stretched), inside
 * the picture. @param box from maskBox, @param w,h the picture's size, @param minPad the least room on each side.
 */
export function cropAround(box, w, h, minPad = 32) {
  const pad = Math.max(minPad, Math.round(Math.max(box.w, box.h) * 0.5));
  const side = Math.min(Math.max(box.w, box.h) + pad * 2, Math.max(w, h));
  const cw = Math.min(w, Math.max(side, box.w)), ch = Math.min(h, Math.max(side, box.h));
  const clamp = (v, size, max) => Math.max(0, Math.min(max - size, v));
  return {
    x: clamp(Math.round(box.x + box.w / 2 - cw / 2), cw, w),
    y: clamp(Math.round(box.y + box.h / 2 - ch / 2), ch, h),
    w: cw,
    h: ch,
  };
}

/**
 * Marks the hole in the crop's RGBA bytes for the eraser: opaque everywhere, clear (alpha 0) on the selected pixels.
 * @param rgba the crop's bytes (changed in place), @param m the picture-sized mask, @param w the picture's width, @param c the crop
 */
export function punchHole(rgba, m, w, c) {
  for (let y = 0; y < c.h; y++) {
    for (let x = 0; x < c.w; x++) rgba[(y * c.w + x) * 4 + 3] = m[(c.y + y) * w + c.x + x] ? 0 : 255;
  }
  return rgba;
}

/** The stitch: the model's crop kept only on the selected pixels (clear elsewhere), so the rest of the picture is untouched. */
export function keepHole(rgba, m, w, c) {
  for (let y = 0; y < c.h; y++) {
    for (let x = 0; x < c.w; x++) if (!m[(c.y + y) * w + c.x + x]) rgba[(y * c.w + x) * 4 + 3] = 0;
  }
  return rgba;
}

// ---------- gradient on a layer mask, feather and smooth (Photoshop's Gradient tool, Select > Modify > Feather / Smooth) ----------

/**
 * Where a point lies on a gradient, 0 at its start and 1 at its end (clamped).
 * "linear": the drag's line, projected; "radial": the distance from the start, the drag's length being the radius.
 * @param {number} x the point
 * @param {number} y the point
 * @param {{x0:number,y0:number,x1:number,y1:number,type?:"linear"|"radial"}} g the drag, start to end, in picture pixels
 */
export function gradientPosition(x, y, g) {
  const dx = g.x1 - g.x0, dy = g.y1 - g.y0;
  const len2 = dx * dx + dy * dy;
  if (len2 === 0) return 0;
  const t = g.type === "radial" ? Math.sqrt(((x - g.x0) ** 2 + (y - g.y0) ** 2) / len2) : ((x - g.x0) * dx + (y - g.y0) * dy) / len2;
  return Math.max(0, Math.min(1, t));
}

/** The plain two-stop gradient: fully shown at the start, hidden at the end. */
export const DEFAULT_STOPS = [{ p: 0, v: 1 }, { p: 1, v: 0 }];
const MAX_STOPS = 16;
/** A stop's optional colour: `#rrggbb` only (nothing else is ever put into a style or a pixel). */
const HEX = /^#[0-9a-f]{6}$/i;
/** Two stops closer than this (0..1 of the drag) are one stop, so a tap on a handle does not make a twin. */
const STOP_SAME = 0.01;

/**
 * Safe gradient stops from anything saved or sent (Photoshop's gradient editor, for a mask): `p` is the place along the
 * drag (0 to 1), `v` how much shows there (0 hidden to 1 shown). Finite numbers only, clamped, sorted, stops at the
 * same place merged (the later one wins), at most 16. A stop may also carry a colour `c` (`#rrggbb`, for the colour
 * gradient; a stop without one is white). Fewer than two stops gives the default.
 * @param {unknown} given
 * @returns {{p:number,v:number,c?:string}[]}
 */
export function cleanStops(given) {
  if (!Array.isArray(given)) return DEFAULT_STOPS.map((s) => ({ ...s }));
  const out = [];
  for (const g of given.slice(0, MAX_STOPS * 4)) {
    const p = g?.p, v = g?.v;
    if (typeof p !== "number" || typeof v !== "number" || !Number.isFinite(p) || !Number.isFinite(v)) continue;
    const st = { p: Math.round(Math.min(1, Math.max(0, p)) * 1000) / 1000, v: Math.round(Math.min(1, Math.max(0, v)) * 1000) / 1000 };
    if (typeof g.c === "string" && HEX.test(g.c)) st.c = g.c.toLowerCase();
    out.push(st);
  }
  out.sort((a, b) => a.p - b.p);
  const merged = [];
  for (const s of out) {
    if (merged.length && s.p - merged[merged.length - 1].p < STOP_SAME) merged[merged.length - 1] = s;
    else merged.push(s);
  }
  return merged.length >= 2 ? merged.slice(0, MAX_STOPS) : DEFAULT_STOPS.map((s) => ({ ...s }));
}

/**
 * How much shows at place `t` (0..1) along a gradient: a straight line between the two stops around it; before the
 * first stop and after the last one it stays at that stop's value.
 * @param {{p:number,v:number}[]} stops cleaned stops (`cleanStops`)
 * @param {number} t
 */
export function stopValue(stops, t) {
  if (t <= stops[0].p) return stops[0].v;
  const last = stops[stops.length - 1];
  if (t >= last.p) return last.v;
  let i = 0;
  while (stops[i + 1].p <= t) i++;
  const a = stops[i], b = stops[i + 1];
  return a.v + ((b.v - a.v) * (t - a.p)) / (b.p - a.p);
}

/** The stops with one at `p` showing `v` (a stop already there is replaced); the editor's "tap the bar" step. `c` is its colour, if any. */
export function addStop(stops, p, v, c) {
  return cleanStops([...stops.filter((s) => Math.abs(s.p - p) >= STOP_SAME), { p, v, c }]);
}

/** Stop number `i` moved to place `p` and amount `v`; the list stays sorted and never drops under two stops. */
export function moveStop(stops, i, p, v) {
  if (!stops[i]) return stops;
  return cleanStops([...stops.filter((_, j) => j !== i), { p, v, c: stops[i].c }]);
}

/** The stops with stop number `i` given the colour `c` (`#rrggbb`; anything else leaves it as it was). */
export function setStopColour(stops, i, c) {
  if (!stops[i] || typeof c !== "string" || !HEX.test(c)) return stops;
  return stops.map((s, j) => (j === i ? { ...s, c: c.toLowerCase() } : s));
}

/** The stops without number `i` (the last two cannot be removed). */
export function removeStop(stops, i) {
  return stops.length > 2 ? stops.filter((_, j) => j !== i) : stops;
}

/** The stops flipped end to end (Reverse). */
export function reverseStops(stops) {
  return stops.map((s) => ({ ...s, p: Math.round((1 - s.p) * 1000) / 1000 })).reverse();
}

/**
 * The CSS `linear-gradient` that previews the stops in the editor's bar: transparent where hidden, white where shown.
 * @param {{p:number,v:number}[]} stops
 */
export function stopsCss(stops, colour = false) {
  const rgb = (s) => (colour ? rgbOf(s.c) : [255, 255, 255]).join(",");
  return `linear-gradient(to right, ${stops.map((s) => `rgba(${rgb(s)},${s.v}) ${(s.p * 100).toFixed(1)}%`).join(", ")})`;
}

/** `#rrggbb` as [r, g, b]; anything else is white. */
function rgbOf(hex) {
  return typeof hex === "string" && HEX.test(hex) ? [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16)) : [255, 255, 255];
}

/**
 * The colour at place `t` (0..1) along cleaned stops: a straight line in RGB between the two stops around it, the ends
 * holding (a stop without a colour is white).
 * @param {{p:number,v:number,c?:string}[]} stops
 * @param {number} t
 * @returns {number[]} [r, g, b], 0 to 255
 */
export function stopColour(stops, t) {
  if (t <= stops[0].p) return rgbOf(stops[0].c);
  const last = stops[stops.length - 1];
  if (t >= last.p) return rgbOf(last.c);
  let i = 0;
  while (stops[i + 1].p <= t) i++;
  const a = rgbOf(stops[i].c), b = rgbOf(stops[i + 1].c), k = (t - stops[i].p) / (stops[i + 1].p - stops[i].p);
  return a.map((x, n) => x + (b[n] - x) * k);
}

/**
 * Paints a colour gradient onto a layer's pixels (Photoshop's Gradient tool on a layer): along the drag the colour follows
 * the stops' colours and the paint's opacity follows their `v`, laid over what is there. One call is one undo step.
 * @param {Uint8ClampedArray} rgba the layer's pixels (r, g, b, a), `w * h * 4` long; changed in place
 * @param {number} w
 * @param {number} h
 * @param {{x0:number,y0:number,x1:number,y1:number,type?:"linear"|"radial",reverse?:boolean,stops?:{p:number,v:number,c?:string}[],ox?:number,oy?:number}} g the drag in picture pixels; `ox`, `oy` is where the layer's top-left sits in the picture
 * @param {Uint8ClampedArray|null} [cover] how much each pixel may change (0 to 255); null = all
 * @returns false when the drag has no length (nothing changed)
 */
export function applyColourGradient(rgba, w, h, g, cover = null) {
  if (g.x0 === g.x1 && g.y0 === g.y1) return false;
  const ox = g.ox || 0, oy = g.oy || 0;
  const stops = cleanStops(g.stops);
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const i = y * w + x;
      const c = cover ? cover[i] : 255;
      if (!c) continue;
      const t0 = gradientPosition(x + ox, y + oy, g);
      const t = g.reverse ? 1 - t0 : t0;
      const a = stopValue(stops, t) * (c / 255);
      if (a <= 0) continue;
      const col = stopColour(stops, t), o = i * 4, pa = rgba[o + 3] / 255;
      const oa = a + pa * (1 - a); // source-over
      for (let n = 0; n < 3; n++) rgba[o + n] = Math.round((col[n] * a + rgba[o + n] * pa * (1 - a)) / oa);
      rgba[o + 3] = Math.round(oa * 255);
    }
  }
  return true;
}

/**
 * Paints a gradient onto a mask's alpha plane (what shows, 0 to 255): fully shown at the start of the drag, fully hidden
 * at its end (`reverse` swaps them). One call is one undo step in the editor.
 * @param {Uint8ClampedArray} alpha the mask's alpha, `w * h` long; changed in place
 * @param {number} w mask width
 * @param {number} h mask height
 * @param {{x0:number,y0:number,x1:number,y1:number,type?:"linear"|"radial",reverse?:boolean,stops?:{p:number,v:number}[],ox?:number,oy?:number}} g the drag in picture pixels; `stops` (cleaned) shape the fade, none = shown at the start and hidden at the end; `ox`, `oy` is where the mask's top-left sits in the picture
 * @param {Uint8ClampedArray|null} [cover] how much each pixel may change (0 to 255, e.g. a feathered selection); null = all
 * @returns false when the drag has no length (nothing changed)
 */
export function applyGradient(alpha, w, h, g, cover = null) {
  if (g.x0 === g.x1 && g.y0 === g.y1) return false;
  const ox = g.ox || 0, oy = g.oy || 0;
  const stops = g.stops ? cleanStops(g.stops) : null;
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const i = y * w + x;
      const c = cover ? cover[i] : 255;
      if (!c) continue;
      const t = gradientPosition(x + ox, y + oy, g);
      // With stops: the place along the drag (flipped by Reverse) reads the stops' line; without: straight shown -> hidden.
      const v = 255 * (stops ? stopValue(stops, g.reverse ? 1 - t : t) : g.reverse ? t : 1 - t);
      alpha[i] = Math.round(alpha[i] + (v - alpha[i]) * (c / 255));
    }
  }
  return true;
}

/** One blur pass along a line of `n` values (`stride` apart), a box of half-width `b`; the edge value repeats past the ends. */
function boxLine(src, dst, start, stride, n, b) {
  const get = (k) => src[start + Math.max(0, Math.min(n - 1, k)) * stride];
  let sum = 0;
  for (let k = -b; k <= b; k++) sum += get(k);
  const size = 2 * b + 1;
  for (let k = 0; k < n; k++) {
    dst[start + k * stride] = sum / size;
    sum += get(k + b + 1) - get(k - b);
  }
}

/** A Gaussian-like blur (three box passes, sigma = `sigma`) of a w*h plane of numbers; a new Float32Array. */
function blurPlane(plane, w, h, sigma) {
  const b = Math.max(1, Math.round(sigma - 0.5));
  let a = Float32Array.from(plane), t = new Float32Array(plane.length);
  for (let pass = 0; pass < 3; pass++) {
    for (let y = 0; y < h; y++) boxLine(a, t, y * w, 1, w, b);
    for (let x = 0; x < w; x++) boxLine(t, a, x, w, h, b);
  }
  return a;
}

/**
 * Feather (Photoshop's Select > Modify > Feather): the selection's edge fades over about `radius` pixels each way.
 * @param {Uint8Array} m the selection, 1 = selected
 * @returns {Uint8ClampedArray} a soft selection, 0 to 255 (the input is not changed); radius 0 gives it unsoftened
 */
export function featherMask(m, w, h, radius) {
  const r = Math.min(Math.max(0, Number(radius) || 0), 250);
  const plane = new Float32Array(m.length);
  for (let i = 0; i < m.length; i++) plane[i] = m[i] ? 255 : 0;
  const out = r > 0 ? blurPlane(plane, w, h, r / 2) : plane;
  return Uint8ClampedArray.from(out, (v) => Math.round(v));
}

/**
 * Smooth (Photoshop's Select > Modify > Smooth): rounds jagged edges and drops specks, by blurring and cutting at half.
 * @returns {Uint8Array} the new 0/1 selection; the input is not changed
 */
export function smoothMask(m, w, h, radius) {
  const r = Math.min(Math.max(0, Math.round(Number(radius) || 0)), 100);
  if (r === 0) return Uint8Array.from(m);
  const soft = featherMask(m, w, h, r * 2);
  return Uint8Array.from(soft, (v) => (v >= 128 ? 1 : 0));
}
