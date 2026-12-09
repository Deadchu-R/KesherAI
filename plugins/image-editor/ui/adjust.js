// Live adjustment layers (Photoshop's / Affinity's): a layer that holds a setting, not pixels. It changes
// everything under it each time the picture is drawn, so it can be edited, hidden or masked at any time.
// Pure helpers (no page access) so they are tested on their own (packages/core/src/image-adjust.test.ts).

/** The adjustments that become one CSS/canvas `filter` string. `amount` is the slider, 0-200, 100 = no change. */
export const CSS_KINDS = ["brightness", "contrast", "saturate", "hue-rotate", "grayscale", "sepia", "invert", "blur"];

/** The tone adjustments driven by the same slider as a lookup table: an S-curve, and lifting shadows / recovering highlights. */
export const TONE_KINDS = ["curves", "shadows", "highlights"];

/** The colour adjustments that work per pixel (they need the pixel's own colour): vibrance and warmth. Same 0-200 slider. */
export const COLOR_KINDS = ["vibrance", "warmth"];

/**
 * The one-tap automatic fixes (Photoshop's Auto Tone / Auto Color, Affinity's Auto Levels / Auto White Balance), worked out
 * from the picture's own pixels, no model: they can only be applied (the table depends on the pixels under them).
 */
export const AUTO_KINDS = ["autotone", "autocolor", "autowhite"];

/** Every kind an adjustment layer may hold (the CSS ones, levels which is a lookup table, the tone ones and the colour ones). */
export const ADJ_KINDS = [...CSS_KINDS, "levels", ...TONE_KINDS, ...COLOR_KINDS];

const clamp = (v, lo, hi) => Math.min(hi, Math.max(lo, v));

/**
 * The canvas `filter` for a CSS-kind adjustment, or null when it is another kind, unknown, or kept to one colour range.
 * Same mapping as the editor's destructive filter, so Apply and an adjustment layer look the same.
 * @param {{kind: string, amount: number}} adj
 */
export function adjFilter(adj) {
  if (!adj || !CSS_KINDS.includes(adj.kind) || adjRange(adj)) return null;
  const a = clamp(Number(adj.amount) || 0, 0, 200);
  switch (adj.kind) {
    case "hue-rotate": return `hue-rotate(${Math.round(a * 1.8)}deg)`;
    case "blur": return `blur(${(a / 20).toFixed(1)}px)`;
    case "grayscale":
    case "sepia":
    case "invert": return `${adj.kind}(${Math.min(100, a)}%)`;
    default: return `${adj.kind}(${a}%)`;
  }
}

/**
 * The CSS-kind adjustments (not blur) as one colour matrix, the way the CSS filter spec defines them, so the graphics card can
 * do what `adjFilter` asks of the canvas: new red / green / blue = rows . (r, g, b) + offset * 255, then clamped.
 * Null for blur (it needs neighbours), a colour-range adjustment, or any other kind: those stay on the canvas path.
 * @param {{kind: string, amount: number}} adj
 * @returns {{rows: number[], offset: number[]} | null}  rows = 9 numbers, row by row; offset = 3 numbers (0-1 scale)
 */
