// Live adjustment layers (Photoshop's / Affinity's): a layer that holds a setting, not pixels. It changes
// everything under it each time the picture is drawn, so it can be edited, hidden or masked at any time.
// Pure helpers (no page access) so they are tested on their own (packages/core/src/image-adjust.test.ts).

/** The adjustments that become one CSS/canvas `filter` string. `amount` is the slider, 0-200, 100 = no change. */
export const CSS_KINDS = ["brightness", "contrast", "saturate", "hue-rotate", "grayscale", "sepia", "invert", "blur"];

/** The tone adjustments driven by the same slider as a lookup table: an S-curve, and lifting shadows / recovering highlights. */
export const TONE_KINDS = ["curves", "shadows", "highlights"];

/** The colour adjustments that work per pixel (they need the pixel's own colour): vibrance and warmth. Same 0-200 slider. */
export const COLOR_KINDS = ["vibrance", "warmth"];

/** Every kind an adjustment layer may hold (the CSS ones, levels which is a lookup table, the tone ones and the colour ones). */
export const ADJ_KINDS = [...CSS_KINDS, "levels", ...TONE_KINDS, ...COLOR_KINDS];

const clamp = (v, lo, hi) => Math.min(hi, Math.max(lo, v));

/**
 * The canvas `filter` for a CSS-kind adjustment, or null when it is another kind or unknown.
 * Same mapping as the editor's destructive filter, so Apply and an adjustment layer look the same.
 * @param {{kind: string, amount: number}} adj
 */
export function adjFilter(adj) {
  if (!adj || !CSS_KINDS.includes(adj.kind)) return null;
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

/** Run a lookup table over RGBA bytes in place (alpha is left alone). */
export function applyLut(data, lut) {
  for (let i = 0; i < data.length; i += 4) {
    data[i] = lut[data[i]];
    data[i + 1] = lut[data[i + 1]];
    data[i + 2] = lut[data[i + 2]];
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

/** A new adjustment from the editor's controls; null when the kind cannot be a live layer (sharpen is pixel-only). */
export function makeAdj(kind, amount) {
  if (!ADJ_KINDS.includes(kind)) return null;
  return kind === "levels" ? { kind, black: 0, white: 255, gamma: 1 } : { kind, amount: clamp(Number(amount) || 100, 0, 200) };
}
