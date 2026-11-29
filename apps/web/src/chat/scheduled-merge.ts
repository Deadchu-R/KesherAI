/**
 * The unified "Scheduled" list (Settings › Scheduled, the page in the chat, the phone): the repeating chat tasks
 * (`/api/scheduled`), the one-shot chat timers (`/api/timers`) and the gate's scheduled plan steps
 * (`/api/gate/scheduled`, a busy PC's "Schedule" on the plan card) and the Travel page's price trackings
 * (`/api/travel/scheduled`, a saved card's "track the price drop") merged into rows in time order, the filter chips, and
 * the small pieces the "change time" editor needs (reading and writing the schedule grammar of
 * packages/core/src/chat-schedule.ts). Pure (no React, no clock), so it is tested on its own.
 *
 * Inbox tasks are not here: they have no run-at time (only the standing weekly copy, made by the inbox itself).
 */

/** A scheduled task as `/api/scheduled` lists it (the fields the list needs). */
export interface TaskItem {
  id: string;
  convId: string;
  convTitle: string;
  name: string;
  /** The schedule in the fixed grammar ("daily 08:30", "every 6 hours", or one ISO time). */
  when: string;
  /** Next run (ms). */
  due: number;
  paused?: boolean;
  newChat?: boolean;
  lastRun?: number;
  lastResult?: string;
}

/** A one-shot chat timer as `/api/timers` lists it. */
export interface TimerItem {
  id: string;
  convId: string;
  convTitle: string;
  prompt: string;
  due: number;
  kind?: "checkback" | "scheduled";
}

/** A plan step scheduled from the plan card ("Schedule" on a busy PC), as `/api/gate/scheduled` lists it. */
export interface PlanItem {
  /** The plan's id. */
  id: string;
  convId: string;
  convTitle: string;
  /** What the step makes. */
  title: string;
  /** When it starts (ms); none for "when the game / heavy app closes". */
  due?: number;
  afterFree: boolean;
}

/** A price tracking from the Travel page, as `/api/travel/scheduled` lists it. */
export interface WatchItem {
  id: string;
  title: string;
  /** "every 6 hours" / "daily 09:00". */
  when: string;
  due: number;
  paused: boolean;
  until?: string;
  lastRun?: number;
  lastResult?: string;
}

/** The filter chips. */
export type ScheduledFilter = "all" | "repeating" | "once" | "paused";

/** One row of the unified list. */
export interface ScheduledRow {
  /** Unique across both sources. */
  key: string;
  /** `task`: a scheduled chat task (can run now, pause); `timer`: a one-shot timer; `plan`: a plan step on hold for its time; `watch`: a Travel price tracking (can run now, pause). */
  source: "task" | "timer" | "plan" | "watch";
  id: string;
  /** What it does: the task's name, or the timer's first line. */
  title: string;
  convId: string;
  convTitle: string;
  /** Next run (ms). */
  due: number;
  /** The schedule text of a task; a timer has none. */
  when?: string;
  /** Runs again and again (a task whose `when` is not one date). */
  repeats: boolean;
  paused: boolean;
  /** A check-back the model set for itself. */
  checkback: boolean;
  newChat: boolean;
  lastRun?: number;
  lastResult?: string;
  /** A plan step that starts when the game / heavy app closes (no time: sorted after the timed rows). */
  afterFree?: boolean;
}

/** A timer's first line, cut to a title. */
function titleOfPrompt(prompt: string): string {
  const line = prompt.trim().split(/\r?\n/, 1)[0] ?? "";
  return line.length > 80 ? `${line.slice(0, 79)}…` : line;
}

/** @returns Whether a schedule text is a repeat (not one date and time). */
export function repeatsWhen(when: string): boolean {
  return !/^\d{4}-\d{2}-\d{2}/.test(when);
}

/**
 * Merges the tasks and the timers into rows: what is waiting first by its next run, paused tasks after them (their
 * next run is not coming), then filters.
 *
 * @param tasks - From `/api/scheduled`.
 * @param timers - From `/api/timers` (a scheduled task listed there too is ignored).
 * @param filter - `repeating` (repeats), `once` (one time: a timer, a plan step or a one-date task), `paused`, or `all`.
 * @param plans - From `/api/gate/scheduled`.
 * @param watches - From `/api/travel/scheduled` (the Travel page's price trackings; their link is the Travel page).
 * @returns The rows to show.
 */
export function mergeScheduled(tasks: readonly TaskItem[], timers: readonly TimerItem[], filter: ScheduledFilter = "all", plans: readonly PlanItem[] = [], watches: readonly WatchItem[] = []): ScheduledRow[] {
  const rows: ScheduledRow[] = [
    ...tasks.map((t): ScheduledRow => ({
      key: `task:${t.id}`, source: "task", id: t.id, title: t.name, convId: t.convId, convTitle: t.convTitle, due: t.due, when: t.when,
      repeats: repeatsWhen(t.when), paused: !!t.paused, checkback: false, newChat: !!t.newChat,
      ...(t.lastRun !== undefined ? { lastRun: t.lastRun } : {}), ...(t.lastResult !== undefined ? { lastResult: t.lastResult } : {}),
    })),
    ...timers.filter((t) => t.kind !== "scheduled").map((t): ScheduledRow => ({
      key: `timer:${t.id}`, source: "timer", id: t.id, title: titleOfPrompt(t.prompt), convId: t.convId, convTitle: t.convTitle, due: t.due,
      repeats: false, paused: false, checkback: t.kind === "checkback", newChat: false,
    })),
    ...plans.map((p): ScheduledRow => ({
      key: `plan:${p.id}`, source: "plan", id: p.id, title: p.title, convId: p.convId, convTitle: p.convTitle, due: p.due ?? Number.MAX_SAFE_INTEGER,
      repeats: false, paused: false, checkback: false, newChat: false, ...(p.afterFree ? { afterFree: true } : {}),
    })),
    ...watches.map((w): ScheduledRow => ({
      key: `watch:${w.id}`, source: "watch", id: w.id, title: `🔔 ${w.title}`, convId: "", convTitle: "", due: w.due, when: w.when,
      repeats: true, paused: w.paused, checkback: false, newChat: false,
      ...(w.lastRun !== undefined ? { lastRun: w.lastRun } : {}), ...(w.lastResult !== undefined ? { lastResult: w.lastResult } : {}),
    })),
  ];
  rows.sort((a, b) => Number(a.paused) - Number(b.paused) || a.due - b.due);
  return rows.filter((r) => filter === "all" || (filter === "repeating" ? r.repeats : filter === "once" ? !r.repeats : r.paused));
}