export function adjMatrix(adj) {
  if (!adj || adj.kind === "blur" || !CSS_KINDS.includes(adj.kind) || adjRange(adj)) return null;
  const a = clamp(Number(adj.amount) || 0, 0, 200) / 100;
  const p = Math.min(1, a); // grayscale, sepia and invert stop at 100 %
  switch (adj.kind) {
    case "brightness": return { rows: [a, 0, 0, 0, a, 0, 0, 0, a], offset: [0, 0, 0] };
    case "contrast": { const o = 0.5 - 0.5 * a; return { rows: [a, 0, 0, 0, a, 0, 0, 0, a], offset: [o, o, o] }; }
    case "invert": { const k = 1 - 2 * p; return { rows: [k, 0, 0, 0, k, 0, 0, 0, k], offset: [p, p, p] }; }
    case "saturate": return { rows: [
      0.213 + 0.787 * a, 0.715 - 0.715 * a, 0.072 - 0.072 * a,
      0.213 - 0.213 * a, 0.715 + 0.285 * a, 0.072 - 0.072 * a,
      0.213 - 0.213 * a, 0.715 - 0.715 * a, 0.072 + 0.928 * a], offset: [0, 0, 0] };
    case "grayscale": { const k = 1 - p; return { rows: [
      0.2126 + 0.7874 * k, 0.7152 - 0.7152 * k, 0.0722 - 0.0722 * k,
      0.2126 - 0.2126 * k, 0.7152 + 0.2848 * k, 0.0722 - 0.0722 * k,
      0.2126 - 0.2126 * k, 0.7152 - 0.7152 * k, 0.0722 + 0.9278 * k], offset: [0, 0, 0] }; }
    case "sepia": { const k = 1 - p; return { rows: [
      0.393 + 0.607 * k, 0.769 - 0.769 * k, 0.189 - 0.189 * k,
      0.349 - 0.349 * k, 0.686 + 0.314 * k, 0.168 - 0.168 * k,
      0.272 - 0.272 * k, 0.534 - 0.534 * k, 0.131 + 0.869 * k], offset: [0, 0, 0] }; }
    default: { // hue-rotate, the same angle adjFilter gives the canvas
      const t = (Math.round(a * 100 * 1.8) * Math.PI) / 180, c = Math.cos(t), s = Math.sin(t);
      return { rows: [
        0.213 + c * 0.787 - s * 0.213, 0.715 - c * 0.715 - s * 0.715, 0.072 - c * 0.072 + s * 0.928,
        0.213 - c * 0.213 + s * 0.143, 0.715 + c * 0.285 + s * 0.140, 0.072 - c * 0.072 - s * 0.283,
        0.213 - c * 0.213 - s * 0.787, 0.715 - c * 0.715 + s * 0.715, 0.072 + c * 0.928 + s * 0.072], offset: [0, 0, 0] };
    }
  }
}

/**
 * A 256-entry lookup table for Levels: input black point, white point and a midtone gamma.
 * @param {number} black 0-254  @param {number} white 1-255  @param {number} gamma 0.1-5 (1 = no change; above 1 brightens)
 * @returns {Uint8ClampedArray}
 */
export function levelsLut(black, white, gamma) {
  const b = clamp(Math.round(black) || 0, 0, 254);
  const w = clamp(Math.round(white) || 255, b + 1, 255);
  const g = clamp(Number(gamma) || 1, 0.1, 5);
  const lut = new Uint8ClampedArray(256);
  for (let i = 0; i < 256; i++) lut[i] = Math.round(255 * Math.pow(clamp((i - b) / (w - b), 0, 1), 1 / g));
  return lut;
}

/**
 * A 256-entry lookup table for a tone adjustment, from the slider (0-200, 100 = no change).
 * `curves`: above 100 an S-curve (more contrast in the middle), below 100 the flatter opposite.
 * `shadows`: above 100 lifts the dark tones. `highlights`: above 100 pulls the bright tones down (recovery).
 * Every table stays rising, so no tone flips.
 * @param {string} kind  @param {number} amount
 * @returns {Uint8ClampedArray}
 */
export function toneLut(kind, amount) {
  const s = (clamp(Number(amount) || 0, 0, 200) - 100) / 100;
  const lut = new Uint8ClampedArray(256);
  for (let i = 0; i < 256; i++) {
    const x = i / 255;
    let y = x;
    if (kind === "curves") y = x + s * (x * x * (3 - 2 * x) - x);
    else if (kind === "shadows") y = x + s * 1.5 * x * (1 - x) * (1 - x);
    else if (kind === "highlights") y = x - s * 1.5 * x * x * (1 - x);
    lut[i] = Math.round(255 * clamp(y, 0, 1));
  }
  return lut;
}

