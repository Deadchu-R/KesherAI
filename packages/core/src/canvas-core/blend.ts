/**
 * Deterministic blend modes for linear-sRGB rgba16float pixels.
 *
 * All inputs and outputs are in linear light (0–1). No gamma correction here;
 * the renderer converts to/from sRGB only at the final output stage.
 */

export type BlendMode =
  | "normal"
  | "multiply"
  | "screen"
  | "overlay"
  | "darken"
  | "lighten"
  | "color-dodge"
  | "color-burn"
  | "hard-light"
  | "soft-light"
  | "difference"
  | "exclusion";

/** Blend a single channel pair. Backdrop and source are premultiplied by their own alpha externally. */
export function blendChannel(mode: BlendMode, b: number, s: number): number {
  switch (mode) {
    case "normal":
      return s;
    case "multiply":
      return b * s;
    case "screen":
      return b + s - b * s;
    case "overlay":
      return b < 0.5 ? 2 * b * s : 1 - 2 * (1 - b) * (1 - s);
    case "darken":
      return Math.min(b, s);
    case "lighten":
      return Math.max(b, s);
    case "color-dodge":
      return s >= 1 ? 1 : Math.min(1, b / (1 - s));
    case "color-burn":
      return s <= 0 ? 0 : Math.max(0, 1 - (1 - b) / s);
    case "hard-light":
      return s < 0.5 ? 2 * b * s : 1 - 2 * (1 - b) * (1 - s);
    case "soft-light": {
      // Pegtop's formula, deterministic and symmetric.
      const d = b < 0.5 ? 2 * b : 1 - 2 * (1 - b);
      return (1 - 2 * s) * b * b + 2 * s * b + (2 * s - 1) * (d - b);
    }
    case "difference":
      return Math.abs(b - s);
    case "exclusion":
      return b + s - 2 * b * s;
  }
}

/**
 * Composite one RGBA pixel over another using the given blend mode and opacity.
 * Inputs are straight (not premultiplied). Output is straight RGBA in [0,1].
 */
export function compositePixel(
  mode: BlendMode,
  backR: number,
  backG: number,
  backB: number,
  backA: number,
  srcR: number,
  srcG: number,
  srcB: number,
  srcA: number,
  opacity: number,
): [number, number, number, number] {
  const sa = srcA * opacity;
  if (sa <= 0) return [backR, backG, backB, backA];
  if (backA <= 0) return [srcR, srcG, srcB, sa];

  const br = blendChannel(mode, backR, srcR);
  const bg = blendChannel(mode, backG, srcG);
  const bb = blendChannel(mode, backB, srcB);

  const outA = sa + backA * (1 - sa);
  const invOutA = outA > 0 ? 1 / outA : 0;
  const outR = (br * sa + backR * backA * (1 - sa)) * invOutA;
  const outG = (bg * sa + backG * backA * (1 - sa)) * invOutA;
  const outB = (bb * sa + backB * backA * (1 - sa)) * invOutA;
  return [outR, outG, outB, outA];
}