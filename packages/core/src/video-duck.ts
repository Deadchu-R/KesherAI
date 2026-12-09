import { cleanKeys, keyValueAt, type Keyframe } from "./keyframes.js";

/**
 * Audio ducking for the video export: how far the music is lowered under the voice (depth) and how loud the voice has to
 * be before it is lowered (threshold). The page (plugins/video-editor/ui/duck.js) edits and previews it; a test keeps the
 * two cleaners and the depth mapping the same. As Premiere's Essential Sound "Ducking" (amount, sensitivity) and
 * DaVinci's Fairlight ducker.
 */

/** Ducking settings: `depth` in dB the music is lowered (3 to 30), `threshold` in dB the voice must pass (-50 to -10). */
export interface Duck {
  depth: number;
  threshold: number;
}

/** What each setting may be, and its default (the old fixed look: about -10 dB, voice above -30 dB). */
export const DUCK_RANGE = { depth: { min: 3, max: 30, def: 10 }, threshold: { min: -50, max: -10, def: -30 } } as const;

/**
 * How fast the music goes down when the voice starts (`attack`) and comes back when it stops (`release`), in
 * milliseconds. The old fixed look was 20 and 400.
 */
export const DUCK_TIMING = { attack: { min: 5, max: 200, def: 20 }, release: { min: 50, max: 2000, def: 400 } } as const;

/** Ducking speed: `attack` and `release` in milliseconds. */
export interface DuckTiming {
  attack: number;
  release: number;
}

/**
 * Safe attack and release times from anything sent: each finite, whole milliseconds kept in range, missing ones at the
 * default (so a music track sent before these existed sounds as it did).
 *
 * @param given - Untrusted input (`attack`, `release`).
 * @returns Both numbers, always set.
 */
export function cleanDuckTiming(given: unknown): DuckTiming {
  const g = (given && typeof given === "object" ? given : {}) as Record<string, unknown>;
  const pick = (n: keyof DuckTiming): number => {
    const v = g[n], r = DUCK_TIMING[n];
    return typeof v === "number" && Number.isFinite(v) ? Math.round(Math.min(r.max, Math.max(r.min, v))) : r.def;
  };
  return { attack: pick("attack"), release: pick("release") };
}

const round1 = (x: number): number => Math.round(x * 10) / 10;

/**
 * Safe ducking numbers from anything sent: each finite, kept in range, missing ones at the default.
 *
 * @param given - Untrusted input (`depth`, `threshold`).
 * @returns Both numbers, always set.
 */
export function cleanDuck(given: unknown): Duck {
  const g = (given && typeof given === "object" ? given : {}) as Record<string, unknown>;
  const pick = (n: keyof Duck): number => {
    const v = g[n], r = DUCK_RANGE[n];
    return typeof v === "number" && Number.isFinite(v) ? round1(Math.min(r.max, Math.max(r.min, v))) : r.def;
  };
  return { depth: pick("depth"), threshold: pick("threshold") };
}

/** The gain the player gives the music while the voice is on: -`depth` dB as a multiplier (10 dB is about 0.32). */
export function duckGain(depth: number): number {
  return 10 ** (-cleanDuck({ depth }).depth / 20);
}

/**
 * The side-chain compressor's numbers: `threshold` is the voice's linear level (FFmpeg wants 0.00098 to 1) and `ratio`
 * grows with the depth (10 dB gives 8, as before; 30 dB gives 20, FFmpeg's top).
 */
export function duckParams(given: unknown): { threshold: number; ratio: number } {
  const d = cleanDuck(given);
  return { threshold: Math.max(0.00098, Math.min(1, 10 ** (d.threshold / 20))), ratio: ratioFor(d.depth) };
}

/** The compressor ratio for a depth in dB (2 to 20; 10 dB gives 8). */
function ratioFor(depth: number): number {
  return Math.min(20, Math.max(2, Math.round(1 + depth * 0.7)));
}

/**
 * Safe depth keys from anything sent: `t` seconds on the timeline, `v` the depth in dB (3 to 30), sorted, at most 64.
 *
 * @param given - Untrusted input.
 */
export function cleanDuckKeys(given: unknown): Keyframe[] {
  return cleanKeys(given, DUCK_RANGE.depth.min, DUCK_RANGE.depth.max);
}

/**
 * The commands that move the side-chain compressor's ratio along the depth curve (FFmpeg's `asendcmd` script text:
 * "seconds sidechaincompress ratio N; ..."). The curve is read every half second, so a linear slope becomes small
 * steps, and a command is written only where the ratio changes. Numbers only, never text from the page.
 *
 * @param keys - Cleaned depth keys.
 * @param total - The timeline's length in seconds (reading stops there).
 * @param fixed - The depth used before the first key (the curve itself holds its first value, so this is only a fallback).
 * @returns The script, or an empty string when the keys never change the ratio.
 */
export function duckRatioCommands(keys: readonly Keyframe[], total: number, fixed = DUCK_RANGE.depth.def): string {
  if (!keys.length) return "";
  const end = Math.min(Math.max(0, Number.isFinite(total) ? total : 0), 86_400);
  const out: string[] = [];
  let last = ratioFor(keyValueAt(keys, 0, fixed));
  const first = last;
  for (let t = 0.5; t <= end && out.length < 400; t += 0.5) {
    const r = ratioFor(keyValueAt(keys, t, fixed));
    if (r !== last) { out.push(`${t.toFixed(1)} sidechaincompress ratio ${r}`); last = r; }
  }
  return out.length ? `0.0 sidechaincompress ratio ${first}; ${out.join("; ")}` : "";
}

/** The ratio the compressor starts with when depth keys are set: the curve's value at the start. */
export function duckStartRatio(keys: readonly Keyframe[], fixed = DUCK_RANGE.depth.def): number {
  return ratioFor(keyValueAt(keys, 0, fixed));
}