/** The most points a free-drawn curve keeps (Photoshop allows 16 too). */
export const CURVE_MAX_POINTS = 16;

/**
 * A free-drawn curve's points from anything (a project file is not trusted): pairs of numbers 0-255, rounded, in
 * input order, one point per input value, at most CURVE_MAX_POINTS. Null when fewer than two points are left.
 * @param {unknown} points  e.g. [[0, 0], [64, 40], [255, 255]]
 * @returns {number[][] | null}
 */
export function cleanCurve(points) {
  if (!Array.isArray(points)) return null;
  const byX = new Map();
  for (const p of points.slice(0, 64)) {
    if (!Array.isArray(p) || p.length !== 2) continue;
    const x = Number(p[0]), y = Number(p[1]);
    if (!Number.isFinite(x) || !Number.isFinite(y)) continue;
    byX.set(clamp(Math.round(x), 0, 255), clamp(Math.round(y), 0, 255));
  }
  const out = [...byX].sort((a, b) => a[0] - b[0]).slice(0, CURVE_MAX_POINTS);
  return out.length >= 2 ? out : null;
}

/** True when the points are just the straight line from black to white (nothing to change). */
export function curveIsIdentity(points) {
  const p = cleanCurve(points);
  return !p || (p.every(([x, y]) => x === y) && p[0][0] === 0 && p[p.length - 1][0] === 255);
}

/**
 * A 256-entry lookup table through a free-drawn curve's points, like Photoshop's and Affinity's Curves: a smooth
 * line (monotone cubic, Fritsch-Carlson) through every point that never swings above or below its neighbours, so a
 * point cannot make the tones ring; flat before the first point and after the last one.
 * @param {unknown} points  see cleanCurve; invalid points give the straight line
 * @returns {Uint8ClampedArray}
 */
export function curvePointsLut(points) {
  const p = cleanCurve(points) || [[0, 0], [255, 255]];
  const n = p.length;
  const d = []; // slope of each segment
  for (let i = 0; i < n - 1; i++) d.push((p[i + 1][1] - p[i][1]) / (p[i + 1][0] - p[i][0]));
  const m = [d[0]]; // tangent at each point
  for (let i = 1; i < n - 1; i++) m.push(d[i - 1] * d[i] <= 0 ? 0 : (d[i - 1] + d[i]) / 2);
  m.push(d[n - 2]);
  for (let i = 0; i < n - 1; i++) {
    if (d[i] === 0) { m[i] = 0; m[i + 1] = 0; continue; }
    const a = m[i] / d[i], b = m[i + 1] / d[i], h = a * a + b * b;
    if (h > 9) { const t = 3 / Math.sqrt(h); m[i] = t * a * d[i]; m[i + 1] = t * b * d[i]; }
  }
  const lut = new Uint8ClampedArray(256);
  let seg = 0;
  for (let x = 0; x < 256; x++) {
    if (x <= p[0][0]) { lut[x] = p[0][1]; continue; }
    if (x >= p[n - 1][0]) { lut[x] = p[n - 1][1]; continue; }
    while (x > p[seg + 1][0]) seg++;
    const [x0, y0] = p[seg], [x1, y1] = p[seg + 1], w = x1 - x0, t = (x - x0) / w;
    const t2 = t * t, t3 = t2 * t;
    lut[x] = Math.round((2 * t3 - 3 * t2 + 1) * y0 + (t3 - 2 * t2 + t) * w * m[seg] + (-2 * t3 + 3 * t2) * y1 + (t3 - t2) * w * m[seg + 1]);
  }
  return lut;
}

/**
 * The lookup table of a tone adjustment layer: its free-drawn points when it is a `curves` layer that has them,
 * otherwise the slider's table (toneLut).
 * @param {{kind: string, amount?: number, points?: unknown}} adj
 * @returns {Uint8ClampedArray}
 */
