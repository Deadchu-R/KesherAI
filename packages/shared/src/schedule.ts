/**
 * A weekly schedule ("לוז") by days and hours, like an alarm-clock app or the Sensibo AC app: several rows, each with
 * days-of-week chips, a start and an end time (the window may cross midnight) and its own on/off switch.
 *
 * It is generic on purpose: the first use is the autonomous work hours (Settings › Task inbox), later ones are
 * updates, model-unload hours and quiet hours. Every check goes through {@link isInSchedule}; the next change for the
 * summary line comes from {@link nextScheduleChange}. Everything here is pure (the clock is a parameter) and reads
 * the PC's LOCAL time through `Date`'s own local getters, so daylight-saving shifts need no special case.
 */

/** Days of the week as `Date#getDay()` numbers: 0 = Sunday .. 6 = Saturday. */
export type WeekDay = 0 | 1 | 2 | 3 | 4 | 5 | 6;

/** One row: on which days a window starts, the window's local `HH:MM` start and end, and its own switch. */
export interface ScheduleRow {
  /** A short id that is stable while the row is edited (list keys, duplicate, delete). */
  id: string;
  enabled: boolean;
  /** The days the window STARTS on. A window that crosses midnight ends on the next day. */
  days: WeekDay[];
  /** Local `HH:MM`, included. */
  from: string;
  /** Local `HH:MM`, not included. Before `from`: the window crosses midnight. Equal to `from`: the whole day. */
  to: string;
  /** An optional name the owner gave the row ("Night builds", "Lunch"); cleaned and capped by {@link cleanRowLabel}. */
  label?: string;
}

/** The whole schedule: a master switch (off = no restriction at all) and the rows. */
export interface WeeklySchedule {
  enabled: boolean;
  rows: ScheduleRow[];
}

/** How many rows one schedule may hold (keeps the config and the UI small). */
export const MAX_SCHEDULE_ROWS = 20;

/** Every day of the week. */
export const ALL_DAYS: readonly WeekDay[] = [0, 1, 2, 3, 4, 5, 6];

/** The quick presets of the schedule's UI. */
export type SchedulePreset = "nightly" | "weekdays" | "weekend" | "always" | "never";

/** Names of the presets, in the order the UI shows them. */
export const SCHEDULE_PRESETS: readonly SchedulePreset[] = ["nightly", "weekdays", "weekend", "always", "never"];

/** Longest row label, in characters (code points). */
export const MAX_ROW_LABEL = 40;

/**
 * A row's name made safe to store and show: control and invisible formatting characters (including the ones that flip
 * text direction) are removed, runs of white space become one space, the ends are trimmed and it is cut to
 * {@link MAX_ROW_LABEL} characters. Not HTML-escaped: it is only ever shown as text.
 *
 * @param v - Anything (a stored value, a request field).
 * @returns The label, or undefined when it is not text or nothing is left.
 */
export function cleanRowLabel(v: unknown): string | undefined {
  if (typeof v !== "string") return undefined;
  const text = Array.from(v.slice(0, 400).replace(/[\p{Cc}\p{Cf}\u2028\u2029]/gu, " ").replace(/\s+/g, " ").trim()).slice(0, MAX_ROW_LABEL).join("").trim();
  return text || undefined;
}

const TIME_RE = /^([01]\d|2[0-3]):([0-5]\d)$/;

/**
 * Minutes since midnight of an `HH:MM` text.
 *
 * @param hhmm - The text (`00:00` to `23:59`).
 * @returns The minutes, or undefined when the text is not a valid time.
 */
export function minutesOfDay(hhmm: unknown): number | undefined {
  const m = typeof hhmm === "string" ? TIME_RE.exec(hhmm) : null;
  return m ? Number(m[1]) * 60 + Number(m[2]) : undefined;
}

/** A row id that is not used yet (`r1`, `r2`, ...). */
function freeId(rows: readonly ScheduleRow[]): string {
  const used = new Set(rows.map((r) => r.id));
  for (let i = 1; ; i++) if (!used.has(`r${i}`)) return `r${i}`;
}

/**
 * A new row.
 *
 * @param rows - The rows that exist (the id is made unique among them).
 * @param over - Fields to set; the rest is every day, 23:00 to 08:00, on.
 */
export function newScheduleRow(rows: readonly ScheduleRow[], over: Partial<Omit<ScheduleRow, "id">> = {}): ScheduleRow {
  return { id: freeId(rows), enabled: true, days: [...ALL_DAYS], from: "23:00", to: "08:00", ...over };
}

/** The default: off, with the nightly row the owner uses once it is turned on. */
export function defaultSchedule(): WeeklySchedule {
  return { enabled: false, rows: [{ id: "r1", enabled: true, days: [...ALL_DAYS], from: "23:00", to: "08:00" }] };
}

