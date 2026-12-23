// Non-destructive layer styles for the image editor (Photoshop's Layer Style: Drop Shadow, Outer Glow, Stroke, Color
// Overlay; Affinity's Layer Effects). Pure logic on plain typed arrays, so it is tested without a browser and the
// `style_image` chat tool uses the very same code. A style never touches the layer's own pixels: the editor keeps
// `layer.styles` and draws the result of `renderStyles` instead of the layer; remove the style and the layer is as it was.

/** The styles (shadow and glow are drawn under the layer; overlay, inner shadow, bevel and stroke over it). */
export const STYLE_KINDS = ["shadow", "glow", "stroke", "overlay", "inner", "bevel"];
/** Where a stroke sits relative to the layer's edge. */
export const STROKE_POSITIONS = ["outside", "inside", "center"];

/** The most any size, distance or blur may be (pixels); keeps the padded picture bounded. */
export const STYLE_MAX_PX = 200;
/** The most margin (pixels) added round the layer for the styles together. */
export const MAX_MARGIN = 512;

/** The settings a style starts with when it is switched on. */
const DEFAULTS = {
  shadow: { on: true, color: "#000000", opacity: 60, angle: 120, distance: 8, blur: 10, spread: 0 },
  glow: { on: true, color: "#ffee88", opacity: 70, size: 16 },
  stroke: { on: true, color: "#ffffff", opacity: 100, size: 4, position: "outside" },
  overlay: { on: true, color: "#ff0000", opacity: 50 },
  inner: { on: true, color: "#000000", opacity: 60, angle: 120, distance: 5, blur: 8 },
  bevel: { on: true, color: "#ffffff", shade: "#000000", opacity: 75, size: 10, soften: 0, angle: 120, altitude: 30, direction: "up", style: "inner" },
};

/** Ready-made looks for the fx panel (Photoshop's Styles panel): each replaces the layer's styles. */
export const STYLE_PRESETS = {
  soft: { shadow: { opacity: 45, distance: 10, blur: 24 } },
  sticker: { stroke: { color: "#ffffff", size: 10 }, shadow: { opacity: 40, distance: 6, blur: 12 } },
  neon: { glow: { color: "#33e1ff", opacity: 95, size: 28 }, stroke: { color: "#e6fdff", size: 2 } },
  pressed: { inner: { opacity: 55, distance: 4, blur: 6 } },
};

/**
 * A preset's styles as a fresh, complete styles object.
 *
 * @param name - A key of {@link STYLE_PRESETS}.
 * @returns Clean styles, or undefined for an unknown name.
 */
export function stylePreset(name) {
  return Object.hasOwn(STYLE_PRESETS, name) ? cleanStyles(STYLE_PRESETS[name]) : undefined;
}

/**
 * A fresh copy of a style's default settings.
 *
 * @param kind - One of {@link STYLE_KINDS}.
 * @returns The settings, or undefined for an unknown kind.
 */
export function defaultStyle(kind) {
  return DEFAULTS[kind] ? { ...DEFAULTS[kind] } : undefined;
}