export function adjToneLut(adj) {
  if (adj.kind !== "curves") return toneLut(adj.kind, adj.amount);
  if (cleanCurve(adj.points)) return curvePointsLut(adj.points);
  // Curves drawn only on red, green or blue: the RGB curve is then the straight line, not the slider's S-curve.
  return cleanChannels(adj.channels) ? curvePointsLut(null) : toneLut(adj.kind, adj.amount);
}

/** The colour channels that can have their own curve (Photoshop's and Affinity's Red / Green / Blue in Curves). */
export const CURVE_CHANNELS = ["r", "g", "b"];

/**
 * The per-channel curves of a curves layer from anything (a project file is not trusted): only r, g and b, each
 * cleaned by cleanCurve, and only when it really changes something. Null when none is left.
 * @param {unknown} channels  e.g. { r: [[0, 0], [128, 150], [255, 255]] }
 * @returns {{r?: number[][], g?: number[][], b?: number[][]} | null}
 */
export function cleanChannels(channels) {
  if (!channels || typeof channels !== "object") return null;
  const out = {};
  for (const c of CURVE_CHANNELS) {
    const pts = Object.hasOwn(channels, c) && !curveIsIdentity(channels[c]) ? cleanCurve(channels[c]) : null;
    if (pts) out[c] = pts;
  }
  return Object.keys(out).length ? out : null;
}

/**
 * The red, green and blue lookup tables of a tone adjustment layer. Each channel's own curve runs first, then the
 * RGB curve (adjToneLut) over it, as in Photoshop. With no channel curves all three are the same table.
 * @param {{kind: string, amount?: number, points?: unknown, channels?: unknown}} adj
 * @returns {Uint8ClampedArray[]}  [red, green, blue]
 */
export function adjToneLuts(adj) {
  const master = adjToneLut(adj);
  const ch = adj.kind === "curves" ? cleanChannels(adj.channels) : null;
  if (!ch) return [master, master, master];
  return CURVE_CHANNELS.map((c) => {
    if (!ch[c]) return master;
    const own = curvePointsLut(ch[c]);
    return own.map((v) => master[v]);
  });
}

/**
 * Run a lookup table over RGBA bytes in place (alpha is left alone).
 * @param {Uint8ClampedArray} data
 * @param {Uint8ClampedArray | Uint8ClampedArray[]} lut  one table for all three colours, or [red, green, blue] tables
 */
export function applyLut(data, lut) {
  const [lr, lg, lb] = Array.isArray(lut) ? lut : [lut, lut, lut];
  for (let i = 0; i < data.length; i += 4) {
    data[i] = lr[data[i]];
    data[i + 1] = lg[data[i + 1]];
    data[i + 2] = lb[data[i + 2]];
  }
  return data;
}

/**
 * Run a per-pixel colour adjustment over RGBA bytes in place (alpha is left alone); 100 on the slider = no change.
 * `vibrance`: like saturation but gentle on colours that are already strong (so skin and skies do not burn), and
 * above 100 it lifts the dull colours most; below 100 it mutes the dull colours first.
 * `warmth`: above 100 warmer (more red, less blue), below 100 cooler; green stays, so the grey axis tilts, not the whole picture.
 * @param {Uint8ClampedArray} data RGBA bytes  @param {string} kind  @param {number} amount 0-200
 * @returns {Uint8ClampedArray} the same array
 */
export function colorPixels(data, kind, amount) {
  const s = (clamp(Number(amount) || 0, 0, 200) - 100) / 100;
  if (s === 0 || !COLOR_KINDS.includes(kind)) return data;
  for (let i = 0; i < data.length; i += 4) {
    const r = data[i], g = data[i + 1], b = data[i + 2];
    if (kind === "warmth") {
      data[i] = r + s * 40;
      data[i + 2] = b - s * 40;
    } else {
      const max = Math.max(r, g, b);
      const sat = max === 0 ? 0 : (max - Math.min(r, g, b)) / max;
      const k = 1 + s * (1 - sat);
      const grey = 0.299 * r + 0.587 * g + 0.114 * b;
      data[i] = grey + (r - grey) * k;
      data[i + 1] = grey + (g - grey) * k;
      data[i + 2] = grey + (b - grey) * k;
    }
  }
  return data;
}

