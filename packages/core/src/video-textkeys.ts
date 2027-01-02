/**
 * Keyframes for a text over the video: its opacity, size and place over time, linear between keys (CapCut's and
 * Premiere's text keyframes). The page (plugins/video-editor/ui/textkeys.js) edits and previews them; this file checks
 * what the page sent and writes the FFmpeg expressions, so the export moves the text as the player did.
 *
 * Key times are seconds from the text's own start (so moving the text moves its keys with it).
 */
import { cleanKeys, keyExpr, keyValueAt, type Keyframe } from "./keyframes.js";

/** How a text key goes on to the next one; a key with none (or "linear") is a straight line. */
export type TextEase = "linear" | "ease-in" | "ease-out" | "ease-in-out" | "hold";

const TEXT_EASES: readonly string[] = ["ease-in", "ease-out", "ease-in-out", "hold"];
/** A segment with a curve that keyframes.ts has no name for is cut in this many straight pieces (same in the page and the export). */
const STEPS = 16;

/** One key of a text curve: `t` seconds from the text's start, value `v`, `ease` is the way to the next key. */
export interface TextKey {
  t: number;
  v: number;
  ease?: TextEase;
}

/** The curves of one text; a missing curve is not animated. */
export interface TextKeys {
  /** Opacity 0..1. */
  o?: TextKey[];
  /** Size as a multiple of its own, 0.1..4. */
  s?: TextKey[];
  /** Place across, as a share of the frame's width from where it is (-1..1). */
  x?: TextKey[];
  /** Place down, as a share of the frame's height from where it is (-1..1). */
  y?: TextKey[];
}

/** The name of a curve. */
export type TextKeyProp = keyof TextKeys;

/** What each curve may hold: `[min, max, value when not animated]`. */
export const TEXT_KEY_RANGES: Record<TextKeyProp, readonly [number, number, number]> = { o: [0, 1, 1], s: [0.1, 4, 1], x: [-1, 1, 0], y: [-1, 1, 0] };

/**
 * Safe text keys from anything sent: every curve checked (values in range, linear, sorted), keys inside the text's time,
 * a curve that does nothing dropped.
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
    // cleanKeys knows only "ease" and "hold", so the text easings are read from what was sent, by key time.
    const eases = new Map<number, string>();
    if (Array.isArray(g[p])) for (const r of g[p] as Array<Record<string, unknown> | null>) if (typeof r?.t === "number" && typeof r.ease === "string" && TEXT_EASES.includes(r.ease)) eases.set(Math.round(r.t * 1000) / 1000, r.ease);
    const keys = cleanKeys(g[p], min, max).filter((k) => !Number.isFinite(duration) || k.t <= duration).map((k): TextKey => {
      const e = eases.get(k.t);
      return e ? { t: k.t, v: k.v, ease: e as TextEase } : { t: k.t, v: k.v };
    });
    if (keys.some((k) => k.v !== rest)) out[p] = keys;
  }
  return out;
}

/**
 * The curve as keyframes.ts keys: "ease-in-out" and "hold" are its own, "ease-in" and "ease-out" are cut in straight
 * pieces. The preview and the export both read this, so they match.
 */
function plain(keys: readonly TextKey[]): Keyframe[] {
  const out: Keyframe[] = [];
  keys.forEach((k, i) => {
    const b = keys[i + 1];
    if (k.ease === "hold") out.push({ t: k.t, v: k.v, ease: "hold" });
    else if (k.ease === "ease-in-out") out.push({ t: k.t, v: k.v, ease: "ease" });
    else if ((k.ease === "ease-in" || k.ease === "ease-out") && b) {
      for (let j = 0; j < STEPS; j++) {
        const u = j / STEPS;
        const w = k.ease === "ease-in" ? u * u : 1 - (1 - u) * (1 - u);
        out.push({ t: k.t + (b.t - k.t) * u, v: k.v + (b.v - k.v) * w });
      }
    } else out.push({ t: k.t, v: k.v });
  });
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
  const v = (p: TextKeyProp) => keyValueAt(plain(keys[p] ?? []), rel, TEXT_KEY_RANGES[p][2]);
  return { o: v("o"), s: v("s"), x: v("x"), y: v("y") };
}

/**
 * The FFmpeg expressions of the curves in time of the edit (the keys moved by the text's start), only for the curves
 * that exist. Opacity is for `geq` (variable `T`); size and place for `scale` and `overlay` (variable `t`).
 */
export function textKeysExpr(keys: TextKeys, start: number): { o?: string; s?: string; x?: string; y?: string } {
  const shift = (ks: TextKey[]) => plain(ks).map((k) => ({ ...k, t: k.t + start }));
  return {
    ...(keys.o?.length ? { o: keyExpr(shift(keys.o), 1, "T") } : {}),
    ...(keys.s?.length ? { s: keyExpr(shift(keys.s), 1, "t") } : {}),
    ...(keys.x?.length ? { x: keyExpr(shift(keys.x), 0, "t") } : {}),
    ...(keys.y?.length ? { y: keyExpr(shift(keys.y), 0, "t") } : {}),
  };
}