const clamp = (v, lo, hi, dflt) => {
  const n = Number(v);
  return Number.isFinite(n) ? Math.max(lo, Math.min(hi, n)) : dflt;
};
const hexColour = (v, dflt) => (typeof v === "string" && /^#[0-9a-f]{6}$/i.test(v) ? v.toLowerCase() : dflt);

/**
 * Makes untrusted styles (a project file, a model's tool call) safe: only known kinds, plain numbers inside their
 * limits, colours as #rrggbb. Styles that are off or empty are dropped.
 *
 * @param raw - Anything.
 * @returns A clean styles object, or undefined when no style is on.
 */
export function cleanStyles(raw) {
  if (!raw || typeof raw !== "object") return undefined;
  const out = {};
  for (const k of STYLE_KINDS) {
    const s = raw[k];
    if (!s || typeof s !== "object" || s.on === false) continue;
    const d = DEFAULTS[k];
    const c = { on: true, color: hexColour(s.color, d.color), opacity: clamp(s.opacity, 0, 100, d.opacity) };
    if (k === "shadow") Object.assign(c, { angle: clamp(s.angle, -360, 360, d.angle), distance: clamp(s.distance, 0, STYLE_MAX_PX, d.distance), blur: clamp(s.blur, 0, STYLE_MAX_PX, d.blur), spread: clamp(s.spread, 0, 100, d.spread) });
    if (k === "inner") Object.assign(c, { angle: clamp(s.angle, -360, 360, d.angle), distance: clamp(s.distance, 0, STYLE_MAX_PX, d.distance), blur: clamp(s.blur, 0, STYLE_MAX_PX, d.blur) });
    if (k === "bevel") Object.assign(c, { shade: hexColour(s.shade, d.shade), size: clamp(s.size, 0, STYLE_MAX_PX, d.size), soften: clamp(s.soften, 0, 30, d.soften), angle: clamp(s.angle, -360, 360, d.angle), altitude: clamp(s.altitude, 0, 90, d.altitude), direction: s.direction === "down" ? "down" : "up", style: s.style === "outer" ? "outer" : "inner" });
    if (k === "glow") c.size = clamp(s.size, 0, STYLE_MAX_PX, d.size);
    if (k === "stroke") Object.assign(c, { size: clamp(s.size, 0, STYLE_MAX_PX, d.size), position: STROKE_POSITIONS.includes(s.position) ? s.position : d.position });
    out[k] = c;
  }
  return Object.keys(out).length ? out : undefined;
}

/**
 * Whether any style is on.
 *
 * @param styles - A layer's styles (or undefined).
 */
export const hasStyles = (styles) => !!styles && STYLE_KINDS.some((k) => styles[k]?.on);

/**
 * How many pixels the styles reach beyond the layer's own edge (so the picture can be padded to hold them).
 *
 * @param styles - A (clean) styles object.
 * @returns Pixels, 0 when nothing reaches out.
 */
export function styleMargin(styles) {
  if (!hasStyles(styles)) return 0;
  let m = 0;
  const s = styles.shadow;
  if (s?.on) m = Math.max(m, Math.ceil(s.distance + s.blur + (s.spread / 100) * s.blur));
  if (styles.glow?.on) m = Math.max(m, Math.ceil(styles.glow.size));
  if (styles.bevel?.on && styles.bevel.style === "outer") m = Math.max(m, Math.ceil(styles.bevel.size));
  if (styles.stroke?.on) m = Math.max(m, Math.ceil(styles.stroke.position === "center" ? styles.stroke.size / 2 : styles.stroke.position === "outside" ? styles.stroke.size : 0));
  return Math.min(MAX_MARGIN, m ? m + 2 : 0);
}

// ---------- distance and blur ----------

const INF = 1e20;

/** One-dimensional squared distance transform (Felzenszwalb and Huttenlocher) of `f` (length n) into `d`. */
function edt1d(f, d, n, v, z) {
  let k = 0;
  v[0] = 0;
  z[0] = -INF;
  z[1] = INF;
  for (let q = 1; q < n; q++) {
    let s = (f[q] + q * q - (f[v[k]] + v[k] * v[k])) / (2 * q - 2 * v[k]);
    while (s <= z[k]) {
      k--;
      s = (f[q] + q * q - (f[v[k]] + v[k] * v[k])) / (2 * q - 2 * v[k]);
    }
    k++;
    v[k] = q;
    z[k] = s;
    z[k + 1] = INF;
  }
  k = 0;
  for (let q = 0; q < n; q++) {
    while (z[k + 1] < q) k++;
    d[q] = (q - v[k]) * (q - v[k]) + f[v[k]];
  }
}

/**
 * Distance from every pixel to the nearest pixel where `inside` is 1 (0 on those pixels). Exact Euclidean, linear time.
 *
 * @param inside - w*h bytes, 1 = a source pixel.
 * @param w - Width.
 * @param h - Height.
 * @returns w*h distances in pixels (a large number everywhere when there is no source pixel).
 */
export function distanceTo(inside, w, h) {
  const g = new Float64Array(w * h);
  for (let i = 0; i < g.length; i++) g[i] = inside[i] ? 0 : INF;
  const n = Math.max(w, h), f = new Float64Array(n), d = new Float64Array(n), v = new Int32Array(n), z = new Float64Array(n + 1);
  for (let x = 0; x < w; x++) {
    for (let y = 0; y < h; y++) f[y] = g[y * w + x];
    edt1d(f, d, h, v, z);
    for (let y = 0; y < h; y++) g[y * w + x] = d[y];
  }
  const out = new Float32Array(w * h);
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) f[x] = g[y * w + x];
    edt1d(f, d, w, v, z);
    for (let x = 0; x < w; x++) out[y * w + x] = Math.sqrt(d[x]);
  }
  return out;
}