/**
 * The rows of a quick preset.
 *
 * @param name - The preset.
 * @param weekStartsSunday - True where the working week is Sunday to Thursday and the weekend is Friday and Saturday
 *   (Israel; the UI passes it for Hebrew); false: Monday to Friday and Saturday and Sunday.
 */
export function presetRows(name: SchedulePreset, weekStartsSunday = false): ScheduleRow[] {
  const work: WeekDay[] = weekStartsSunday ? [0, 1, 2, 3, 4] : [1, 2, 3, 4, 5];
  const rest: WeekDay[] = weekStartsSunday ? [5, 6] : [6, 0];
  switch (name) {
    case "nightly": return [{ id: "r1", enabled: true, days: [...ALL_DAYS], from: "23:00", to: "08:00" }];
    case "weekdays": return [{ id: "r1", enabled: true, days: work, from: "09:00", to: "17:00" }];
    case "weekend": return [{ id: "r1", enabled: true, days: rest, from: "00:00", to: "00:00" }];
    case "always": return [{ id: "r1", enabled: true, days: [...ALL_DAYS], from: "00:00", to: "00:00" }];
    case "never": return [];
  }
}

/** Whether `v` is a valid day number. */
const isDay = (v: unknown): v is WeekDay => typeof v === "number" && Number.isInteger(v) && v >= 0 && v <= 6;

/** Days as a sorted list without repeats; undefined when any entry is not a day. */
function cleanDays(v: unknown): WeekDay[] | undefined {
  if (!Array.isArray(v) || v.length > 7 || !v.every(isDay)) return undefined;
  return [...new Set(v)].sort((a, b) => a - b);
}

/**
 * Reads a stored schedule leniently (the config file, an old client): the weekly shape, or the OLD single-window shape
 * `{ enabled, from, to }` that becomes one row covering all days. Rows that are not valid are dropped.
 *
 * @param input - The stored value.
 * @returns The schedule, or undefined when there is nothing stored (absent = off, the default).
 */
export function normalizeSchedule(input: unknown): WeeklySchedule | undefined {
  if (!input || typeof input !== "object" || Array.isArray(input)) return undefined;
  const o = input as Record<string, unknown>;
  const enabled = o.enabled === true;
  if (!Array.isArray(o.rows)) {
    // The old shape (taskInbox.autonomousHours before the weekly schedule): one window, every day.
    const from = minutesOfDay(o.from) === undefined ? "23:00" : (o.from as string);
    const to = minutesOfDay(o.to) === undefined ? "08:00" : (o.to as string);
    return { enabled, rows: [{ id: "r1", enabled: true, days: [...ALL_DAYS], from, to }] };
  }
  const rows: ScheduleRow[] = [];
  for (const r of o.rows.slice(0, MAX_SCHEDULE_ROWS)) {
    if (!r || typeof r !== "object") continue;
    const x = r as Record<string, unknown>;
    const days = cleanDays(x.days);
    if (!days || minutesOfDay(x.from) === undefined || minutesOfDay(x.to) === undefined) continue;
    const id = typeof x.id === "string" && /^[\w-]{1,40}$/.test(x.id) && !rows.some((p) => p.id === x.id) ? x.id : freeId(rows);
    const label = cleanRowLabel(x.label);
    rows.push({ id, enabled: x.enabled !== false, days, from: x.from as string, to: x.to as string, ...(label ? { label } : {}) });
  }
  return { enabled, rows };
}

/**
 * Checks a schedule sent to the API and merges it over the current one. Accepts the weekly shape (`enabled`, `rows`)
 * and, for older clients, the old fields `from` / `to` which change the first row (made when there is none).
 *
 * @param input - The request's value.
 * @param cur - The current schedule (stored in either shape).
 * @returns The new schedule.
 * @throws When a field has the wrong type or a row is not valid.
 */
