/**
 * Keyframes for a text over the video: its opacity, size and place over time, linear between keys (CapCut's and
 * Premiere's text keyframes). The page (plugins/video-editor/ui/textkeys.js) edits and previews them; this file checks
 * what the page sent and writes the FFmpeg expressions, so the export moves the text as the player did.
 *
 * Key times are seconds from the text's own start (so moving the text moves its keys with it).
 */
import { cleanKeys, keyExpr, type Keyframe } from "./keyframes.js";

/** The way from a key to the next one; a key without one is linear (as every older project was). */
export type TextEase = "linear" | "in" | "out" | "inout";
/** A text key: `ease` shapes the way to the next key (the page's copy keeps the same names). */
export interface TextKey {
  t: number;
  v: number;
  ease?: Exclude<TextEase, "linear">;
}
/** The motion presets: a bob added to the text's place down. */
export type TextMotion = "wave" | "bounce";
const MOTIONS: readonly TextMotion[] = ["wave", "bounce"];
const WAVE = { amp: 0.03, hz: 1.5 }, BOUNCE = { amp: 0.08, hz: 1 };

/** The eased share (0..1) of a stretch at share `u`. */
export function easeShape(ease: TextEase | undefined, u: number): number {
  if (ease === "in") return u * u;
  if (ease === "out") return 1 - (1 - u) * (1 - u);
  if (ease === "inout") return u < 0.5 ? 2 * u * u : 1 - 2 * (1 - u) * (1 - u);
  return u;
}

/** The extra place down (share of the frame height) of a motion preset `rel` seconds after the text's start. */
export function motionY(m: TextMotion | undefined, rel: number): number {
  if (m === "wave") return WAVE.amp * Math.sin(2 * Math.PI * WAVE.hz * rel);
  if (m === "bounce") return -BOUNCE.amp * Math.abs(Math.sin(Math.PI * BOUNCE.hz * rel));
  return 0;
}

function valueAt(keys: readonly TextKey[] | undefined, t: number, rest: number): number {
  if (!keys?.length) return rest;
  if (t <= keys[0]!.t) return keys[0]!.v;
  const last = keys[keys.length - 1]!;
  if (t >= last.t) return last.v;
  let i = 0;
  while (keys[i + 1]!.t <= t) i++;
  const a = keys[i]!, b = keys[i + 1]!;
  return a.v + (b.v - a.v) * easeShape(a.ease, (t - a.t) / (b.t - a.t));
}

/** Eased stretches written as short straight ones, so FFmpeg's linear expression follows the page's curve. */
function bake(keys: readonly TextKey[]): Keyframe[] {
  const out: Keyframe[] = [];
  keys.forEach((a, i) => {
    out.push({ t: a.t, v: a.v });
    const b = keys[i + 1];
    if (!b || !a.ease) return;
    for (let j = 1; j < 8; j++) { const u = j / 8; out.push({ t: a.t + (b.t - a.t) * u, v: a.v + (b.v - a.v) * easeShape(a.ease, u) }); }
  });
  return out;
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
  /** A motion preset added to the place down. */
  m?: TextMotion;
}

/** The name of a curve. */
export type TextKeyProp = "o" | "s" | "x" | "y";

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
    const src = Array.isArray(g[p]) ? (g[p] as Array<{ t?: unknown; ease?: unknown }>) : [];
    const keys = cleanKeys(src, min, max).filter((k) => !Number.isFinite(duration) || k.t <= duration).map((k): TextKey => {
      const e = src.filter((o) => o && typeof o.t === "number" && Math.round(o.t * 1000) / 1000 === k.t).map((o) => o.ease).filter((x) => x === "in" || x === "out" || x === "inout").pop() as TextKey["ease"];
      return e ? { t: k.t, v: k.v, ease: e } : { t: k.t, v: k.v };
    });
    if (keys.some((k) => k.v !== rest)) out[p] = keys;
  }
  if (MOTIONS.includes(g.m as TextMotion)) out.m = g.m as TextMotion;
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
  const v = (p: TextKeyProp) => valueAt(keys[p], rel, TEXT_KEY_RANGES[p][2]);
  return { o: v("o"), s: v("s"), x: v("x"), y: v("y") + motionY(keys.m, rel) };
}

/**
 * The FFmpeg expressions of the curves in time of the edit (the keys moved by the text's start), only for the curves
 * that exist. Opacity is for `geq` (variable `T`); size and place for `scale` and `overlay` (variable `t`).
 */
export function textKeysExpr(keys: TextKeys, start: number): { o?: string; s?: string; x?: string; y?: string } {
  const shift = (ks: TextKey[]) => bake(ks).map((k) => ({ ...k, t: k.t + start }));
  const n = (x: number) => x.toFixed(6).replace(/\.?0+$/, "") || "0";
  const w = keys.m === "wave" ? `${n(WAVE.amp)}*sin(${n(2 * Math.PI * WAVE.hz)}*(t-${n(start)}))` : keys.m === "bounce" ? `-${n(BOUNCE.amp)}*abs(sin(${n(Math.PI * BOUNCE.hz)}*(t-${n(start)})))` : "";
  const y = keys.y?.length ? keyExpr(shift(keys.y), 0, "t") : "";
  return {
    ...(keys.o?.length ? { o: keyExpr(shift(keys.o), 1, "T") } : {}),
    ...(keys.s?.length ? { s: keyExpr(shift(keys.s), 1, "t") } : {}),
    ...(keys.x?.length ? { x: keyExpr(shift(keys.x), 0, "t") } : {}),
    ...(w ? { y: y ? `(${y})+(${w})` : `(${w})` } : y ? { y } : {}),
  };
}
