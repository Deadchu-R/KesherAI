/**
 * Keyframes for a text over the video: its opacity, size and place over time, between keys as the key's ease says
 * (linear by default, "ease" smooth, "hold" until the next key). The page (plugins/video-editor/ui/textkeys.js) edits
 * and previews them; this file checks what the page sent and writes the FFmpeg expressions, so the export moves the
 * text as the player did.
 *
 * Key times are seconds from the text's own start (so moving the text moves its keys with it).
 */
import { cleanKeys, keyExpr, keyValueAt, type Keyframe } from "./keyframes.js";

/** The curves of one text; a missing curve is not animated. */
export interface TextKeys {
  /** Opacity 0..1. */
  o?: Keyframe[];
  /** Size as a multiple of its own, 0.1..4. */
  s?: Keyframe[];
  /** Place across, as a share of the frame's width from where it is (-1..1). */
  x?: Keyframe[];
  /** Place down, as a share of the frame's height from where it is (-1..1). */
  y?: Keyframe[];
}

/** The name of a curve. */
export type TextKeyProp = keyof TextKeys;

/** What each curve may hold: `[min, max, value when not animated]`. */
export const TEXT_KEY_RANGES: Record<TextKeyProp, readonly [number, number, number]> = { o: [0, 1, 1], s: [0.1, 4, 1], x: [-1, 1, 0], y: [-1, 1, 0] };

/**
 * Safe text keys from anything sent: every curve checked (values in range, eases kept, sorted), keys inside the
 * text's time, a curve that does nothing dropped.
 *
 * @param given - Untrusted input.
 * @param duration - How long the text shows, in seconds.
 * @returns The cleaned curves (possibly empty).
 */
export function cleanTextKeys(given: unknown, duration: number): TextKeys {
  const g = (given && typeof given === "object" ? given : {}) as Record<string, unknown>;
  const out: TextKeys = {};
  for (const p of Object.keys(TEXT_KEY_RANGES) as TextKeyProp[]) {
    const [min, max, rest] = TEXT_KEY_RANGES[p];
    const keys = cleanKeys(g[p], min, max).filter((k) => !Number.isFinite(duration) || k.t <= duration);
    if (keys.some((k) => k.v !== rest)) out[p] = keys;
  }
  return out;
}

/**
 * How the text looks `rel` seconds after its start.
 *
 * @param keys - Cleaned curves.
 * @param rel - Seconds from the text's start.
 * @returns `o` opacity, `s` size, `x` and `y` place (shares of the frame).
 */
export function textKeysAt(keys: TextKeys, rel: number): Record<TextKeyProp, number> {
  const v = (p: TextKeyProp) => keyValueAt(keys[p] ?? [], rel, TEXT_KEY_RANGES[p][2]);
  return { o: v("o"), s: v("s"), x: v("x"), y: v("y") };
}

/**
 * The FFmpeg expressions of the curves in time of the edit (the keys moved by the text's start), only for the curves
 * that exist. Opacity is for `geq` (variable `T`); size and place for `scale` and `overlay` (variable `t`).
 */
export function textKeysExpr(keys: TextKeys, start: number): { o?: string; s?: string; x?: string; y?: string } {
  const shift = (ks: Keyframe[]) => ks.map((k) => ({ ...k, t: k.t + start }));
  return {
    ...(keys.o?.length ? { o: keyExpr(shift(keys.o), 1, "T") } : {}),
    ...(keys.s?.length ? { s: keyExpr(shift(keys.s), 1, "t") } : {}),
    ...(keys.x?.length ? { x: keyExpr(shift(keys.x), 0, "t") } : {}),
    ...(keys.y?.length ? { y: keyExpr(shift(keys.y), 0, "t") } : {}),
  };
}
