/**
 * Keyframes for a text over the video: its opacity, size and place over time, eased between keys (CapCut's and
 * Premiere's text keyframes). The page (plugins/video-editor/ui/textkeys.js) edits and previews them; this file checks
 * what the page sent and writes the FFmpeg expressions, so the export moves the text as the player did.
 *
 * Key times are seconds from the text's own start (so moving the text moves its keys with it).
 */

/** How a key goes on to the next one: `linear` (the default, so old saved projects read as before), `ease-in`,
 * `ease-out`, `ease-in-out` or `step` (holds `v` until the next key, then jumps). Unknown values read as `linear`. */
export type TextKeyEase = "linear" | "ease-in" | "ease-out" | "ease-in-out" | "step";

/** The eases a text key may carry, in the order a control would list them. */
export const TEXT_KEY_EASES: readonly TextKeyEase[] = ["linear", "ease-in", "ease-out", "ease-in-out", "step"];

/** One key of a text curve: the value `v` at `t` seconds, and how the curve goes on to the next key. */
export interface TextKeyframe {
  t: number;
  v: number;
  ease?: TextKeyEase;
}

/** The eases a text key may carry, as a set for the clean. */
const EASE_SET = new Set<string>(TEXT_KEY_EASES);
const MAX_KEYS = 64;
/** Two keys closer than this (seconds) are one key. */
const SAME = 0.04;
const round = (x: number): number => Math.round(x * 1000) / 1000;

/** Safe text keys from anything sent: finite numbers only, value kept between `min` and `max`, sorted by time, keys of
 * the same moment merged (the later one wins), at most 64. Unknown eases become `linear` (no `ease` field). */
function cleanTextKeysCurve(given: unknown, min: number, max: number): TextKeyframe[] {
  if (!Array.isArray(given)) return [];
  const out: TextKeyframe[] = [];
  for (const g of given.slice(0, MAX_KEYS * 4) as Array<Record<string, unknown> | null>) {
    const t = g?.t, v = g?.v;
    if (typeof t !== "number" || typeof v !== "number" || !Number.isFinite(t) || !Number.isFinite(v) || t < 0 || t > 86_400) continue;
    const key: TextKeyframe = { t: round(t), v: round(Math.min(max, Math.max(min, v))) };
    if (typeof g?.ease === "string" && EASE_SET.has(g.ease) && g.ease !== "linear") key.ease = g.ease as TextKeyEase;
    out.push(key);
  }
  out.sort((a, b) => a.t - b.t);
  const merged: TextKeyframe[] = [];
  for (const k of out) {
    if (merged.length && k.t - merged[merged.length - 1]!.t < SAME) merged[merged.length - 1] = k;
    else merged.push(k);
  }
  return merged.slice(0, MAX_KEYS);
}

/** The eased share of the way from `a` to `b` at fraction `u` (0..1) of the stretch, for the key's ease. */
function easedShare(ease: TextKeyEase | undefined, u: number): number {
  switch (ease) {
    case "ease-in":
      return u * u;
    case "ease-out":
      return 1 - (1 - u) * (1 - u);
    case "ease-in-out":
      return u * u * (3 - 2 * u);
    default:
      return u;
  }
}

/** The value of a text curve at time `t` (`fallback` for a curve with no keys). */
function textKeyValueAt(keys: readonly TextKeyframe[], t: number, fallback: number): number {
  if (!keys.length) return fallback;
  if (t <= keys[0]!.t) return keys[0]!.v;
  const last = keys[keys.length - 1]!;
  if (t >= last.t) return last.v;
  let i = 0;
  while (keys[i + 1]!.t <= t) i++;
  const a = keys[i]!, b = keys[i + 1]!;
  if (a.ease === "step") return a.v;
  return a.v + (b.v - a.v) * easedShare(a.ease, (t - a.t) / (b.t - a.t));
}

/** The curve as an FFmpeg expression of the time variable `tv`, made only of numbers and FFmpeg functions, never of
 * text the page sent. Commas are inside it, so quote it in the filter graph. */
function textKeyExpr(keys: readonly TextKeyframe[], fallback: number, tv: "T" | "t"): string {
  const n = (x: number) => x.toFixed(4).replace(/\.?0+$/, "") || "0";
  if (!keys.length) return n(fallback);
  // From the last key backwards: after it the value is its own, and each earlier stretch is chosen by `lt(tv, next)`.
  let e = n(keys[keys.length - 1]!.v);
  for (let i = keys.length - 2; i >= 0; i--) {
    const a = keys[i]!, b = keys[i + 1]!;
    const u = `(${tv}-${n(a.t)})/${n(b.t - a.t)}`;
    const w =
      a.ease === "ease-in"
        ? `(${u})*(${u})`
        : a.ease === "ease-out"
          ? `1-(1-(${u}))*(1-(${u}))`
          : a.ease === "ease-in-out"
            ? `(${u})*(${u})*(3-2*(${u}))`
            : u;
    const seg = a.ease === "step" ? n(a.v) : `${n(a.v)}+(${n(b.v - a.v)})*(${w})`;
    e = `if(lt(${tv},${n(b.t)}),${seg},${e})`;
  }
  return `if(lt(${tv},${n(keys[0]!.t)}),${n(keys[0]!.v)},${e})`;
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

/** The name of a curve. */
export type TextKeyProp = keyof TextKeys;

/** What each curve may hold: `[min, max, value when not animated]`. */
export const TEXT_KEY_RANGES: Record<TextKeyProp, readonly [number, number, number]> = { o: [0, 1, 1], s: [0.1, 4, 1], x: [-1, 1, 0], y: [-1, 1, 0] };

/**
 * Safe text keys from anything sent: every curve checked (values in range, eased, sorted), keys inside the text's time,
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
    const keys = cleanTextKeysCurve(g[p], min, max).filter((k) => !Number.isFinite(duration) || k.t <= duration);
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