export function cleanSchedule(input: unknown, cur?: unknown): WeeklySchedule {
  if (!input || typeof input !== "object" || Array.isArray(input)) throw new Error("The schedule must be an object.");
  const o = input as Record<string, unknown>;
  const base = normalizeSchedule(cur) ?? defaultSchedule();
  const out: WeeklySchedule = { enabled: base.enabled, rows: base.rows.map((r) => ({ ...r, days: [...r.days] })) };
  if (o.enabled !== undefined) {
    if (typeof o.enabled !== "boolean") throw new Error("The schedule's enabled must be true or false.");
    out.enabled = o.enabled;
  }
  if (o.rows !== undefined) {
    if (!Array.isArray(o.rows) || o.rows.length > MAX_SCHEDULE_ROWS) throw new Error(`The schedule may have up to ${MAX_SCHEDULE_ROWS} rows.`);
    const rows: ScheduleRow[] = [];
    for (const r of o.rows) {
      if (!r || typeof r !== "object" || Array.isArray(r)) throw new Error("A schedule row must be an object.");
      const x = r as Record<string, unknown>;
      const days = cleanDays(x.days);
      if (!days) throw new Error("A row's days must be numbers 0 (Sunday) to 6 (Saturday).");
      if (minutesOfDay(x.from) === undefined || minutesOfDay(x.to) === undefined) throw new Error("A row's from and to must be times like 23:00.");
      if (x.enabled !== undefined && typeof x.enabled !== "boolean") throw new Error("A row's enabled must be true or false.");
      if (x.label !== undefined && x.label !== null && typeof x.label !== "string") throw new Error("A row's label must be text.");
      const id = typeof x.id === "string" && /^[\w-]{1,40}$/.test(x.id) && !rows.some((p) => p.id === x.id) ? x.id : freeId(rows);
      const label = cleanRowLabel(x.label);
      rows.push({ id, enabled: x.enabled !== false, days, from: x.from as string, to: x.to as string, ...(label ? { label } : {}) });
    }
    out.rows = rows;
  } else {
    for (const k of ["from", "to"] as const) {
      if (o[k] === undefined) continue;
      if (minutesOfDay(o[k]) === undefined) throw new Error(`The schedule's ${k} must be a time like 23:00.`);
      if (!out.rows.length) out.rows.push(newScheduleRow(out.rows));
      out.rows[0]![k] = o[k] as string;
    }
  }
  return out;
}

/** Whether one enabled row covers the local minute `at` of weekday `day`. */
function rowCovers(r: ScheduleRow, day: number, at: number): boolean {
  const from = minutesOfDay(r.from);
  const to = minutesOfDay(r.to);
  if (from === undefined || to === undefined) return false;
  if (from === to) return r.days.includes(day as WeekDay);
  if (from < to) return r.days.includes(day as WeekDay) && at >= from && at < to;
  return (r.days.includes(day as WeekDay) && at >= from) || (r.days.includes(((day + 6) % 7) as WeekDay) && at < to);
}

/**
 * Whether `date` is inside the schedule: the master switch is off (no restriction: always true), or some enabled row
 * covers it. Overlapping rows simply add up. A window starts on a listed day at `from` (included) and ends at `to`
 * (not included); when `to` is before `from` it ends the next day, and when they are equal it is the whole day.
 * Read by the PC's local clock.
 *
 * @param schedule - The schedule (either stored shape; undefined = off).
 * @param date - The moment (a `Date` or epoch ms; inject it in tests).
 */
export function isInSchedule(schedule: unknown, date: Date | number): boolean {
  const s = normalizeSchedule(schedule);
  if (!s?.enabled) return true;
  const d = new Date(date);
  const day = d.getDay();
  const at = d.getHours() * 60 + d.getMinutes();
  return s.rows.some((r) => r.enabled && rowCovers(r, day, at));
}

/** The next time {@link isInSchedule} flips. */
export interface ScheduleChange {
  /** The moment (local clock, to the minute). */
  at: Date;
  /** What the state is from then on: true = inside the schedule. */
  active: boolean;
  /** Calendar days from today to `at` in local time (0 = today, 1 = tomorrow). */
  daysAhead: number;
}

/**
 * The next moment the schedule flips between inside and outside, looking nine days ahead (a week plus the crossing).
 *
 * @param schedule - The schedule (either stored shape).
 * @param date - From when (not included).
 * @returns The change, or undefined when there is none (master switch off, always inside, or never inside).
 */
export function nextScheduleChange(schedule: unknown, date: Date | number): ScheduleChange | undefined {
  const s = normalizeSchedule(schedule);
  if (!s?.enabled) return undefined;
  const start = new Date(date);
  const now = start.getTime();
  const state0 = isInSchedule(s, start);
  const times = new Set<number>();
  for (let off = 0; off <= 9; off++) {
    // Midnight (a whole-day row begins and ends there) and each row's two edges, built from LOCAL parts so a daylight
    // saving day still lands on the right wall-clock time.
    const edges = ["00:00", ...s.rows.filter((r) => r.enabled).flatMap((r) => [r.from, r.to])];
    for (const e of edges) {
      const min = minutesOfDay(e);
      if (min === undefined) continue;
      const t = new Date(start.getFullYear(), start.getMonth(), start.getDate() + off, Math.floor(min / 60), min % 60).getTime();
      if (t > now) times.add(t);
    }
  }
  for (const t of [...times].sort((a, b) => a - b)) {
    const at = new Date(t);
    const active = isInSchedule(s, at);
    if (active !== state0) {
      const days = Math.round((new Date(at.getFullYear(), at.getMonth(), at.getDate()).getTime() - new Date(start.getFullYear(), start.getMonth(), start.getDate()).getTime()) / 86_400_000);
      return { at, active, daysAhead: days };
    }
  }
  return undefined;
}
