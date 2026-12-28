/**
 * Keyframes for a text over the video: its opacity, size and place over time, linear between keys unless a key has an ease (CapCut's and
 * Premiere's text keyframes). The page (plugins/video-editor/ui/textkeys.js) edits and previews them; this file checks
 * what the page sent and writes the FFmpeg expressions, so the export moves the text as the player did.
 *
 * Key times are seconds from the text's own start (so moving the text moves its keys with it).
 */
import { cleanKeys } from "./keyframes.js";

/**
 * The way from a key to the next one: missing = linear (the default, not saved), "in" (slow start), "out" (slow end),
 * "inout" (slow start and end) or "hold" (stays until the next key, then jumps).
 */
export type TextEase = "in" | "out" | "inout" | "hold";

/** A text key: at `t` seconds the value is `v`; `ease` shapes the way to the next key. */
export interface Keyframe {
  t: number;
  v: number;
  ease?: TextEase;
}

/** The ease names a text key may carry ("ease", the colour keys' name for in-out, is read as "inout"). */
export const TEXT_EASES: readonly TextEase[] = ["in", "out", "inout", "hold"];

const easeOf = (e: unknown): TextEase | undefined => (e === "ease" ? "inout" : TEXT_EASES.includes(e as TextEase) ? (e as TextEase) : undefined);

/** The share of the way (0..1) after the share `u` of the time, for an ease. */
function weight(ease: TextEase | undefined, u: number): number {
  return ease === "in" ? u * u : ease === "out" ? u * (2 - u) : ease === "inout" ? u * u * (3 - 2 * u) : u;
}

/** One curve cleaned, keeping the eases: the shared cleaner does range, order and merging, the ease is put back by time. */
function cleanCurve(given: unknown, min: number, max: number): Keyframe[] {
  const eases = new Map<number, TextEase>();
  if (Array.isArray(given)) {
    for (const g of given as Array<Record<string, unknown> | null>) {
      const e = easeOf(g?.ease);
      if (e && typeof g?.t === "number") eases.set(Math.round(g.t * 1000) / 1000, e);
    }
  }
  return cleanKeys(given, min, max).map((k) => {
    const e = eases.get(k.t);
    return e ? { t: k.t, v: k.v, ease: e } : { t: k.t, v: k.v };
  });
}

/** The value of a curve at `t`; the page's valueAt does the same maths. */
function valueAt(keys: readonly Keyframe[], t: number, fallback: number): number {
  if (!keys.length) return fallback;
  if (t <= keys[0]!.t) return keys[0]!.v;
  const last = keys[keys.length - 1]!;
  if (t >= last.t) return last.v;
  let i = 0;
  while (keys[i + 1]!.t <= t) i++;
  const a = keys[i]!, b = keys[i + 1]!;
  if (a.ease === "hold") return a.v;
  return a.v + (b.v - a.v) * weight(a.ease, (t - a.t) / (b.t - a.t));
}

/** A curve as an FFmpeg expression of the time variable `tv` (numbers and FFmpeg functions only). */
function curveExpr(keys: readonly Keyframe[], fallback: number, tv: "T" | "t"): string {
  const n = (x: number) => x.toFixed(4).replace(/\.?0+$/, "") || "0";
  if (!keys.length) return n(fallback);
  let e = n(keys[keys.length - 1]!.v);
  for (let i = keys.length - 2; i >= 0; i--) {
    const a = keys[i]!, b = keys[i + 1]!;
    const u = `(${tv}-${n(a.t)})/${n(b.t - a.t)}`;
    const w = a.ease === "in" ? `(${u})*(${u})` : a.ease === "out" ? `(${u})*(2-(${u}))` : a.ease === "inout" ? `(${u})*(${u})*(3-2*(${u}))` : u;
    const seg = a.ease === "hold" ? n(a.v) : `${n(a.v)}+(${n(b.v - a.v)})*(${w})`;
    e = `if(lt(${tv},${n(b.t)}),${seg},${e})`;
  }
  return `if(lt(${tv},${n(keys[0]!.t)}),${n(keys[0]!.v)},${e})`;
}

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
    const keys = cleanCurve(g[p], min, max).filter((k) => !Number.isFinite(duration) || k.t <= duration);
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
  const shift = (ks: Keyframe[]) => ks.map((k) => ({ ...k, t: k.t + start }));
  return {
    ...(keys.o?.length ? { o: curveExpr(shift(keys.o), 1, "T") } : {}),
    ...(keys.s?.length ? { s: curveExpr(shift(keys.s), 1, "t") } : {}),
    ...(keys.x?.length ? { x: curveExpr(shift(keys.x), 0, "t") } : {}),
    ...(keys.y?.length ? { y: curveExpr(shift(keys.y), 0, "t") } : {}),
  };
}
