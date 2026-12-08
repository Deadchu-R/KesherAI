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
  return { threshold: Math.max(0.00098, Math.min(1, 10 ** (d.threshold / 20))), ratio: Math.min(20, Math.max(2, Math.round(1 + d.depth * 0.7))) };
}
