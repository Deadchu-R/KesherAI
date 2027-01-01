/**
 * Keyframes for a text over the video: its opacity, size and place over time, linear between keys (CapCut's and
 * Premiere's text keyframes). The page (plugins/video-editor/ui/textkeys.js) edits and previews them; this file checks
 * what the page sent and writes the FFmpeg expressions, so the export moves the text as the player did.
 *
 * Key times are seconds from the text's own start (so moving the text moves its keys with it).
 */
import { cleanKeys } from "./keyframes.js";

/** How a key goes on to the next one: "linear" (the default), slow start, slow end, both, or stay until the next key. */
export type TextKeyEase = "linear" | "ease-in" | "ease-out" | "ease-in-out" | "hold";

/** One text key: the value `v` at `t` seconds; `ease` shapes the way to the next key (missing = linear). */
export interface TextKey {
  t: number;
  v: number;
  ease?: TextKeyEase;
}

const EASES: readonly string[] = ["ease-in", "ease-out", "ease-in-out", "hold"];

/** The progress `u` (0..1) through a stretch, shaped by the ease of its first key. */
function shape(ease: TextKeyEase | undefined, u: number): number {
  if (ease === "ease-in") return u * u;
  if (ease === "ease-out") return u * (2 - u);
  if (ease === "ease-in-out") return u * u * (3 - 2 * u);
  return u;
}

function valueAt(keys: readonly TextKey[], t: number, fallback: number): number {
  if (!keys.length) return fallback;
  if (t <= keys[0]!.t) return keys[0]!.v;
  const last = keys[keys.length - 1]!;
  if (t >= last.t) return last.v;
  let i = 0;
  while (keys[i + 1]!.t <= t) i++;
  const a = keys[i]!, b = keys[i + 1]!;
  if (a.ease === "hold") return a.v;
  return a.v + (b.v - a.v) * shape(a.ease, (t - a.t) / (b.t - a.t));
}

/** The curve as an FFmpeg expression of the time variable `tv`; the same values as `valueAt`. */
function curveExpr(keys: readonly TextKey[], fallback: number, tv: "T" | "t"): string {
  const n = (x: number) => x.toFixed(4).replace(/\.?0+$/, "") || "0";
  if (!keys.length) return n(fallback);
  let e = n(keys[keys.length - 1]!.v);
  for (let i = keys.length - 2; i >= 0; i--) {
    const a = keys[i]!, b = keys[i + 1]!;
    const u = `(${tv}-${n(a.t)})/${n(b.t - a.t)}`;
    const w = a.ease === "ease-in" ? `(${u})*(${u})`
      : a.ease === "ease-out" ? `(${u})*(2-(${u}))`
      : a.ease === "ease-in-out" ? `(${u})*(${u})*(3-2*(${u}))`
      : u;
    const seg = a.ease === "hold" ? n(a.v) : `${n(a.v)}+(${n(b.v - a.v)})*(${w})`;
    e = `if(lt(${tv},${n(b.t)}),${seg},${e})`;
  }
  return `if(lt(${tv},${n(keys[0]!.t)}),${n(keys[0]!.v)},${e})`;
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
 * Safe text keys from anything sent: every curve checked (values in range, ease kept or linear, sorted), keys inside the text's time,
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
    const raw = Array.isArray(g[p]) ? (g[p] as Array<Record<string, unknown> | null>) : [];
    const keys = cleanKeys(g[p], min, max).filter((k) => !Number.isFinite(duration) || k.t <= duration).map((k): TextKey => {
      const key: TextKey = { t: k.t, v: k.v };
      // The later key of the same time wins, as in cleanKeys.
      const src = [...raw].reverse().find((r) => typeof r?.t === "number" && Math.round(r.t * 1000) / 1000 === k.t);
      if (typeof src?.ease === "string" && EASES.includes(src.ease)) key.ease = src.ease as TextKeyEase;
      return key;
    });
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
  const v = (p: TextKeyProp) => valueAt(keys[p] ?? [], rel, TEXT_KEY_RANGES[p][2]);
  return { o: v("o"), s: v("s"), x: v("x"), y: v("y") };
}

/**
 * The FFmpeg expressions of the curves in time of the edit (the keys moved by the text's start), only for the curves
 * that exist. Opacity is for `geq` (variable `T`); size and place for `scale` and `overlay` (variable `t`).
 */
export function textKeysExpr(keys: TextKeys, start: number): { o?: string; s?: string; x?: string; y?: string } {
  const shift = (ks: TextKey[]) => ks.map((k) => ({ ...k, t: k.t + start }));
  return {
    ...(keys.o?.length ? { o: curveExpr(shift(keys.o), 1, "T") } : {}),
    ...(keys.s?.length ? { s: curveExpr(shift(keys.s), 1, "t") } : {}),
    ...(keys.x?.length ? { x: curveExpr(shift(keys.x), 0, "t") } : {}),
    ...(keys.y?.length ? { y: curveExpr(shift(keys.y), 0, "t") } : {}),
  };
}
