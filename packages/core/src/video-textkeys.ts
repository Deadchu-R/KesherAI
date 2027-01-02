/**
 * Keyframes for a text over the video: its opacity, size and place over time, linear between keys (CapCut's and
 * Premiere's text keyframes). The page (plugins/video-editor/ui/textkeys.js) edits and previews them; this file checks
 * what the page sent and writes the FFmpeg expressions, so the export moves the text as the player did.
 *
 * Key times are seconds from the text's own start (so moving the text moves its keys with it).
 */
import { cleanKeys, keyExpr, keyValueAt, type Keyframe } from "./keyframes.js";

/** How a key goes on to the next: a name, or cubic-bezier numbers `[x1, y1, x2, y2]`; a key with none is a straight line. */
export type TextKeyEase = "ease-in" | "ease-out" | "ease-in-out" | [number, number, number, number];

/** A key of a text curve; `e` shapes the way to the next key. */
export interface TextKey extends Keyframe {
  e?: TextKeyEase;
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

const EASES: Record<string, readonly [number, number, number, number]> = { "ease-in": [0.42, 0, 1, 1], "ease-out": [0, 0, 0.58, 1], "ease-in-out": [0.42, 0, 0.58, 1] };
/** A curve is drawn as this many straight pieces, the same number as the page's, so preview and export agree. */
const STEPS = 8;

/** A saved easing kept, or undefined (linear or unusable). Same rules as the page's. */
function cleanEase(e: unknown): TextKeyEase | undefined {
  if (typeof e === "string") return Object.prototype.hasOwnProperty.call(EASES, e) ? (e as TextKeyEase) : undefined;
  if (!Array.isArray(e) || e.length !== 4 || !e.every((n) => typeof n === "number" && Number.isFinite(n))) return undefined;
  const r = (n: number) => Math.round(n * 1000) / 1000;
  const c: TextKeyEase = [r(Math.min(1, Math.max(0, e[0]))), r(Math.min(2, Math.max(-1, e[1]))), r(Math.min(1, Math.max(0, e[2]))), r(Math.min(2, Math.max(-1, e[3])))];
  return c.join() === "0,0,1,1" ? undefined : c;
}

function easeTable(e: TextKeyEase): number[] {
  const [x1, y1, x2, y2] = typeof e === "string" ? EASES[e]! : e;
  const bez = (a: number, b: number, s: number) => 3 * a * (1 - s) * (1 - s) * s + 3 * b * (1 - s) * s * s + s * s * s;
  const out: number[] = [];
  for (let i = 0; i <= STEPS; i++) {
    const u = i / STEPS;
    let lo = 0, hi = 1;
    for (let n = 0; n < 40; n++) { const m = (lo + hi) / 2; if (bez(x1, x2, m) < u) lo = m; else hi = m; }
    out.push(i === 0 ? 0 : i === STEPS ? 1 : bez(y1, y2, (lo + hi) / 2));
  }
  return out;
}

/** The keys as straight pieces only: a key with an easing becomes STEPS pieces on the way to the next key. */
export function expandTextKeys(keys: readonly TextKey[] | undefined): Keyframe[] {
  const out: Keyframe[] = [];
  (keys ?? []).forEach((a, i) => {
    out.push({ t: a.t, v: a.v });
    const b = keys![i + 1], e = a.e ? cleanEase(a.e) : undefined;
    if (!b || !e) return;
    const tb = easeTable(e);
    for (let j = 1; j < STEPS; j++) out.push({ t: a.t + (b.t - a.t) * (j / STEPS), v: a.v + (b.v - a.v) * tb[j]! });
  });
  return out;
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
    const keys = cleanKeys(g[p], min, max).filter((k) => !Number.isFinite(duration) || k.t <= duration).map((k): TextKey => {
      const src = Array.isArray(g[p]) ? [...(g[p] as Array<{ t?: unknown; e?: unknown } | null>)].reverse().find((q) => q && typeof q.t === "number" && Math.round(q.t * 1000) / 1000 === k.t) : undefined;
      const e = cleanEase(src?.e);
      return e ? { t: k.t, v: k.v, e } : { t: k.t, v: k.v };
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
  const v = (p: TextKeyProp) => keyValueAt(expandTextKeys(keys[p]), rel, TEXT_KEY_RANGES[p][2]);
  return { o: v("o"), s: v("s"), x: v("x"), y: v("y") };
}

/**
 * The FFmpeg expressions of the curves in time of the edit (the keys moved by the text's start), only for the curves
 * that exist. Opacity is for `geq` (variable `T`); size and place for `scale` and `overlay` (variable `t`).
 */
export function textKeysExpr(keys: TextKeys, start: number): { o?: string; s?: string; x?: string; y?: string } {
  const shift = (ks: TextKey[]) => expandTextKeys(ks).map((k) => ({ ...k, t: k.t + start }));
  return {
    ...(keys.o?.length ? { o: keyExpr(shift(keys.o), 1, "T") } : {}),
    ...(keys.s?.length ? { s: keyExpr(shift(keys.s), 1, "t") } : {}),
    ...(keys.x?.length ? { x: keyExpr(shift(keys.x), 0, "t") } : {}),
    ...(keys.y?.length ? { y: keyExpr(shift(keys.y), 0, "t") } : {}),
  };
}
