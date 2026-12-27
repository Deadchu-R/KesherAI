/**
 * Keyframes for a text over the video: its opacity, size and place over time, linear between keys (CapCut's and
 * Premiere's text keyframes). The page (plugins/video-editor/ui/textkeys.js) edits and previews them; this file checks
 * what the page sent and writes the FFmpeg expressions, so the export moves the text as the player did.
 *
 * Key times are seconds from the text's own start (so moving the text moves its keys with it).
 */
import { cleanKeys, keyExpr, keyValueAt, type Keyframe } from "./keyframes.js";

/** The ways from one text key to the next beyond a straight line ("bounce" overshoots then settles; "wave" wobbles gently). */
export type TextEase = "ease" | "hold" | "bounce" | "wave";
const TEXT_EASES: readonly string[] = ["ease", "hold", "bounce", "wave"];
const BOUNCE = 1.70158;

/** One key of a text curve: `ease` shapes the way to the next key (none = straight). */
export interface TextKeyframe {
  t: number;
  v: number;
  ease?: TextEase;
}

/** The curves of one text; a missing curve is not animated. */
export interface TextKeys {
  /** Opacity 0..1. */
  o?: TextKeyframe[];
  /** Size as a multiple of its own, 0.1..4. */
  s?: TextKeyframe[];
  /** Place across, as a share of the frame's width from where it is (-1..1). */
  x?: TextKeyframe[];
  /** Place down, as a share of the frame's height from where it is (-1..1). */
  y?: TextKeyframe[];
}

/** How far along the way (0..1) a segment of `ease` is at `u` (same maths as KKeyframes.shape in the page). */
function shape(ease: TextEase | undefined, u: number): number {
  if (ease === "ease") return u * u * (3 - 2 * u);
  if (ease === "bounce") { const d = u - 1; return 1 + (BOUNCE + 1) * d * d * d + BOUNCE * d * d; }
  if (ease === "wave") return u + 0.08 * Math.sin(4 * Math.PI * u);
  return u;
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
    // cleanKeys keeps only "ease" / "hold", so the ease is read from the given key nearest in time (bounce / wave too).
    const given = Array.isArray(g[p]) ? (g[p] as Array<Record<string, unknown> | null>) : [];
    const keys = cleanKeys(g[p], min, max).filter((k) => !Number.isFinite(duration) || k.t <= duration).map((k): TextKeyframe => {
      const src = given.filter((x) => typeof x?.t === "number" && Math.round((x.t as number) * 1000) / 1000 === k.t && typeof x.ease === "string" && TEXT_EASES.includes(x.ease)).pop();
      return src ? { t: k.t, v: k.v, ease: src.ease as TextEase } : { t: k.t, v: k.v };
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
  const v = (p: TextKeyProp) => textKeyValueAt(keys[p] ?? [], rel, TEXT_KEY_RANGES[p][2]);
  return { o: v("o"), s: v("s"), x: v("x"), y: v("y") };
}

/** One curve's value at `t`: every ease as the page's KKeyframes.valueAt gives it. */
function textKeyValueAt(keys: readonly TextKeyframe[], t: number, fallback: number): number {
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

/** One curve as an FFmpeg expression of `tv`; numbers and FFmpeg functions only (`sin`, `PI`, `if`, `lt`). */
function textKeyExpr(keys: readonly TextKeyframe[], fallback: number, tv: "T" | "t"): string {
  // Straight, smooth and hold segments are keyframes.ts's; bounce and wave are written here.
  if (!keys.some((k) => k.ease === "bounce" || k.ease === "wave")) return keyExpr(keys as Keyframe[], fallback, tv);
  const n = (x: number) => x.toFixed(4).replace(/\.?0+$/, "") || "0";
  let e = n(keys[keys.length - 1]!.v);
  for (let i = keys.length - 2; i >= 0; i--) {
    const a = keys[i]!, b = keys[i + 1]!;
    const u = `(${tv}-${n(a.t)})/${n(b.t - a.t)}`;
    const d = `((${u})-1)`;
    const w = a.ease === "ease" ? `(${u})*(${u})*(3-2*(${u}))`
      : a.ease === "bounce" ? `1+${n(BOUNCE + 1)}*${d}*${d}*${d}+${n(BOUNCE)}*${d}*${d}`
      : a.ease === "wave" ? `(${u})+0.08*sin(4*PI*(${u}))` : u;
    const seg = a.ease === "hold" ? n(a.v) : `${n(a.v)}+(${n(b.v - a.v)})*(${w})`;
    e = `if(lt(${tv},${n(b.t)}),${seg},${e})`;
  }
  return `if(lt(${tv},${n(keys[0]!.t)}),${n(keys[0]!.v)},${e})`;
}

/**
 * The FFmpeg expressions of the curves in time of the edit (the keys moved by the text's start), only for the curves
 * that exist. Opacity is for `geq` (variable `T`); size and place for `scale` and `overlay` (variable `t`).
 */
export function textKeysExpr(keys: TextKeys, start: number): { o?: string; s?: string; x?: string; y?: string } {
  const shift = (ks: TextKeyframe[]) => ks.map((k) => ({ ...k, t: k.t + start }));
  return {
    ...(keys.o?.length ? { o: textKeyExpr(shift(keys.o), 1, "T") } : {}),
    ...(keys.s?.length ? { s: textKeyExpr(shift(keys.s), 1, "t") } : {}),
    ...(keys.x?.length ? { x: textKeyExpr(shift(keys.x), 0, "t") } : {}),
    ...(keys.y?.length ? { y: textKeyExpr(shift(keys.y), 0, "t") } : {}),
  };
}