/** One box-blur pass along a line of `n` values `step` apart, radius r (edges count as empty), in place via `tmp`. */
function boxLine(a, start, step, n, r, tmp) {
  const size = 2 * r + 1;
  let sum = 0;
  for (let i = -r; i <= r; i++) if (i >= 0 && i < n) sum += a[start + i * step];
  for (let i = 0; i < n; i++) {
    tmp[i] = sum / size;
    const out = i - r, inn = i + r + 1;
    if (out >= 0) sum -= a[start + out * step];
    if (inn < n) sum += a[start + inn * step];
  }
  for (let i = 0; i < n; i++) a[start + i * step] = tmp[i];
}

/**
 * Gaussian-like blur (three box passes) of a 0..1 map, in place.
 *
 * @param a - w*h floats.
 * @param w - Width.
 * @param h - Height.
 * @param sigma - Standard deviation in pixels (0 = no blur).
 * @returns `a`.
 */
export function blurMap(a, w, h, sigma) {
  const r = Math.round(sigma);
  if (r < 1) return a;
  const tmp = new Float32Array(Math.max(w, h));
  for (let pass = 0; pass < 3; pass++) {
    for (let y = 0; y < h; y++) boxLine(a, y * w, 1, w, r, tmp);
    for (let x = 0; x < w; x++) boxLine(a, x, w, h, r, tmp);
  }
  return a;
}

/** Shifts a map by whole pixels (what leaves is lost, what comes in is empty). */
function shiftMap(a, w, h, dx, dy) {
  if (!dx && !dy) return a;
  const out = new Float32Array(w * h);
  for (let y = 0; y < h; y++) {
    const sy = y - dy;
    if (sy < 0 || sy >= h) continue;
    for (let x = 0; x < w; x++) {
      const sx = x - dx;
      if (sx >= 0 && sx < w) out[y * w + x] = a[sy * w + sx];
    }
  }
  return out;
}

// ---------- compositing in float ----------

const rgbOf = (hex) => [parseInt(hex.slice(1, 3), 16), parseInt(hex.slice(3, 5), 16), parseInt(hex.slice(5, 7), 16)];

/** Paints a colour through a 0..1 map (times `opacity` 0..100) over the accumulator (premultiplied floats). */
function paint(acc, map, hex, opacity) {
  const [r, g, b] = rgbOf(hex), k = opacity / 100;
  const { pr, pg, pb, pa } = acc;
  for (let i = 0; i < map.length; i++) {
    const a = Math.min(1, map[i] * k);
    if (a <= 0) continue;
    const inv = 1 - a;
    pr[i] = r * a + pr[i] * inv;
    pg[i] = g * a + pg[i] * inv;
    pb[i] = b * a + pb[i] * inv;
    pa[i] = a + pa[i] * inv;
  }
}

/** Puts the layer's own pixels over the accumulator. */
function paintPixels(acc, data) {
  const { pr, pg, pb, pa } = acc;
  for (let i = 0, p = 0; i < pa.length; i++, p += 4) {
    const a = data[p + 3] / 255;
    if (a <= 0) continue;
    const inv = 1 - a;
    pr[i] = data[p] * a + pr[i] * inv;
    pg[i] = data[p + 1] * a + pg[i] * inv;
    pb[i] = data[p + 2] * a + pb[i] * inv;
    pa[i] = a + pa[i] * inv;
  }
}

