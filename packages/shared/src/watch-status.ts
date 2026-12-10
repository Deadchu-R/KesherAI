/**
 * The watch's one-line status (Wear OS Tile and watch-face complication, apps/android/wear): how many tasks run, how
 * many approvals wait and the next change of the weekly schedule (autonomous work hours, quiet hours). Computed on the
 * computer from what it already knows, so the watch keeps only a few numbers and a line and never asks for more.
 * Everything here is pure (the clock is a parameter) and reads the PC's local time, like the schedule itself.
 *
 * Nothing private travels: counts, a schedule use and a clock time. No task titles, no chat text.
 */
import { isInSchedule, nextScheduleChange, normalizeSchedule } from "./schedule.js";

/** The schedules that can be "next" on the watch: the autonomous work hours and the quiet hours. */
export type WatchScheduleUse = "autonomous" | "quiet";

/** The next change of the weekly schedule the watch shows. */
export interface WatchNext {
  /** Which schedule changes. */
  use: WatchScheduleUse;
  /** What holds from then on: true = inside the hours (work hours begin, quiet begins), false = they end. */
  active: boolean;
  /** The moment (ms since 1970): the watch redraws then. */
  at: number;
  /** The PC's local clock time, `HH:MM` (so a watch in another time zone still shows the PC's time). */
  hhmm: string;
  /** Calendar days from today (0 = today, 1 = tomorrow). */
  days: number;
  /** The PC's weekday of the change (0 = Sunday), for a change further than tomorrow. */
  wd: number;
}

/** What the phone passes to the watch (`/kesher/status`, apps/android/wear/CONTRACT.md). */
export interface WatchStatus {
  v: 1;
  /** Tasks running now. */
  tasks: number;
  /** Approvals (asks) waiting for an answer. */
  approvals: number;
  /** Quiet hours are in force now (only approvals reach the phone and watch). */
  quiet: boolean;
  /** The soonest change of the autonomous hours or the quiet hours; missing when neither is on or none is coming. */
  next?: WatchNext;
}

/** What {@link watchStatusOf} reads. */
export interface WatchStatusInput {
  /** Tasks running now. */
  tasks: number;
  /** Approvals waiting. */
  approvals: number;
  /** `taskInbox.autonomousHours` (either stored shape; missing = off). */
  autonomousHours?: unknown;
  /** `notifications.quietHours` (either stored shape; missing = off). */
  quietHours?: unknown;
  /** The clock (a `Date` or epoch ms). */
  now: Date | number;
}

/** Counts above this show as "9+" on the watch. */
const MAX_SHOWN = 9;

/** A whole count, never negative or fractional (a bad input becomes 0). */
function count(n: unknown): number {
  return typeof n === "number" && Number.isFinite(n) ? Math.max(0, Math.floor(n)) : 0;
}

/** `HH:MM` of a moment on the PC's local clock. */
function hhmmOf(d: Date): string {
  return `${String(d.getHours()).padStart(2, "0")}:${String(d.getMinutes()).padStart(2, "0")}`;
}

/**
 * The status the watch shows.
 *
 * @param i - The counts, the two schedules and the clock.
 * @returns The status; `next` is the earlier change of the two schedules that are on.
 */
export function watchStatusOf(i: WatchStatusInput): WatchStatus {
  const now = new Date(i.now);
  const quiet = (() => {
    const s = normalizeSchedule(i.quietHours);
    return !!s?.enabled && isInSchedule(s, now);
  })();
  let next: WatchNext | undefined;
  for (const [use, cfg] of [["autonomous", i.autonomousHours], ["quiet", i.quietHours]] as const) {
    const c = nextScheduleChange(cfg, now);
    if (!c || (next && c.at.getTime() >= next.at)) continue;
    next = { use, active: c.active, at: c.at.getTime(), hhmm: hhmmOf(c.at), days: c.daysAhead, wd: c.at.getDay() };
  }
  return { v: 1, tasks: count(i.tasks), approvals: count(i.approvals), quiet, ...(next ? { next } : {}) };
}

/** Whether a value is a status the phone may pass on (the shape {@link watchStatusOf} makes; nothing else). */
export function isWatchStatus(v: unknown): v is WatchStatus {
  const s = v as Partial<WatchStatus> | null;
  return !!s && s.v === 1 && Number.isInteger(s.tasks) && Number.isInteger(s.approvals) && typeof s.quiet === "boolean";
}

const DAYS = {
  he: ["יום א׳", "יום ב׳", "יום ג׳", "יום ד׳", "יום ה׳", "יום ו׳", "שבת"],
  en: ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"],
} as const;

