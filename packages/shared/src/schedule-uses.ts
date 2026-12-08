/**
 * The other two uses of the weekly schedule (schedule.ts) next to the autonomous work hours: "Update hours" (when a
 * waiting update may install by itself) and "Quiet hours" (when the phone and watch stay quiet except for what needs
 * the owner). Both use the same editor and the same {@link isInSchedule}; only the meaning of "inside" differs, so it
 * is decided here once. Everything is pure (the clock is a parameter) and reads the PC's local time.
 */
import { categoryOfNote, type CategorizableNote } from "./notify-categories.js";
import { isInSchedule, normalizeSchedule } from "./schedule.js";

/** The uses of the shared schedule, in the order Settings lists them. */
export type ScheduleUse = "autonomous" | "updates" | "quiet";

/** All uses. */
export const SCHEDULE_USES: readonly ScheduleUse[] = ["autonomous", "updates", "quiet"];

/**
 * Whether `v` names a use.
 *
 * @param v - Any value (a request field, a tool argument).
 */
export function isScheduleUse(v: unknown): v is ScheduleUse {
  return typeof v === "string" && (SCHEDULE_USES as readonly string[]).includes(v);
}

/**
 * Whether a waiting update may install by itself now. Off or absent: always (the behaviour before update hours existed).
 * Only the automatic install is held: "stop everything and update now" never asks this, and a running game never
 * changes the answer.
 *
 * @param cfg - `taskInbox.updateHours` (either stored shape).
 * @param now - The clock.
 */
export function updatesAllowedNow(cfg: unknown, now: Date | number): boolean {
  return isInSchedule(cfg, now);
}

/**
 * Whether the quiet hours are on and it is inside them now. Off or absent: never quiet (nothing changes).
 *
 * @param cfg - `notifications.quietHours` (either stored shape).
 * @param now - The clock.
 */
export function quietNow(cfg: unknown, now: Date | number): boolean {
  const s = normalizeSchedule(cfg);
  return !!s?.enabled && isInSchedule(s, now);
}

/**
 * Whether the quiet hours keep a note off the phone and watch now. Only what needs the owner passes: approvals (an
 * agent waits for an approval or answer) and untagged alerts (disk, update waiting, security). Everything else stays
 * on this computer's list.
 *
 * @param note - The note (its own category or what it carries).
 * @param cfg - `notifications.quietHours`.
 * @param now - The clock.
 */
export function quietMutesNote(note: CategorizableNote, cfg: unknown, now: Date | number): boolean {
  if (!quietNow(cfg, now)) return false;
  const cat = categoryOfNote(note);
  return cat !== undefined && cat !== "approvals";
}