/**
 * The colour ranges of Photoshop's Hue/Saturation and Affinity's HSL (instead of "Master" = the whole picture),
 * in hue order: reds at 0°, then every 60°.
 */
export const COLOR_RANGES = ["reds", "yellows", "greens", "cyans", "blues", "magentas"];

/** The kinds that can work on one colour range only (Hue/Saturation/Lightness); the same slider as on the whole picture. */
export const RANGE_KINDS = ["brightness", "saturate", "hue-rotate"];

/** The adjustment's colour range when it works on one (a known range on a kind that takes one), else null = the whole picture. */
export function adjRange(adj) {
  return adj && RANGE_KINDS.includes(adj.kind) && COLOR_RANGES.includes(adj.range) ? adj.range : null;
}

/**
 * How much a pixel belongs to a colour range, 0-1: full within 15° of the range's hue, fading out by 45° (so the
 * edge between two ranges has no hard line), and less on dull pixels (greys, whites and blacks have no colour to pick).
 * @param {number} r  @param {number} g  @param {number} b 0-255  @param {string} range one of COLOR_RANGES
 */
export function rangeWeight(r, g, b, range) {
  const idx = COLOR_RANGES.indexOf(range);
  const max = Math.max(r, g, b), min = Math.min(r, g, b), c = max - min;
  if (idx < 0 || c === 0) return 0;
  let h = max === r ? (g - b) / c : max === g ? (b - r) / c + 2 : (r - g) / c + 4;
  h = ((h * 60) % 360 + 360) % 360;
  const d = Math.abs(((h - idx * 60 + 540) % 360) - 180);
  const hueW = d <= 15 ? 1 : d >= 45 ? 0 : (45 - d) / 30;
  return hueW * Math.min(1, (c / 255) * 5);
}

/** Turn RGB (0-255) around the grey axis by `deg` degrees: the same hue turn as CSS `hue-rotate`, so both match. */
function hueTurn(r, g, b, deg) {
  const a = (deg * Math.PI) / 180, cos = Math.cos(a), sin = Math.sin(a);
  return [
    r * (0.213 + cos * 0.787 - sin * 0.213) + g * (0.715 - cos * 0.715 - sin * 0.715) + b * (0.072 - cos * 0.072 + sin * 0.928),
    r * (0.213 - cos * 0.213 + sin * 0.143) + g * (0.715 + cos * 0.285 + sin * 0.140) + b * (0.072 - cos * 0.072 - sin * 0.283),
    r * (0.213 - cos * 0.213 - sin * 0.787) + g * (0.715 - cos * 0.715 + sin * 0.715) + b * (0.072 + cos * 0.928 + sin * 0.072),
  ];
}

/**
 * Hue, saturation or lightness of one colour range only, over RGBA bytes in place (alpha is left alone). The slider
 * means what it means for the whole picture (`brightness` and `saturate`: 100 = no change; `hue-rotate`: amount × 1.8°),
 * scaled per pixel by `rangeWeight`, so the other colours and the greys stay as they are.
 * @param {Uint8ClampedArray} data RGBA bytes  @param {string} kind one of RANGE_KINDS  @param {string} range one of COLOR_RANGES
 * @param {number} amount 0-200
 * @returns {Uint8ClampedArray} the same array
 */