/** A count as the watch writes it: "9+" above nine. */
function shown(n: number): string {
  return n > MAX_SHOWN ? `${MAX_SHOWN}+` : String(n);
}

/**
 * The complication's short text: tasks running with a play mark, then the approvals waiting with a "!" (they need the
 * owner), or "-" when nothing runs and nothing waits. At most 7 characters.
 *
 * @param s - The status.
 */
export function watchShortText(s: WatchStatus): string {
  const parts: string[] = [];
  if (s.tasks > 0) parts.push(`${shown(s.tasks)}▶`);
  if (s.approvals > 0) parts.push(`${shown(s.approvals)}!`);
  return parts.length ? parts.join(" ") : "-";
}

/**
 * The second complication's short text: only the tasks running ("0", "2", "9+"), for a watch face that wants the
 * tasks apart from the approvals ({@link watchShortText} mixes both). At most 2 characters.
 *
 * @param s - The status.
 */
export function watchTasksText(s: WatchStatus): string {
  return shown(s.tasks);
}

/**
 * The Tile's second line: when the next schedule change comes, in the phone's language. Empty without one.
 *
 * @param s - The status.
 * @param lang - `he` or `en`.
 */
export function watchNextLine(s: WatchStatus, lang: "he" | "en"): string {
  const n = s.next;
  if (!n) return "";
  const he = lang === "he";
  const day = n.days === 0 ? "" : n.days === 1 ? (he ? "מחר " : "tomorrow ") : `${DAYS[lang][n.wd] ?? ""} `;
  const at = `${day}${n.hhmm}`;
  if (n.use === "quiet") return n.active ? (he ? `שקט מ-${at}` : `Quiet from ${at}`) : he ? `שקט עד ${at}` : `Quiet until ${at}`;
  return n.active ? (he ? `שעות עבודה מ-${at}` : `Work hours from ${at}`) : he ? `שעות עבודה עד ${at}` : `Work hours until ${at}`;
}

/**
 * The Tile's whole line: tasks, approvals and the next schedule change, in the phone's language.
 *
 * @param s - The status.
 * @param lang - `he` or `en`.
 * @returns For example "2 running · 1 waiting · Quiet until 07:00"; "Nothing running" when there is nothing at all.
 */
export function watchStatusLine(s: WatchStatus, lang: "he" | "en"): string {
  const he = lang === "he";
  const parts: string[] = [];
  if (s.tasks > 0) parts.push(he ? `${shown(s.tasks)} רצות` : `${shown(s.tasks)} running`);
  if (s.approvals > 0) parts.push(he ? `${shown(s.approvals)} ממתינות` : `${shown(s.approvals)} waiting`);
  if (!parts.length) parts.push(he ? "שום דבר לא רץ" : "Nothing running");
  const next = watchNextLine(s, lang);
  if (next) parts.push(next);
  return parts.join(" · ");
}

/** How long a status stays right with no schedule edge coming (2 h); the computer sends it again after half of that. */
export const WATCH_STATUS_MAX_AGE_MS = 2 * 60 * 60_000;

/**
 * When the watch's picture of this status goes stale: the next schedule change, else {@link WATCH_STATUS_MAX_AGE_MS}.
 *
 * @param s - The status.
 * @param now - The clock (ms).
 * @returns Ms from now (at least a second).
 */
export function watchStatusFreshMs(s: WatchStatus, now: number): number {
  const until = s.next ? s.next.at - now : WATCH_STATUS_MAX_AGE_MS;
  return Math.max(1000, Math.min(until, WATCH_STATUS_MAX_AGE_MS));
}

/** What goes over the Data Layer (`/kesher/status`): the status with its words already written, so the watch has no logic. */
export interface WatchStatusMessage extends WatchStatus {
  /** The complication's short text ({@link watchShortText}). */
  short: string;
  /** The tasks-only complication's text ({@link watchTasksText}). */
  tasksShort: string;
  /** The Tile's line in each language ({@link watchStatusLine}); the watch shows the one for its own language. */
  line: { he: string; en: string };
  /** The moment (ms since 1970) the watch stops trusting it. */
  until: number;
}

/** A status's `until` may be at most this far ahead (8 days; the longest a schedule change is ever away is a week). */
export const WATCH_UNTIL_MAX_AHEAD_MS = 8 * 24 * 60 * 60_000;

/** A status's `until` may be at most this far in the past (a minute of clock difference between the computer and the phone). */
export const WATCH_UNTIL_MAX_PAST_MS = 60_000;

/**
 * Whether an `until` time is believable: a whole number of ms, not in the past by more than a minute and not more than
 * 8 days ahead. The watch ({@link WATCH_UNTIL_MAX_AHEAD_MS} is the same limit in StatusStore.kt) drops a status that fails this.
 *
 * @param until - The time (ms since 1970).
 * @param now - The clock (ms).
 */
