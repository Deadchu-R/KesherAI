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

/**
 * The FFmpeg filter for a stretch's colour (`eq`), to put after the stretch's other picture filters.
 *
 * @param colour - A cleaned setting.
 * @returns `,eq=...` (numbers only), or an empty string for an untouched stretch.
 */
export function colourFilter(colour?: Colour): string {
  if (!colour) return "";
  return `,eq=brightness=${(colour.b ?? 0).toFixed(2)}:contrast=${(colour.c ?? 1).toFixed(2)}:saturation=${(colour.s ?? 1).toFixed(2)}`;
}
