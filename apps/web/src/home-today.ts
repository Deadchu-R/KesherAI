/**
 * The pure half of the Home's personal blocks (PersonalHome): what is on today's schedule, from data the app already has,
 * and the order of the blocks by what the person needs now. No React and no network.
 */
import type { ScheduledRow } from "./chat/scheduled-merge";

/** A study plan as `/api/study/plans` lists it (the fields the schedule needs). */
export interface StudyPlanItem {
  id: string;
  title: string;
  steps: ReadonlyArray<{ title: string; date: string; minutes: number; done?: boolean }>;
}

/** One line of today's schedule. */
export interface TodayRow {
  key: string;
  title: string;
  href: string;
  kind: "scheduled" | "reminder" | "plan" | "watch" | "study";
  /** When it starts (ms); none for a study step (a day, no hour) and for "when the computer is free". */
  at?: number;
  minutes?: number;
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
 * @returns `today`, and `next` (the first one after today) for a day with nothing on it.
 */
export function todaySchedule(rows: readonly ScheduledRow[], plans: readonly StudyPlanItem[], now: number): { today: TodayRow[]; next?: TodayRow } {
  const end = new Date(now).setHours(24, 0, 0, 0);
  const live = rows.filter((r) => !r.paused).map(toRow).sort((a, b) => (a.at ?? Infinity) - (b.at ?? Infinity));
  const study = plans.flatMap((p) =>
    p.steps.flatMap((s, i): TodayRow[] =>
      !s.done && planDay(s.date) === dayKey(now) ? [{ key: `study:${p.id}:${i}`, title: s.title, href: "#/study", kind: "study", minutes: s.minutes }] : [],
    ),
  );
  const today = [...live.filter((r) => r.at === undefined || r.at < end), ...study];
  const next = live.find((r) => r.at !== undefined && r.at >= end);
  return { today, ...(next ? { next } : {}) };
}

/**
 * The blocks in the order the person needs them: those with something in them first, the empty ones after, each group in
 * the given order (so a block never moves only because its number changed).
 */
export function byNeed<T extends { count: number }>(blocks: readonly T[]): T[] {
  return [...blocks.filter((b) => b.count > 0), ...blocks.filter((b) => b.count === 0)];
}
