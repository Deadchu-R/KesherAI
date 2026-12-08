import { keyExpr, type Keyframe } from "./keyframes.js";

/**
 * Colour correction for the video export. The page (plugins/video-editor/ui/color.js) edits and previews it; a test
 * keeps the two cleaners the same.
 */

/** One stretch's colour: brightness (-0.5..0.5), contrast (0.5..1.5, 1 = as it is) and saturation (0..2, 1 = as it is). */
export interface Colour {
  b?: number;
  c?: number;
  s?: number;
}

const RANGE = { b: { min: -0.5, max: 0.5, def: 0 }, c: { min: 0.5, max: 1.5, def: 1 }, s: { min: 0, max: 2, def: 1 } } as const;
const round = (x: number): number => Math.round(x * 100) / 100;

/**
 * A safe colour setting from anything sent: finite numbers only, each kept in its range, neutral values dropped.
 *
 * @param given - Untrusted input.
 * @returns The cleaned setting, or `undefined` when the stretch is left as it is.
 */
export function cleanColour(given: unknown): Colour | undefined {
  if (!given || typeof given !== "object") return undefined;
  const out: Colour = {};
  for (const n of ["b", "c", "s"] as const) {
    const v = (given as Record<string, unknown>)[n];
    if (typeof v !== "number" || !Number.isFinite(v)) continue;
    const r = RANGE[n];
    const k = round(Math.min(r.max, Math.max(r.min, v)));
    if (k !== r.def) out[n] = k;
  }
  return Object.keys(out).length ? out : undefined;
}

/** A stretch's colour over time: keys for brightness (`b`), contrast (`c`) and saturation (`s`); see keyframes.ts. */
export interface ColourKeys {
  b?: Keyframe[];
  c?: Keyframe[];
  s?: Keyframe[];
}

/** Whether a stretch has any colour curve. */
export function hasColourKeys(keys?: ColourKeys): boolean {
  return !!(keys?.b?.length || keys?.c?.length || keys?.s?.length);
}

/**
 * The FFmpeg filter for a stretch's colour (`eq`), to put after the stretch's other picture filters. A setting with
 * keys follows its curve by the stretch's time `t` (`eval=frame`, linear / ease / hold between keys, as the player
 * shows it); the others stay at the fixed value.
 *
 * @param colour - A cleaned setting.
 * @param keys - Cleaned curves for brightness, contrast and saturation (a missing one is not animated).
 * @returns `,eq=...` (numbers and FFmpeg functions only), or an empty string for an untouched stretch.
 */
export function colourFilter(colour?: Colour, keys?: ColourKeys): string {
  if (hasColourKeys(keys)) {
    const part = (n: "b" | "c" | "s", name: string, def: number): string => {
      const k = keys?.[n];
      return `${name}=${k?.length ? `'${keyExpr(k, def, "t")}'` : (colour?.[n] ?? def).toFixed(2)}`;
    };
    return `,eq=${part("b", "brightness", 0)}:${part("c", "contrast", 1)}:${part("s", "saturation", 1)}:eval=frame`;
  }
  if (!colour) return "";
  return `,eq=brightness=${(colour.b ?? 0).toFixed(2)}:contrast=${(colour.c ?? 1).toFixed(2)}:saturation=${(colour.s ?? 1).toFixed(2)}`;
}
