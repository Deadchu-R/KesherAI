/**
 * Keyframe curves for the video export. The page (plugins/video-editor/ui/keyframes.js) edits and previews them; this
 * file checks what the page sent and turns it into an FFmpeg expression, so the export shows what the player showed.
 *
 * A curve is a list of keys: at `t` seconds into the clip (as played) the value is `v`; `ease` shapes the way to the
 * next key ("linear", "ease" = smoothstep, "hold" = stays until the next key, "bounce" = ease-out bounce to the next
 * key, "wave" = damped overshoot that settles on the next key).
 */

/** The eases a key may carry besides the default "linear". */
export type KeyEase = "ease" | "hold" | "bounce" | "wave";
const KEY_EASES: readonly string[] = ["ease", "hold", "bounce", "wave"];

/** One key of a curve: the value `v` at `t` seconds, and how the curve goes on to the next key. */
export interface Keyframe {
  t: number;
  v: number;
  ease?: KeyEase;
}

const MAX_KEYS = 64;
/** Two keys closer than this (seconds) are one key. */
const SAME = 0.04;
const round = (x: number): number => Math.round(x * 1000) / 1000;

/**
 * Safe keys from anything sent: finite numbers only, value kept between `min` and `max`, sorted by time, keys of the
 * same moment merged (the later one wins), at most 64.
 *
 * @param given - What the page sent.
 * @returns The keys, rounded to thousandths; an empty list when none is usable.
 */
export function cleanKeys(given: unknown, min = 0, max = 1): Keyframe[] {
  if (!Array.isArray(given)) return [];
  const out: Keyframe[] = [];
  for (const g of given.slice(0, MAX_KEYS * 4) as Array<Record<string, unknown> | null>) {
    const t = g?.t, v = g?.v;
    if (typeof t !== "number" || typeof v !== "number" || !Number.isFinite(t) || !Number.isFinite(v) || t < 0 || t > 86_400) continue;
    const key: Keyframe = { t: round(t), v: round(Math.min(max, Math.max(min, v))) };
    if (typeof g?.ease === "string" && KEY_EASES.includes(g.ease)) key.ease = g.ease as KeyEase;
    out.push(key);
  }
  out.sort((a, b) => a.t - b.t);
  const merged: Keyframe[] = [];
  for (const k of out) {
    if (merged.length && k.t - merged[merged.length - 1]!.t < SAME) merged[merged.length - 1] = k;
    else merged.push(k);
  }
  return merged.slice(0, MAX_KEYS);
}

/** Ease-out bounce of `u` in 0..1 (same numbers as the page's keyframes.js). */
function bounceAt(u: number): number {
  if (u < 1 / 2.75) return 7.5625 * u * u;
  if (u < 2 / 2.75) { u -= 1.5 / 2.75; return 7.5625 * u * u + 0.75; }
  if (u < 2.5 / 2.75) { u -= 2.25 / 2.75; return 7.5625 * u * u + 0.9375; }
  u -= 2.625 / 2.75;
  return 7.5625 * u * u + 0.984375;
}

/** How far along the way to the next key the curve is at fraction `u` (0..1) for an ease. */
export function easeShape(ease: KeyEase | undefined, u: number): number {
  if (ease === "ease") return u * u * (3 - 2 * u);
  if (ease === "bounce") return bounceAt(u);
  if (ease === "wave") return 1 - Math.cos(3 * Math.PI * u) * (1 - u) * (1 - u);
  return u;
}

/** The value of the curve at time `t` (`fallback` for a curve with no keys). */
export function keyValueAt(keys: readonly Keyframe[], t: number, fallback = 1): number {
  if (!keys.length) return fallback;
  if (t <= keys[0]!.t) return keys[0]!.v;
  const last = keys[keys.length - 1]!;
  if (t >= last.t) return last.v;
  let i = 0;
  while (keys[i + 1]!.t <= t) i++;
  const a = keys[i]!, b = keys[i + 1]!;
  if (a.ease === "hold") return a.v;
  const u = (t - a.t) / (b.t - a.t);
  return a.v + (b.v - a.v) * easeShape(a.ease, u);
}

/** FFmpeg text for `easeShape` of the fraction expression `u` (repeated inside, so `u` must be pure). */
function shapeExpr(ease: KeyEase | undefined, u: string): string {
  if (ease === "ease") return `(${u})*(${u})*(3-2*(${u}))`;
  if (ease === "wave") return `1-cos(3*PI*(${u}))*(1-(${u}))*(1-(${u}))`;
  if (ease === "bounce") {
    const arc = (shift: number, add: number) => `7.5625*((${u})-${shift})*((${u})-${shift})+${add}`;
    return `if(lt(${u},${1 / 2.75}),7.5625*(${u})*(${u}),if(lt(${u},${2 / 2.75}),${arc(1.5 / 2.75, 0.75)},if(lt(${u},${2.5 / 2.75}),${arc(2.25 / 2.75, 0.9375)},${arc(2.625 / 2.75, 0.984375)})))`;
  }
  return u;
}

/**
 * The curve as an FFmpeg expression of the time variable `T` (seconds, as in the `geq` filter), made only of numbers
 * and FFmpeg functions, never of text the page sent. Commas are inside it, so quote it in the filter graph.
 *
 * @param keys - A cleaned curve.
 * @param fallback - The value for a curve with no keys.
 * @param tv - The filter's time variable: `T` for `geq`, `t` for `scale` and `overlay`.
 */
export function keyExpr(keys: readonly Keyframe[], fallback = 1, tv: "T" | "t" = "T"): string {
  const n = (x: number) => x.toFixed(4).replace(/\.?0+$/, "") || "0";
  if (!keys.length) return n(fallback);
  // From the last key backwards: after it the value is its own, and each earlier stretch is chosen by `lt(T, next)`.
  let e = n(keys[keys.length - 1]!.v);
  for (let i = keys.length - 2; i >= 0; i--) {
    const a = keys[i]!, b = keys[i + 1]!;
    const u = `(${tv}-${n(a.t)})/${n(b.t - a.t)}`;
    const w = shapeExpr(a.ease, u);
    const seg = a.ease === "hold" ? n(a.v) : `${n(a.v)}+(${n(b.v - a.v)})*(${w})`;
    e = `if(lt(${tv},${n(b.t)}),${seg},${e})`;
  }
  return `if(lt(${tv},${n(keys[0]!.t)}),${n(keys[0]!.v)},${e})`;
}