/** @returns How many rows each chip would show (for the numbers on the chips). */
export function filterCounts(tasks: readonly TaskItem[], timers: readonly TimerItem[], plans: readonly PlanItem[] = [], watches: readonly WatchItem[] = []): Record<ScheduledFilter, number> {
  const n = (f: ScheduledFilter) => mergeScheduled(tasks, timers, f, plans, watches).length;
  return { all: n("all"), repeating: n("repeating"), once: n("once"), paused: n("paused") };
}

/**
 * The route base of a row's actions (cancel, change time).
 *
 * @param r - The row.
 * @returns `/api/scheduled`, `/api/timers`, `/api/gate/scheduled` or `/api/travel/scheduled`.
 */
export function rowBase(r: Pick<ScheduledRow, "source">): string {
  return r.source === "task" ? "/api/scheduled" : r.source === "plan" ? "/api/gate/scheduled" : r.source === "watch" ? "/api/travel/scheduled" : "/api/timers";
}

/** The repeat rules the editor offers (what the server's grammar can say). */
export type RepeatKind = "daily" | "weekdays" | "weekly" | "every";

/** The editor's fields for a repeat. */
export interface RepeatParts {
  kind: RepeatKind;
  /** "HH:MM" (daily, weekdays, weekly). */
  time: string;
  /** Three letters (weekly). */
  day: string;
  /** 1 to 168 (every). */
  hours: number;
}

/** The days of the week as the grammar names them, Sunday first. */
export const WEEK_DAYS = ["sun", "mon", "tue", "wed", "thu", "fri", "sat"] as const;

/**
 * Reads a stored schedule text into the editor's fields.
 *
 * @param when - "daily 08:30", "weekdays 09:00", "weekly mon 18:00", "every 6 hours".
 * @returns The fields (defaults for what the rule does not have), or undefined for one date (not a repeat).
 */
export function parseRepeat(when: string): RepeatParts | undefined {
  const base = { time: "09:00", day: "mon", hours: 6 };
  let m: RegExpExecArray | null;
  if ((m = /^(daily|weekdays) (\d{2}:\d{2})$/.exec(when))) return { ...base, kind: m[1] as RepeatKind, time: m[2]! };
  if ((m = /^weekly (\w{3}) (\d{2}:\d{2})$/.exec(when))) return { ...base, kind: "weekly", day: m[1]!, time: m[2]! };
  if ((m = /^every (\d+) hours$/.exec(when))) return { ...base, kind: "every", hours: Number(m[1]) };
  return undefined;
}

/**
 * Writes the editor's fields as the schedule text the server reads.
 *
 * @param p - The fields.
 * @returns The text, or an error message key (`time`, `hours`) when a field is not valid.
 */
export function buildRepeat(p: RepeatParts): { when: string } | { error: "time" | "hours" } {
  if (p.kind === "every") return Number.isInteger(p.hours) && p.hours >= 1 && p.hours <= 168 ? { when: `every ${p.hours} hours` } : { error: "hours" };
  if (!/^([01]\d|2[0-3]):[0-5]\d$/.test(p.time)) return { error: "time" };
  return { when: p.kind === "weekly" ? `weekly ${p.day} ${p.time}` : `${p.kind} ${p.time}` };
}

const pad = (n: number) => String(n).padStart(2, "0");

/** @returns A time as the value of `<input type="datetime-local">` (local, "2026-12-01T09:00"). */
export function toLocalInput(ms: number): string {
  const d = new Date(ms);
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

/**
 * Reads a `datetime-local` value as an instant for the server.
 *
 * @param value - "2026-12-01T09:00" (this device's time).
 * @param now - The time now (ms).
 * @returns The ISO time (UTC), or "invalid" / "past" (less than 30 seconds ahead, the server's rule).
 */
export function fromLocalInput(value: string, now: number): { at: string } | { error: "invalid" | "past" } {
  const ms = new Date(value).getTime();
  if (!value || Number.isNaN(ms)) return { error: "invalid" };
  return ms < now + 30_000 ? { error: "past" } : { at: new Date(ms).toISOString() };
}

/**
 * How far a next run is, in the largest whole unit (rounded up for minutes, so "in 1 min" is never "in 0 min").
 *
 * @param due - Next run (ms).
 * @param now - The time now (ms).
 * @returns A number and its unit; `late` when it is already past.
 */
export function relativeParts(due: number, now: number): { n: number; unit: "min" | "h" | "d"; late: boolean } {
  const diff = due - now;
  const min = Math.max(1, Math.ceil(Math.abs(diff) / 60_000));
  const late = diff < 0;
  if (min < 60) return { n: min, unit: "min", late };
  if (min < 48 * 60) return { n: Math.round(min / 60), unit: "h", late };
  return { n: Math.round(min / 1440), unit: "d", late };
}
