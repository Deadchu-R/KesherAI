/**
 * Keyframes for a text over the video: its opacity, size and place over time, eased between keys (CapCut's and
 * Premiere's text keyframes). The page (plugins/video-editor/ui/textkeys.js) edits and previews them; this file checks
 * what the page sent and writes the FFmpeg expressions, so the export moves the text as the player did.
 *
 * Key times are seconds from the text's own start (so moving the text moves its keys with it). Each key carries the
 * easing to the next key: "linear" (the default, so old projects look the same), "in", "out", "inout" or "step".
 */
import { cleanKeys } from "./keyframes.js";

/** How the curve goes from one key to the next. */
export type TextKeyEase = "linear" | "in" | "out" | "inout" | "step";

/** One key of a text curve: the value `v` at `t` seconds, and how the curve goes on to the next key. */
export interface TextKey {
  t: number;
  v: number;
  ease?: TextKeyEase;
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
 * Safe text keys from anything sent: every curve checked (values in range, easing kept, sorted), keys inside the text's time,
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
    // cleanKeys keeps only its own eases, so re-attach the text easing by rounded time (later key wins, as in cleanKeys).
    const byTime = new Map<number, TextKeyEase>();
    if (Array.isArray(g[p])) for (const k of g[p] as Array<Record<string, unknown>>) {
      if (typeof k?.t === "number" && Number.isFinite(k.t) && (k.ease === "linear" || k.ease === "in" || k.ease === "out" || k.ease === "inout" || k.ease === "step")) byTime.set(Math.round(k.t * 1000) / 1000, k.ease);
    }
    const keys = cleanKeys(g[p], min, max)
      .filter((k) => !Number.isFinite(duration) || k.t <= duration)
      .map((k) => ({ t: k.t, v: k.v, ...(byTime.get(k.t) && byTime.get(k.t) !== "linear" ? { ease: byTime.get(k.t) } : {}) }));
    if (keys.some((k) => k.v !== rest)) out[p] = keys;
  }
  return out;
}

/**
 * The eased share of a stretch: `u` is 0 at the key and 1 at the next one. "linear" is `u` itself, "in" starts slow,
 * "out" ends slow, "inout" is smooth at both ends, "step" holds the key's value until the next key.
 *
 * @param ease - The key's easing (missing means "linear").
 * @param u - The share of the stretch, 0..1.
 * @returns The eased share, 0..1.
 */
export function easeShare(ease: TextKeyEase | undefined, u: number): number {
  switch (ease) {
    case "in": return u * u;
    case "out": return 1 - (1 - u) * (1 - u);
    case "inout": return u < 0.5 ? 2 * u * u : 1 - ((-2 * u + 2) ** 2) / 2;
    case "step": return 0;
    default: return u;
  }
}

/**
 * How the text looks `rel` seconds after its start.
 *
 * @param keys - Cleaned curves.
 * @param rel - Seconds from the text's start.
 * @returns `o` opacity, `s` size, `x` and `y` place (shares of the frame).
 */
export function textKeysAt(keys: TextKeys, rel: number): Record<TextKeyProp, number> {
  const v = (p: TextKeyProp) => {
    const ks = keys[p] ?? [];
    if (!ks.length) return TEXT_KEY_RANGES[p][2];
    if (rel <= ks[0]!.t) return ks[0]!.v;
    const last = ks[ks.length - 1]!;
    if (rel >= last.t) return last.v;
    let i = 0;
    while (ks[i + 1]!.t <= rel) i++;
    const a = ks[i]!, b = ks[i + 1]!;
    if (a.ease === "step") return a.v;
    return a.v + (b.v - a.v) * easeShare(a.ease, (rel - a.t) / (b.t - a.t));
  };
  return { o: v("o"), s: v("s"), x: v("x"), y: v("y") };
}

/**
 * The FFmpeg expressions of the curves in time of the edit (the keys moved by the text's start), only for the curves
 * that exist. Opacity is for `geq` (variable `T`); size and place for `scale` and `overlay` (variable `t`).
 */
export function textKeysExpr(keys: TextKeys, start: number): { o?: string; s?: string; x?: string; y?: string } {
  const n = (x: number) => x.toFixed(4).replace(/\.?0+$/, "") || "0";
  const expr = (ks: TextKey[], fallback: number, tv: "T" | "t"): string => {
    if (!ks.length) return n(fallback);
    const shifted = ks.map((k) => ({ ...k, t: k.t + start }));
    let e = n(shifted[shifted.length - 1]!.v);
    for (let i = shifted.length - 2; i >= 0; i--) {
      const a = shifted[i]!, b = shifted[i + 1]!;
      const u = `(${tv}-${n(a.t)})/${n(b.t - a.t)}`;
      const w = a.ease === "in" ? `(${u})*(${u})` : a.ease === "out" ? `1-(1-(${u}))*(1-(${u}))` : a.ease === "inout" ? `if(lt(${u},0.5),2*(${u})*(${u}),1-((-2*(${u})+2)*((-2*(${u})+2)))/2)` : u;
      const seg = a.ease === "step" ? n(a.v) : `${n(a.v)}+(${n(b.v - a.v)})*(${w})`;
      e = `if(lt(${tv},${n(b.t)}),${seg},${e})`;
    }
    return `if(lt(${tv},${n(shifted[0]!.t)}),${n(shifted[0]!.v)},${e})`;
  };
  return {
    ...(keys.o?.length ? { o: expr(keys.o, 1, "T") } : {}),
    ...(keys.s?.length ? { s: expr(keys.s, 1, "t") } : {}),
    ...(keys.x?.length ? { x: expr(keys.x, 0, "t") } : {}),
    ...(keys.y?.length ? { y: expr(keys.y, 0, "t") } : {}),
  };
}