/** A ring of a distance map: 1 where the distance is at most `reach`, soft over the last pixel (anti-aliased). */
const reachMap = (dist, reach) => {
  const out = new Float32Array(dist.length);
  for (let i = 0; i < out.length; i++) out[i] = Math.max(0, Math.min(1, reach + 0.5 - dist[i]));
  return out;
};

/**
 * Inner bevel (Photoshop's Bevel & Emboss, Inner Bevel, smooth): the shape rises from its edge over `size` pixels in a
 * rounded profile, and the light from `angle` / `altitude` lightens the slopes turned to it and darkens the others.
 * The flat middle stays as it was. The edge of the picture counts as an edge of the shape. With `style` "outer" (Outer
 * Bevel) the slope lies outside the shape instead, falling from its edge over `size` pixels, and the layer itself is not shaded.
 *
 * @returns Two 0..1 maps, the highlight and the shadow.
 */
function bevelMaps(solid, cover, w, h, s) {
  const outer = s.style === "outer", bw = w + 2, open = new Uint8Array(bw * (h + 2)).fill(1);
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) if (solid[y * w + x]) open[(y + 1) * bw + x + 1] = 0;
  const dist = outer ? distanceTo(solid, w, h) : distanceTo(open, bw, h + 2);
  const height = new Float32Array(w * h);
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const d = outer ? s.size - dist[y * w + x] + 0.5 : dist[(y + 1) * bw + x + 1] - 0.5;
      const t = Math.max(0, Math.min(1, d / s.size));
      height[y * w + x] = Math.sin((t * Math.PI) / 2) * s.size * 0.8;
    }
  }
  blurMap(height, w, h, s.soften);
  const a = (s.angle * Math.PI) / 180, alt = (s.altitude * Math.PI) / 180;
  const lx = Math.cos(a) * Math.cos(alt), ly = -Math.sin(a) * Math.cos(alt), lz = Math.sin(alt);
  const sign = s.direction === "down" ? -1 : 1;
  const at = (x, y) => (x < 0 || y < 0 || x >= w || y >= h ? 0 : height[y * w + x]);
  const light = new Float32Array(w * h), dark = new Float32Array(w * h);
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const i = y * w + x;
      const amount = outer ? 1 - cover[i] : cover[i]; // where the slope shows
      if (!amount) continue;
      const gx = (sign * (at(x + 1, y) - at(x - 1, y))) / 2, gy = (sign * (at(x, y + 1) - at(x, y - 1))) / 2;
      if (!gx && !gy) continue;
      const v = (-gx * lx - gy * ly + lz) / Math.hypot(gx, gy, 1) - lz;
      if (v > 0) light[i] = Math.min(1, v / Math.max(0.2, 1 - lz)) * amount;
      else dark[i] = Math.min(1, -v / Math.max(0.2, lz)) * amount;
    }
  }
  return { light, dark };
}

/**
 * Draws the styles round and over a layer's pixels.
 *
 * Order, bottom up: drop shadow, outer glow, outside stroke, the layer, colour overlay, inner shadow, bevel, inside stroke. The result is
 * larger than the layer by {@link styleMargin} on every side; the layer's pixel (0,0) is at (margin, margin).
 *
 * @param data - The layer's RGBA bytes as they show (its mask already applied), w*h*4.
 * @param w - Width.
 * @param h - Height.
 * @param styles - A styles object (run it through {@link cleanStyles} first when it is not your own).
 * @returns The padded picture and the margin; with no style on, the layer's own bytes and margin 0.
 */