export function isSaneWatchUntil(until: unknown, now: number): until is number {
  return typeof until === "number" && Number.isFinite(until) && until >= now - WATCH_UNTIL_MAX_PAST_MS && until <= now + WATCH_UNTIL_MAX_AHEAD_MS;
}

/**
 * The status as the watch gets it.
 *
 * @param s - The status.
 * @param now - The clock (ms).
 */
export function watchStatusMessage(s: WatchStatus, now: number): WatchStatusMessage {
  return { ...s, short: watchShortText(s), tasksShort: watchTasksText(s), line: { he: watchStatusLine(s, "he"), en: watchStatusLine(s, "en") }, until: now + watchStatusFreshMs(s, now) };
}

/* ----------------------------------------------------------------------------------------------
 * Apple Watch budgets (WidgetKit timeline refresh ≤ 4/h per family, push ≤ 50/day, RelevanceKit
 * Smart Stack promotion ≤ 1 per 4 h). Pure helpers so the iOS companion can unit-test them
 * against a simulated 24 h event stream without touching WidgetKit or WCSession.
 * -------------------------------------------------------------------------------------------- */

/** Timeline refreshes allowed per complication family in one hour (watchOS WidgetKit limit). */
export const APPLE_WATCH_REFRESH_PER_HOUR = 4;

/** Push updates allowed across all families in one day (watchOS WidgetKit limit). */
export const APPLE_WATCH_PUSH_PER_DAY = 50;

/** Smart Stack promotions allowed in a 4-hour window (RelevanceKit budget). */
export const APPLE_WATCH_RELEVANCE_WINDOW_MS = 4 * 60 * 60_000;

/** Minimum score increase over the last promoted value before another promotion is allowed. */
export const APPLE_WATCH_RELEVANCE_MIN_DELTA = 3;

/** Below this remaining daily push budget, only critical updates are sent. */
export const APPLE_WATCH_CRITICAL_THRESHOLD = 8;

/** A schedule edge arriving within this window boosts the relevance score. */
const RELEVANCE_SCHEDULE_WINDOW_MS = 15 * 60_000;

/**
 * Relevance score for promoting the Rectangular complication into the Smart Stack. Higher is
 * more urgent: approvals dominate, running tasks add a little, an imminent schedule edge adds 5.
 *
 * @param s - The status.
 * @param now - The clock (ms).
 */
export function appleWatchRelevanceScore(s: WatchStatus, now: number): number {
  let score = s.approvals * 10 + s.tasks;
  if (s.next && s.next.at - now <= RELEVANCE_SCHEDULE_WINDOW_MS) score += 5;
  return score;
}

/** Whether a status change is critical and must consume a push slot even when the budget is low. */
export function isAppleWatchCriticalChange(prev: WatchStatus | undefined, next: WatchStatus): boolean {
  if (!prev) return true;
  // Crossings of 0↔1 for approvals or tasks are always critical (the complication's face changes).
  if ((prev.approvals === 0) !== (next.approvals === 0)) return true;
  if ((prev.tasks === 0) !== (next.tasks === 0)) return true;
  return false;
}

/**
 * Whether a routine (non-critical) update should be sent given the remaining daily push budget.
 * Critical updates ({@link isAppleWatchCriticalChange}) bypass this check.
 *
 * @param remainingPushes - Pushes left today.
 */
export function appleWatchShouldSendRoutine(remainingPushes: number): boolean {
  return remainingPushes > APPLE_WATCH_CRITICAL_THRESHOLD;
}

/**
 * Whether the Smart Stack may promote now: at most once per 4 h window, and only when the current
 * score exceeds the last promoted score by {@link APPLE_WATCH_RELEVANCE_MIN_DELTA}.
 *
 * @param score - Current relevance ({@link appleWatchRelevanceScore}).
 * @param lastPromotedScore - Score at the last promotion (undefined = never promoted).
 * @param lastPromotedAt - Ms of the last promotion (undefined = never promoted).
 * @param now - The clock (ms).
 */
export function appleWatchMayPromote(
  score: number,
  lastPromotedScore: number | undefined,
  lastPromotedAt: number | undefined,
  now: number,
): boolean {
  if (lastPromotedAt !== undefined && now - lastPromotedAt < APPLE_WATCH_RELEVANCE_WINDOW_MS) {
    // Inside the window: only promote if the score rose enough above the last one.
    return lastPromotedScore !== undefined && score >= lastPromotedScore + APPLE_WATCH_RELEVANCE_MIN_DELTA;
  }
  // Outside the window: any positive score may promote.
  return score > 0;
}
