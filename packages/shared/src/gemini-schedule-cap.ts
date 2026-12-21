/**
 * Gemini scheduled actions: the plan's cap on active schedules per account (free 10, Pro 50) and the staggering of
 * their start times across 5-hour windows. Pure; the agents' hours (research-agents.ts) stay as they are.
 */

/** Gemini plans that differ in how many scheduled actions an account may keep active. */
export type GeminiPlan = "free" | "pro";

/** Active scheduled actions per account, by plan. */
export const GEMINI_SCHEDULE_CAPS: Record<GeminiPlan, number> = { free: 10, pro: 50 };

/** Length of one usage window, in hours. */
export const GEMINI_WINDOW_HOURS = 5;

/** @returns "pro" for "pro", otherwise "free" (the default for a missing or unknown setting). */
export function geminiPlanOf(setting: unknown): GeminiPlan {
  return typeof setting === "string" && setting.trim().toLowerCase() === "pro" ? "pro" : "free";
}

/**
 * Whether one more schedule fits the plan's cap.
 *
 * @param active - How many schedules are active on the account now.
 * @param plan - The account's plan.
 * @param he - Write the refusal in Hebrew.
 * @returns `ok`, or the cap and a clear message.
 */
export function checkScheduleCap(active: number, plan: GeminiPlan, he = false): { ok: true } | { ok: false; cap: number; message: string } {
  const cap = GEMINI_SCHEDULE_CAPS[plan];
  if (active < cap) return { ok: true };
  const message = he
    ? `אפשר להחזיק עד ${cap} פעולות מתוזמנות פעילות בחשבון (תוכנית ${plan === "pro" ? "Pro" : "חינמית"}). מחקו אחת לפני שמוסיפים עוד.`
    : `A ${plan === "pro" ? "Pro" : "free"} account can keep ${cap} active scheduled actions. Delete one before adding another.`;
  return { ok: false, cap, message };
}

/**
 * Start hours for `count` schedules so that no more than `perWindow` start inside any one 5-hour window. Slots are
 * spread evenly over the day (one every `24 / count` hours, whole hours), then pushed apart when a window is full.
 *
 * @param count - How many schedules.
 * @param perWindow - How many may start in one window (at least 1).
 * @returns Start hours 0–23 in order, or fewer than `count` when the day cannot hold them all.
 */
export function staggerHours(count: number, perWindow = 1): number[] {
  const per = Math.max(1, Math.floor(perWindow));
  const n = Math.max(0, Math.floor(count));
  const out: number[] = [];
  /** True when adding hour `h` keeps every 5-hour window that contains it at `per` starts or fewer. */
  const fits = (h: number): boolean => {
    for (let s = h - GEMINI_WINDOW_HOURS + 1; s <= h; s++) {
      const inWin = out.filter((o) => ((o - s + 48) % 24) < GEMINI_WINDOW_HOURS).length;
      if (inWin + 1 > per) return false;
    }
    return true;
  };
  for (let i = 0; i < n; i++) {
    const want = Math.floor((i * 24) / n);
    let placed = false;
    for (let d = 0; d < 24; d++) {
      const h = (want + d) % 24;
      if (!out.includes(h) && fits(h)) { out.push(h); placed = true; break; }
    }
    if (!placed) break;
  }
  return out;
}
