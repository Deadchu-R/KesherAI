/**
 * The pure half of the Home's personal blocks (PersonalHome): what is on today's schedule, from data the app already has,
 * and the free time in it. No React and no network.
 */
import type { ScheduledRow } from "./chat/scheduled-merge";

/** A study plan as `/api/study/plans` lists it (the fields the schedule needs). */
export interface StudyPlanItem {
  id: string;
  title: string;
  steps: ReadonlyArray<{ title: string; date: string; minutes: number; done?: boolean }>;
}

/** An event as `/api/google/events` lists it; an all-day one has dates (`YYYY-MM-DD`, the end day not included). */
export interface CalendarEvent {
  id: string;
  title: string;
  start: string;
  end: string;
  link: string;
}

/** One line of today's schedule. */
export interface TodayRow {
  key: string;
  title: string;
  href: string;
  kind: "scheduled" | "reminder" | "plan" | "watch" | "study" | "event" | "free";
  /** When it starts (ms); none for a study step (a day, no hour) and for "when the computer is free". */
  at?: number;
  /** When a calendar event ends (ms). */
  end?: number;
  minutes?: number;
  /** An all-day calendar event. */
  allDay?: boolean;
}

const pad = (n: number) => String(n).padStart(2, "0");
/** The day as a calendar date (`YYYY-MM-DD`). */
const isoDay = (ms: number) => {
  const d = new Date(ms);
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
};

/** Events that are not over yet, as rows: a timed one at its start, an all-day one with no hour on its days. */
function eventRows(events: readonly CalendarEvent[], now: number): TodayRow[] {
  const today = isoDay(now);
  return events.flatMap((e): TodayRow[] => {
    const base = { key: `event:${e.id}`, title: e.title, href: e.link || "https://calendar.google.com", kind: "event" as const };
    if (e.start.length === 10) return e.start <= today && today < e.end ? [{ ...base, allDay: true }] : [];
    return Date.parse(e.end) > now ? [{ ...base, at: Date.parse(e.start), end: Date.parse(e.end) }] : [];
  });
}

const dayKey = (ms: number) => {
  const d = new Date(ms);
  return `${d.getFullYear()}-${d.getMonth() + 1}-${d.getDate()}`;
};
/** `YYYY-MM-DD` (the study plan's dates) as the same key. */
const planDay = (date: string) => date.split("-").map(Number).join("-");

const KIND = { task: "scheduled", timer: "reminder", plan: "plan", watch: "watch" } as const;

function toRow(r: ScheduledRow): TodayRow {
  return {
    key: r.key,
    title: r.title,
    href: r.source === "watch" ? "#/travel" : r.convId ? `#/c/${r.convId}` : "#/scheduled",
    kind: KIND[r.source],
    ...(r.afterFree && r.due === Number.MAX_SAFE_INTEGER ? {} : { at: r.due }),
  };
}

/**
 * Today's schedule: what is due until midnight (late ones too) by the hour, then what has no hour.
 *
 * @param rows - `mergeScheduled`'s rows; paused ones are left out.
 * @param plans - The study plans: their open steps dated today.
 * @param now - The time now (ms).
 * @param events - The calendar's events; the ones that ended are left out.
 * @returns `today`, and `next` (the first one after today) for a day with nothing on it.
 */
export function todaySchedule(rows: readonly ScheduledRow[], plans: readonly StudyPlanItem[], now: number, events: readonly CalendarEvent[] = []): { today: TodayRow[]; next?: TodayRow } {
  const end = new Date(now).setHours(24, 0, 0, 0);
  const live = [...rows.filter((r) => !r.paused).map(toRow), ...eventRows(events, now)].sort((a, b) => (a.at ?? Infinity) - (b.at ?? Infinity));
  const study = plans.flatMap((p) =>
    p.steps.flatMap((s, i): TodayRow[] =>
      !s.done && planDay(s.date) === dayKey(now) ? [{ key: `study:${p.id}:${i}`, title: s.title, href: "#/study", kind: "study", minutes: s.minutes }] : [],
    ),
  );
  const today = [...live.filter((r) => r.at === undefined || r.at < end), ...study];
  const next = live.find((r) => r.at !== undefined && r.at >= end);
  return { today, ...(next ? { next } : {}) };
}

/** A reminder or a scheduled run has no end: it is taken to hold this long. */
const ITEM_MS = 30 * 60_000;
/** A shorter hole between two items is not called free time. */
const FREE_MS = 60 * 60_000;

/**
 * Today's rows with the free time between them: a row for every gap of an hour or more between now, the timed items
 * and each other (nothing is said about the time after the last one).
 */
export function withFree(rows: readonly TodayRow[], now: number): TodayRow[] {
  const out: TodayRow[] = [];
  let busyTo = now;
  for (const r of rows) {
    if (r.at !== undefined) {
      if (r.at - busyTo >= FREE_MS) out.push({ key: `free:${busyTo}`, title: "", href: "#/scheduled", kind: "free", at: busyTo, minutes: Math.floor((r.at - busyTo) / 60_000) });
      busyTo = Math.max(busyTo, r.end ?? r.at + ITEM_MS);
    }
    out.push(r);
  }
  return out;
}
