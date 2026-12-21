/**
 * Gemini Tasks guard: Google limits active scheduled tasks per account tier
 * (10 free, 50 Pro) and spaces runs in 5-hour windows. Pure helpers.
 */

/** Account tier of the Gemini account. */
export type GeminiTier = "free" | "pro";

/** Active scheduled tasks allowed per tier. */
export const GEMINI_TASK_CAPS: Readonly<Record<GeminiTier, number>> = { free: 10, pro: 50 };

/** Length of one run window in minutes (5 hours). */
export const GEMINI_WINDOW_MINUTES = 300;

/** Result of checking a new schedule against the cap. */
export interface GeminiCapCheck {
  /** The new schedule may be added. */
  allowed: boolean;
  /** Warn the user: at the cap, or one below it. */
  warn: boolean;
  cap: number;
  active: number;
  remaining: number;
  note?: string;
}

/**
 * Checks whether one more active Gemini schedule fits the tier cap.
 * Unknown tiers count as free (the stricter one).
 */
export function checkGeminiTaskCap(active: number, tier: unknown): GeminiCapCheck {
  const cap = GEMINI_TASK_CAPS[tier === "pro" ? "pro" : "free"];
  const n = Math.max(0, Math.floor(Number.isFinite(active) ? active : 0));
  const remaining = Math.max(0, cap - n);
  const allowed = remaining > 0;
  const warn = remaining <= 1;
  const note = !allowed
    ? `Gemini allows ${cap} active tasks on this plan; pause one before adding another.`
    : warn ? `Last free Gemini task slot (${cap} allowed on this plan).` : undefined;
  return { allowed, warn, cap, active: n, remaining, note };
}

/**
 * Picks start offsets (minutes after the window start, 0..299) for recurring
 * runs so they spread evenly across one 5-hour window instead of all firing
 * at once. Slot i of n starts at i * 300 / n, rounded down.
 */
export function staggerGeminiSlots(count: number): number[] {
  const n = Math.max(0, Math.floor(Number.isFinite(count) ? count : 0));
  return Array.from({ length: n }, (_, i) => Math.floor((i * GEMINI_WINDOW_MINUTES) / n));
}

/** Offset for the next new schedule given the offsets already used: the emptiest gap's start. */
export function nextGeminiSlot(used: readonly number[]): number {
  const pts = [...new Set(used.map((u) => ((Math.floor(u) % GEMINI_WINDOW_MINUTES) + GEMINI_WINDOW_MINUTES) % GEMINI_WINDOW_MINUTES))].sort((a, b) => a - b);
  if (pts.length === 0) return 0;
  let best = 0;
  let bestGap = -1;
  for (let i = 0; i < pts.length; i++) {
    const next = i + 1 < pts.length ? pts[i + 1]! : pts[0]! + GEMINI_WINDOW_MINUTES;
    const gap = next - pts[i]!;
    if (gap > bestGap) { bestGap = gap; best = pts[i]! + Math.floor(gap / 2); }
  }
  return best % GEMINI_WINDOW_MINUTES;
}
