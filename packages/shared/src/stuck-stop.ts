/**
 * "Stop what is stuck" (Roee 9.12 17:07; WORK_LIST Autonomy item 09): in autonomous mode a run that makes no progress for
 * X minutes is stopped by itself, goes back to the queue once, and the second time is marked failed for review.
 *
 * Pure rules shared by the server (inbox-runner.ts, chat-run-guard.ts), the settings page and the chat tools. The
 * detector itself is `RunWatch` in packages/core/src/agent-watch.ts (progress = a new step, token, event or changed
 * file; `holdWhile` pauses it for an approval, a model load or an engine job).
 */
import { inAutonomousWindow } from "./autonomous-hours.js";

/** Settings › Task inbox › Autonomy › "Stop what is stuck" (`taskInbox.stuckStop`). */
export interface StuckStopSettings {
  /** The switch (default on). */
  enabled?: boolean;
  /** Minutes without progress before the run is stopped (default {@link STUCK_DEFAULT_MINUTES}, 1-120). */
  minutes?: number;
  /** The local day (`YYYY-MM-DD`) the owner turned it on for the whole day, also outside the autonomous hours. */
  ownerDay?: string;
}

/** The default minutes without progress. */
export const STUCK_DEFAULT_MINUTES = 15;
/** The most restarts a stuck task gets; the stop after that marks it failed. */
export const STUCK_MAX_RESTARTS = 1;
/** Every stuck note starts with this (English); the Hebrew half follows after a slash. */
export const STUCK_NOTE_PREFIX = "Stopped: no progress for";

/**
 * The minutes without progress, clamped to 1-120.
 *
 * @param s - The setting (may be missing).
 */
export function stuckMinutes(s?: StuckStopSettings): number {
  const n = Math.floor(Number(s?.minutes));
  return Number.isFinite(n) && n >= 1 ? Math.min(120, n) : STUCK_DEFAULT_MINUTES;
}

/**
 * The local day as `YYYY-MM-DD` (the PC's clock).
 *
 * @param now - The time.
 */
export function localDayOf(now: Date | number): string {
  const d = new Date(now);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
}

/**
 * Whether the stuck-stop applies to a run now: the switch is on, the run is autonomous (not one the owner started by
 * hand), and it is inside the autonomous hours or the owner turned it on for today. A running game never matters here.
 *
 * @param o.settings - `taskInbox.stuckStop`.
 * @param o.autonomousHours - `taskInbox.autonomousHours` (either stored shape; off = always inside).
 * @param o.byHand - The owner started this run by hand.
 * @param o.now - The time.
 */
export function stuckStopActive(o: { settings?: StuckStopSettings; autonomousHours?: unknown; byHand?: boolean; now: number }): boolean {
  if (o.settings?.enabled === false || o.byHand) return false;
  if (o.settings?.ownerDay === localDayOf(o.now)) return true;
  return inAutonomousWindow(o.now, o.autonomousHours);
}

/**
 * What happens to a task that was stopped for no progress: back to the queue the first time, failed the second.
 *
 * @param restarts - How many times it was already stopped for no progress.
 */
export function stuckOutcome(restarts: number | undefined): "requeue" | "fail" {
  return (restarts ?? 0) < STUCK_MAX_RESTARTS ? "requeue" : "fail";
}

/**
 * The note put on the task, English then Hebrew.
 *
 * @param minutes - The window that ran out.
 * @param outcome - What happens next.
 */
export function stuckNote(minutes: number, outcome: "requeue" | "fail"): string {
  return outcome === "requeue"
    ? `${STUCK_NOTE_PREFIX} ${minutes} min. It goes back to the queue once. / נעצר: אין התקדמות במשך ${minutes} דק׳. חוזר לתור פעם אחת.`
    : `${STUCK_NOTE_PREFIX} ${minutes} min, a second time. Marked failed for your review. / נעצר: אין התקדמות במשך ${minutes} דק׳, בפעם השנייה. סומן ככשלון לבדיקה שלך.`;
}

/**
 * Whether a task's note says it was stopped for no progress (for the "stopped for no progress" chip).
 *
 * @param note - The task's note.
 */
export function isStuckNote(note?: string): boolean {
  return !!note && note.startsWith(STUCK_NOTE_PREFIX);
}