export function rangePixels(data, kind, range, amount) {
  const a = clamp(Number(amount) || 0, 0, 200);
  if (!RANGE_KINDS.includes(kind) || !COLOR_RANGES.includes(range)) return data;
  if (kind !== "hue-rotate" && a === 100) return data;
  for (let i = 0; i < data.length; i += 4) {
    const r = data[i], g = data[i + 1], b = data[i + 2];
    const w = rangeWeight(r, g, b, range);
    if (w === 0) continue;
    if (kind === "hue-rotate") {
      const [nr, ng, nb] = hueTurn(r, g, b, a * 1.8 * w);
      data[i] = nr; data[i + 1] = ng; data[i + 2] = nb;
    } else if (kind === "brightness") {
      const k = 1 + w * (a / 100 - 1);
      data[i] = r * k; data[i + 1] = g * k; data[i + 2] = b * k;
    } else {
      const k = 1 + w * (a / 100 - 1);
      const grey = 0.299 * r + 0.587 * g + 0.114 * b;
      data[i] = grey + (r - grey) * k; data[i + 1] = grey + (g - grey) * k; data[i + 2] = grey + (b - grey) * k;
    }
  }
  return data;
}

/**
 * A new adjustment from the editor's controls; null when the kind cannot be a live layer (sharpen is pixel-only).
 * `range` (one of COLOR_RANGES) keeps a Hue/Saturation/Lightness adjustment to one colour; anything else = the whole picture.
 * `points` (see cleanCurve) gives a `curves` layer a free-drawn curve instead of the slider's S-curve, and
 * `channels` (see cleanChannels) its own red, green and blue curves.
 */
export function makeAdj(kind, amount, range, points, channels) {
  if (!ADJ_KINDS.includes(kind)) return null;
  if (kind === "levels") return { kind, black: 0, white: 255, gamma: 1 };
  const adj = { kind, amount: clamp(Number(amount) || 100, 0, 200) };
  const curve = kind === "curves" && !curveIsIdentity(points) ? cleanCurve(points) : null;
  if (curve) adj.points = curve;
  const ch = kind === "curves" ? cleanChannels(channels) : null;
  if (ch) adj.channels = ch;
  const r = adjRange({ kind, range });
  return r ? { ...adj, range: r } : adj;
}

/**
 * The layer that a clipped layer is clipped to (Photoshop's "Create Clipping Mask", Affinity's "Clip to layer below"):
 * the nearest layer under it that is not itself clipped, so several clipped layers in a row all act on the same base.
 * An adjustment layer is clipped when its `adj.clip` is true, a picture layer when its `clip` is true.
 * @param {{clip?: boolean, adj?: {clip?: boolean}}[]} layers the stack, bottom first
 * @param {number} i the clipped layer's place
 * @returns {number} the base layer's place, or -1 when the layer is not clipped or has nothing under it
 */
export function clipBase(layers, i) {
  if (!isClipped(layers[i])) return -1;
  for (let j = i - 1; j >= 0; j--) if (!isClipped(layers[j])) return j;
  return -1;
}

/**
 * Whether a layer is clipped to the one under it.
 * @param {{clip?: boolean, adj?: {clip?: boolean}} | undefined} layer a layer
 * @returns {boolean} true for a clipped picture layer or a clipped adjustment layer
 */
export function isClipped(layer) {
  return !!(layer?.adj ? layer.adj.clip : layer?.clip);
}

/**
 * The layers a base carries: the run of clipped layers right above it (what moves, hides or shows with it).
 * @param {{clip?: boolean, adj?: {clip?: boolean}}[]} layers the stack, bottom first
 * @param {number} base the base layer's place
 * @returns {number[]} the places of the clipped layers above it, bottom first (empty for a layer that is itself clipped)
 */
export function clippedAbove(layers, base) {
  const out = [];
  if (isClipped(layers[base])) return out;
  for (let j = base + 1; j < layers.length && isClipped(layers[j]); j++) out.push(j);
  return out;
}

/** The share of pixels at each end that the automatic levels let clip (so one stray pixel does not stop the stretch). */
const AUTO_CLIP = 0.005;