export function renderStyles(data, w, h, styles) {
  const margin = styleMargin(styles);
  if (!hasStyles(styles)) return { data: new Uint8ClampedArray(data), width: w, height: h, margin: 0 };
  const W = w + 2 * margin, H = h + 2 * margin, n = W * H;
  // The layer on the bigger canvas, and its coverage as a 0..1 map and as a yes/no map for distances.
  const padded = new Uint8ClampedArray(n * 4);
  for (let y = 0; y < h; y++) padded.set(data.subarray(y * w * 4, (y + 1) * w * 4), ((y + margin) * W + margin) * 4);
  const cover = new Float32Array(n), solid = new Uint8Array(n);
  for (let i = 0; i < n; i++) { cover[i] = padded[i * 4 + 3] / 255; solid[i] = padded[i * 4 + 3] >= 128 ? 1 : 0; }
  const acc = { pr: new Float32Array(n), pg: new Float32Array(n), pb: new Float32Array(n), pa: new Float32Array(n) };
  let outside; // distance to the layer, for spread and strokes, worked out once and only when needed
  const distOut = () => (outside ||= distanceTo(solid, W, H));
  let inside;
  const distIn = () => (inside ||= distanceTo(solid.map((v) => 1 - v), W, H));

  const sh = styles.shadow;
  if (sh?.on) {
    let m = cover;
    if (sh.spread > 0 && sh.blur > 0) {
      const grown = reachMap(distOut(), (sh.spread / 100) * sh.blur);
      m = grown.map((v, i) => Math.max(v, cover[i]));
    } else m = Float32Array.from(cover);
    blurMap(m, W, H, sh.blur / 2);
    const rad = (sh.angle * Math.PI) / 180;
    paint(acc, shiftMap(m, W, H, Math.round(-Math.cos(rad) * sh.distance), Math.round(Math.sin(rad) * sh.distance)), sh.color, sh.opacity);
  }
  const gl = styles.glow;
  if (gl?.on && gl.size > 0) {
    const m = reachMap(distOut(), gl.size * 0.35);
    blurMap(m, W, H, gl.size * 0.325);
    for (let i = 0; i < n; i++) m[i] = Math.min(1, m[i] * 1.6);
    paint(acc, m, gl.color, gl.opacity);
  }
  const st = styles.stroke;
  if (st?.on && st.size > 0) {
    const out = st.position === "outside" ? st.size : st.position === "center" ? st.size / 2 : 0;
    if (out > 0) {
      const d = distOut(), ring = reachMap(d, out);
      for (let i = 0; i < n; i++) if (solid[i]) ring[i] = 0;
      paint(acc, ring, st.color, st.opacity);
    }
  }
  paintPixels(acc, padded);
  const ov = styles.overlay;
  if (ov?.on) paint(acc, cover, ov.color, ov.opacity);
  const is = styles.inner;
  if (is?.on) {
    // Inner shadow: what the layer, moved away from the light and blurred, no longer covers.
    const rad = (is.angle * Math.PI) / 180;
    const m = Float32Array.from(shiftMap(cover, W, H, Math.round(-Math.cos(rad) * is.distance), Math.round(Math.sin(rad) * is.distance)));
    blurMap(m, W, H, is.blur / 2);
    for (let i = 0; i < n; i++) m[i] = (1 - m[i]) * cover[i];
    paint(acc, m, is.color, is.opacity);
  }
  const bv = styles.bevel;
  if (bv?.on && bv.size > 0) {
    const { light, dark } = bevelMaps(solid, cover, W, H, bv);
    paint(acc, light, bv.color, bv.opacity);
    paint(acc, dark, bv.shade, bv.opacity);
  }
  if (st?.on && st.size > 0) {
    const inn = st.position === "inside" ? st.size : st.position === "center" ? st.size / 2 : 0;
    if (inn > 0) {
      const ring = reachMap(distIn(), inn);
      for (let i = 0; i < n; i++) ring[i] = solid[i] ? ring[i] * Math.max(cover[i], 0.5) : 0;
      paint(acc, ring, st.color, st.opacity);
    }
  }
  // Back to straight (non-premultiplied) bytes.
  const out = new Uint8ClampedArray(n * 4);
  for (let i = 0, p = 0; i < n; i++, p += 4) {
    const a = acc.pa[i];
    if (a <= 0) continue;
    out[p] = acc.pr[i] / a;
    out[p + 1] = acc.pg[i] / a;
    out[p + 2] = acc.pb[i] / a;
    out[p + 3] = a * 255;
  }
  return { data: out, width: W, height: H, margin };
}
