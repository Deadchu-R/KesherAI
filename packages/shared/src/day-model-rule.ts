/**
 * "No local model by day unless the user acted" (Roee, WORK_LIST 0a, 15.12): by day the chat model on the graphics
 * card loads only for something the user did (a chat they wrote in, a model they picked, a setting, a button). A
 * background job (self-work, a routine's helper with no chat, the task inbox's local executor) waits for the night,
 * and a model a background job loaded is unloaded when the day starts, so the card is free when the owner sits down.
 *
 * "By day" is outside the autonomous work hours when the owner set them (Settings › Task inbox), else 08:00–23:00.
 * The switch `guard.backgroundByDay` (default off) lets background jobs load by day as before.
 *
 * @packageDocumentation
 */
import { isInSchedule, normalizeSchedule } from "./schedule.js";

/** The default night when no autonomous hours are set: 23:00 to 08:00. */
export const DEFAULT_NIGHT = { from: 23 * 60, to: 8 * 60 } as const;

/** The settings the rule reads. */
export interface DayModelSettings {
  /** `taskInbox.autonomousHours` (either stored shape); absent or off = the default night. */
  autonomousHours?: unknown;
  /** `guard.backgroundByDay`: true = background jobs may load by day (the rule is off). */
  backgroundByDay?: boolean;
}

/**
 * Whether it is "day" for the rule: outside the autonomous work hours when they are set and on, else outside
 * 23:00–08:00.
 *
 * @param now - The clock (local time is read from it).
 * @param s - The settings.
 * @returns True by day.
 */
export function isModelDay(now: Date | number, s: DayModelSettings = {}): boolean {
  const sched = normalizeSchedule(s.autonomousHours);
  if (sched?.enabled) return !isInSchedule(sched, now);
  const d = new Date(now);
  const at = d.getHours() * 60 + d.getMinutes();
  return at >= DEFAULT_NIGHT.to && at < DEFAULT_NIGHT.from;
}

/** The answer of {@link backgroundLoadVerdict}. */
export type BackgroundLoadVerdict = { ok: true } | { ok: false; en: string; he: string };

/**
 * Whether a background job (no chat of the user's asked) may load the chat model now.
 *
 * @param now - The clock.
 * @param s - The settings.
 * @returns Allowed, or the reason in both languages.
 */
export function backgroundLoadVerdict(now: Date | number, s: DayModelSettings = {}): BackgroundLoadVerdict {
  if (s.backgroundByDay || !isModelDay(now, s)) return { ok: true };
  return {
    ok: false,
    en: "By day the chat model loads only for you (a chat, a pick, a button): this background job waits for the night. Settings › Graphics card › \"Background jobs may load the model by day\" turns this off.",
    he: "ביום מודל הצ'אט נטען רק בשבילך (צ'אט, בחירה, כפתור): העבודה ברקע מחכה ללילה. אפשר לכבות בהגדרות › כרטיס מסך › \"עבודה ברקע יכולה לטעון מודל ביום\".",
  };
}

/** Load kinds a person's action stands behind (a helper is started from the user's chat); "request" is a background job. */
const USER_KINDS = new Set(["chosen", "chat", "settings", "update", "calibration", "setup", "benchmark", "helper", "startup"]);

/**
 * Whether a loaded model should go when the day starts: it was loaded for a background job (not for the user), the
 * rule is on, it is day, and nothing is using it now.
 *
 * @param o.kind - `loadedFor.kind` of the loaded model (absent: unknown, kept).
 * @param o.busy - A chat or job is answering on it now.
 * @param o.keepLoaded - The user chose to keep the chat model loaded (idle minutes 0).
 * @param now - The clock.
 * @param s - The settings.
 * @returns True to unload it.
 */
export function unloadAtDay(o: { kind?: string; busy: boolean; keepLoaded: boolean }, now: Date | number, s: DayModelSettings = {}): boolean {
  if (!o.kind || USER_KINDS.has(o.kind) || o.busy || o.keepLoaded || s.backgroundByDay) return false;
  return isModelDay(now, s);
}