/** The lowest and highest level of a 256-bin histogram once `clip` of the `total` pixels is let go at each end. */
function histEnds(hist, total, clip) {
  const cut = total * clip;
  let lo = 0, hi = 255, n = 0;
  for (; lo < 255; lo++) { n += hist[lo]; if (n > cut) break; }
  n = 0;
  for (; hi > 0; hi--) { n += hist[hi]; if (n > cut) break; }
  return [lo, hi];
}

/** Table that stretches [lo, hi] to 0-255, with `gamma` (above 1 brightens); the identity when the range is too narrow to trust. */
function stretchLut(lo, hi, gamma) {
  if (hi - lo < 16) return levelsLut(0, 255, 1);
  return levelsLut(lo, hi, gamma);
}

/**
 * The lookup tables [red, green, blue] of an automatic fix, worked out from RGBA bytes (fully transparent pixels are
 * ignored; a big picture is sampled, so it stays fast). The result is blended with "no change" by `amount`
 * (0-200, 100 = the full fix; above 100 pushes further, never past the table's ends).
 * - `autotone`: one black and white point for all three colours from the brightness (0.5% clipped at each end), and a mild
 *   gamma that moves the average brightness towards the middle; colours keep their balance (Auto Contrast).
 * - `autocolor`: each colour stretched on its own, which also removes a colour cast (Auto Color / Auto Levels).
 * - `autowhite`: gray-world white balance: each colour is scaled so the three averages meet.
 * @param {Uint8ClampedArray} data RGBA bytes  @param {string} kind  @param {number} [amount]
 * @returns {Uint8ClampedArray[]} three tables of 256 entries
 */
export function autoLuts(data, kind, amount = 100) {
  const hist = [new Uint32Array(256), new Uint32Array(256), new Uint32Array(256)], luma = new Uint32Array(256), sum = [0, 0, 0];
  const step = 4 * Math.max(1, Math.floor(data.length / 4 / 1_000_000));
  let n = 0;
  for (let i = 0; i < data.length; i += step) {
    if (data[i + 3] === 0) continue;
    const r = data[i], g = data[i + 1], b = data[i + 2];
    hist[0][r]++; hist[1][g]++; hist[2][b]++;
    luma[Math.round(0.299 * r + 0.587 * g + 0.114 * b)]++;
    sum[0] += r; sum[1] += g; sum[2] += b;
    n++;
  }
  const same = () => [0, 1, 2].map(() => levelsLut(0, 255, 1));
  if (!AUTO_KINDS.includes(kind) || n === 0) return same();
  let tables;
  if (kind === "autocolor") {
    tables = hist.map((h) => { const [lo, hi] = histEnds(h, n, AUTO_CLIP); return stretchLut(lo, hi, 1); });
  } else if (kind === "autotone") {
    const [lo, hi] = histEnds(luma, n, AUTO_CLIP);
    let mean = 0;
    for (let i = 0; i < 256; i++) mean += i * luma[i];
    const mid = clamp((mean / n - lo) / Math.max(1, hi - lo), 0.05, 0.95);
    const gamma = clamp(Math.log(mid) / Math.log(0.5), 0.8, 1.25);
    const t = stretchLut(lo, hi, gamma);
    tables = [t, t, t];
  } else {
    const mean = sum.map((v) => v / n), grey = (mean[0] + mean[1] + mean[2]) / 3;
    tables = mean.map((m) => { const gain = m > 1 ? clamp(grey / m, 0.5, 2) : 1; const t = new Uint8ClampedArray(256); for (let i = 0; i < 256; i++) t[i] = Math.round(clamp(i * gain, 0, 255)); return t; });
  }
  const k = clamp(Number(amount) / 100, 0, 2);
  return tables.map((t) => { const out = new Uint8ClampedArray(256); for (let i = 0; i < 256; i++) out[i] = Math.round(clamp(i + (t[i] - i) * k, 0, 255)); return out; });
}
