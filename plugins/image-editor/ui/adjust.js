// Live adjustment layers (Photoshop's / Affinity's): a layer that holds a setting, not pixels. It changes
// everything under it each time the picture is drawn, so it can be edited, hidden or masked at any time.
// Pure helpers (no page access) so they are tested on their own (packages/core/src/image-adjust.test.ts).

/** The adjustments that become one CSS/canvas `filter` string. `amount` is the slider, 0-200, 100 = no change. */
export const CSS_KINDS = ["brightness", "contrast", "saturate", "hue-rotate", "grayscale", "sepia", "invert", "blur"];

/** Every kind an adjustment layer may hold (the CSS ones, and levels which is a lookup table). */
export const ADJ_KINDS = [...CSS_KINDS, "levels"];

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

/** Run a lookup table over RGBA bytes in place (alpha is left alone). */
export function applyLut(data, lut) {
  for (let i = 0; i < data.length; i += 4) {
    data[i] = lut[data[i]];
    data[i + 1] = lut[data[i + 1]];
    data[i + 2] = lut[data[i + 2]];
  }
  return data;
}

/** A new adjustment from the editor's controls; null when the kind cannot be a live layer (sharpen is pixel-only). */
export function makeAdj(kind, amount) {
  if (!ADJ_KINDS.includes(kind)) return null;
  return kind === "levels" ? { kind, black: 0, white: 255, gamma: 1 } : { kind, amount: clamp(Number(amount) || 100, 0, 200) };
}
