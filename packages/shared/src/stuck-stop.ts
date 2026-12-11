/**
 * "Stop what is stuck" (Roee 9.12 17:07; WORK_LIST Autonomy item 09): in autonomous mode a run that makes no progress for
 * X minutes is stopped by itself, goes back to the queue once, and the second time is marked failed for review.
 *
 * Pure rules shared by the server (inbox-runner.ts, chat-run-guard.ts), the settings page and the chat tools. The
 * detector itself is `RunWatch` in packages/core/src/agent-watch.ts (progress = a new step, token, event or changed
 * file; `holdWhile` pauses it for an approval, a model load, an engine job or a running game; the person using a chat
 * counts as progress). Every stop is recorded and told once (core stuck-stops.ts).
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

/** One stop for no progress, as the record keeps it (core stuck-stops.ts) and the card and the chat tool show it. */
export interface StuckStopRecord {
  /** A chat turn or an agent task (task inbox). */
  kind: "chat" | "task";
  /** The chat's or the task's id. */
  ref: string;
  /** Its title (cut to 120 characters). */
  title: string;
  /** The window that ran out. */
  minutes: number;
  /** What happened: back to the queue by itself, or stopped and waiting for "Continue what was running". */
  outcome: "requeue" | "waits";
  /** When (ms). */
  at: number;
}

/** How many stops the record keeps (newest first). */
export const STUCK_RECENT_MAX = 20;

/**
 * The grey note put in a chat whose turn was stopped (English then Hebrew; starts with {@link STUCK_NOTE_PREFIX}).
 *
 * @param minutes - The window that ran out.
 */
export function stuckChatNote(minutes: number): string {
  return `${STUCK_NOTE_PREFIX} ${minutes} min. "Continue what was running" brings it back. / נעצר: אין התקדמות במשך ${minutes} דק׳. "המשך את מה שרץ" מחזיר אותו.`;
}

/**
 * What the model is told when a stopped chat is continued (it checks what was done before going on).
 *
 * @param minutes - The window that ran out.
 */
export function stuckResumePrompt(minutes: number): string {
  return `This turn was stopped by itself after ${minutes} minutes without progress (autonomous mode). Continue the task from where it stopped. First look at the last tool results above to see what was already done, do not repeat finished steps, and if the same step keeps failing try another way or say what blocks you.`;
}

/**
 * One line for the phone and the lead channel, in the owner's language.
 *
 * @param r - The stop.
 * @param lang - `he` or `en`.
 */
export function stuckStopLine(r: Pick<StuckStopRecord, "kind" | "title" | "minutes" | "outcome">, lang: "he" | "en"): string {
  const what = r.kind === "chat" ? (lang === "he" ? "צ׳אט" : "Chat") : lang === "he" ? "משימה" : "Task";
  if (lang === "he") return `${what} "${r.title}" נעצר: אין התקדמות במשך ${r.minutes} דק׳. ${r.outcome === "requeue" ? "חזר לתור פעם אחת." : "\"המשך את מה שרץ\" מחזיר אותו."}`;
  return `${what} "${r.title}" stopped: no progress for ${r.minutes} min. ${r.outcome === "requeue" ? "It went back to the queue once." : "\"Continue what was running\" brings it back."}`;
}

/**
 * The record's entries that are valid, newest first, at most {@link STUCK_RECENT_MAX} (a damaged file is read safely).
 *
 * @param raw - What the file held.
 */
export function cleanStuckRecords(raw: unknown): StuckStopRecord[] {
  if (!Array.isArray(raw)) return [];
  const ok = raw.filter((x): x is StuckStopRecord => {
    const r = x as Partial<StuckStopRecord> | null;
    return !!r && (r.kind === "chat" || r.kind === "task") && typeof r.ref === "string" && r.ref.length <= 200 && typeof r.title === "string" && typeof r.minutes === "number" && (r.outcome === "requeue" || r.outcome === "waits") && typeof r.at === "number";
  });
  return ok.map((r) => ({ kind: r.kind, ref: r.ref, title: r.title.slice(0, 120), minutes: r.minutes, outcome: r.outcome, at: r.at })).sort((a, b) => b.at - a.at).slice(0, STUCK_RECENT_MAX);
}
