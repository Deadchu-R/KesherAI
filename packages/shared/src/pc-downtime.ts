/**
 * "The PC was down": what happened while KesherAI did not run (Roee 9.12: after a Windows update restart the PC sat
 * at the sign-in screen all night, so the night's work did not run, and nobody could tell why). Pure functions, no
 * clock and no I/O (the caller passes the times), shared by the PC (finds it at start), the hub (keeps the last
 * record, sends the "PC offline" note) and every screen (one plain line, Hebrew and English).
 *
 * Detection: the PC writes a "last alive" time every minute. At the next start the gap between that time and now is
 * the downtime. The operating system's boot time tells what kind it was: a boot after the last alive time means
 * Windows restarted (and the time from that boot to KesherAI's start is how long it waited at the sign-in screen,
 * because KesherAI starts only after sign-in); no boot means KesherAI was only closed or crashed; a clean goodbye
 * (the app said it was closing or updating) says so. Nothing here reads, stores or enters a password.
 */
import { agoText, sinceClock } from "./device-status.js";
import { isInSchedule, normalizeSchedule, type WeeklySchedule } from "./schedule.js";

/** Why the PC was down, as far as it can be told. */
export type DowntimeKind =
  /** Windows (or the system) restarted and KesherAI started only long after: the PC waited at the sign-in screen. */
  | "signin-wait"
  /** The system restarted and KesherAI came back soon after (autostart worked). */
  | "restart"
  /** KesherAI was closed by hand or by an update (it said so) with no system restart. */
  | "closed"
  /** No restart and no goodbye: a crash, a power cut, or the PC slept (the log cannot tell which). */
  | "unknown";

/** One stretch the PC was down. Times are ISO strings (the screen turns them into its own local clock). */
export interface DowntimeRecord {
  /** The last time KesherAI was known alive before the gap. */
  from: string;
  /** When KesherAI started again. */
  to: string;
  kind: DowntimeKind;
  /** The system's boot time inside the gap, when there was a restart. */
  bootAt?: string;
  /** Minutes from that boot to KesherAI's start (the sign-in wait). */
  waitedMin?: number;
}

/** A gap shorter than this is only an app restart or update, not downtime worth a line (minutes). */
export const DOWNTIME_MIN_MINUTES = 10;

/** A start this long after the boot (minutes) means nobody or nothing signed in meanwhile. */
export const SIGNIN_WAIT_MINUTES = 15;

/** What the PC knows when it starts. */
export interface DowntimeInput {
  /** The last "alive" time written before this start (ms), undefined on a first start. */
  lastAliveAt?: number;
  /** Now (ms): KesherAI's start. */
  now: number;
  /** The system's boot time (ms): now minus its uptime. Undefined when unknown. */
  bootAt?: number;
  /** The app said goodbye (closing, updating) at this time (ms), after the last alive time. */
  goodbyeAt?: number;
}

/**
 * Finds out whether the PC was down before this start and why.
 *
 * @param i - The times the PC knows.
 * @returns The record, or undefined when there was no gap worth saying (a first start, or a short restart).
 */
export function detectDowntime(i: DowntimeInput): DowntimeRecord | undefined {
  const last = i.lastAliveAt;
  if (last === undefined || !Number.isFinite(last) || i.now - last < DOWNTIME_MIN_MINUTES * 60_000) return undefined;
  const iso = (ms: number) => new Date(ms).toISOString();
  // A boot inside the gap (with a minute of slack for clock rounding) means the system restarted.
  const restarted = i.bootAt !== undefined && Number.isFinite(i.bootAt) && i.bootAt > last - 60_000 && i.bootAt <= i.now;
  const base = { from: iso(last), to: iso(i.now) };
  if (restarted) {
    const waitedMin = Math.max(0, Math.round((i.now - i.bootAt!) / 60_000));
    return { ...base, kind: waitedMin >= SIGNIN_WAIT_MINUTES ? "signin-wait" : "restart", bootAt: iso(i.bootAt!), waitedMin };
  }
  if (i.goodbyeAt !== undefined && i.goodbyeAt >= last - 60_000) return { ...base, kind: "closed" };
  return { ...base, kind: "unknown" };
}

/**
 * Reads a record from untrusted input (a hub frame, a stored file): known fields, valid times, bounded numbers.
 *
 * @param x - The input.
 * @returns A clean record, or undefined when it is not one.
 */
export function cleanDowntime(x: unknown): DowntimeRecord | undefined {
  if (!x || typeof x !== "object") return undefined;
  const o = x as Record<string, unknown>;
  const time = (v: unknown): string | undefined => (typeof v === "string" && v.length <= 40 && !Number.isNaN(Date.parse(v)) ? new Date(v).toISOString() : undefined);
  const from = time(o.from);
  const to = time(o.to);
  const kind = o.kind === "signin-wait" || o.kind === "restart" || o.kind === "closed" || o.kind === "unknown" ? o.kind : undefined;
  if (!from || !to || !kind || Date.parse(to) < Date.parse(from)) return undefined;
  const bootAt = time(o.bootAt);
  const waitedMin = typeof o.waitedMin === "number" && Number.isFinite(o.waitedMin) && o.waitedMin >= 0 ? Math.min(Math.floor(o.waitedMin), 60 * 24 * 30) : undefined;
  return { from, to, kind, ...(bootAt ? { bootAt } : {}), ...(waitedMin !== undefined ? { waitedMin } : {}) };
}

/**
 * "7 h 18 min" / "7 שע' 18 דק'": a length of time in minutes.
 *
 * @param min - Minutes.
 * @param he - Hebrew (true) or English.
 */
export function durationText(min: number, he: boolean): string {
  const m = Math.max(0, Math.round(min));
  const h = Math.floor(m / 60);
  const r = m % 60;
  if (h === 0) return he ? `${r} דק'` : `${r} min`;
  if (r === 0) return he ? `${h} שע'` : `${h} h`;
  return he ? `${h} שע' ${r} דק'` : `${h} h ${r} min`;
}

/**
 * The one plain line for a record, for the status, the chat and the report: "The PC was down 01:29 to 08:47 (7 h 18
 * min): Windows restarted and the PC waited at the sign-in screen."
 *
 * @param r - The record.
 * @param now - Now (ms), to say "29.11 01:29" for an earlier day.
 * @param he - Hebrew (true) or English.
 */
export function downtimeText(r: DowntimeRecord, now: number, he: boolean): string {
  const span = `${sinceClock(r.from, now)} – ${sinceClock(r.to, now)}`;
  const len = durationText((Date.parse(r.to) - Date.parse(r.from)) / 60_000, he);
  const why: Record<DowntimeKind, [string, string]> = {
    "signin-wait": [`Windows הופעל מחדש ${r.bootAt ? `ב-${sinceClock(r.bootAt, now)} ` : ""}והמחשב חיכה במסך הכניסה (כ-${durationText(r.waitedMin ?? 0, true)}) עד שנכנסת`, `Windows restarted${r.bootAt ? ` at ${sinceClock(r.bootAt, now)}` : ""} and the PC waited at the sign-in screen (about ${durationText(r.waitedMin ?? 0, false)}) until someone signed in`],
    restart: ["Windows הופעל מחדש וחזר מעצמו", "Windows restarted and came back by itself"],
    closed: ["KesherAI נסגר (ידנית או לעדכון)", "KesherAI was closed (by hand or for an update)"],
    unknown: ["לא ידוע: המחשב ישן, נכבה בלי להודיע, או KesherAI קרס", "unknown: the PC slept, lost power without saying so, or KesherAI crashed"],
  };
  return he ? `המחשב היה למטה ${span} (${len}): ${why[r.kind][0]}` : `The PC was down ${span} (${len}): ${why[r.kind][1]}`;
}

/** Whether the record is one the owner can fix with the Computer help card (a restart that waited for a sign-in). */
export function downtimeHelpful(r: DowntimeRecord | undefined): boolean {
  return r?.kind === "signin-wait";
}

/**
 * The records of the last `days`, newest first, at most `max`, for the morning data ("what did not run last night").
 *
 * @param list - The records kept.
 * @param now - Now (ms).
 * @param days - How far back (default 2).
 * @param max - The most to return.
 */
export function recentDowntime(list: readonly DowntimeRecord[], now: number, days = 2, max = 5): DowntimeRecord[] {
  const since = now - days * 86_400_000;
  return list
    .filter((r) => Date.parse(r.to) >= since)
    .sort((a, b) => Date.parse(b.to) - Date.parse(a.to))
    .slice(0, max);
}

// ---- the hub's "PC offline for N hours" note ----

/** The quiet hours a PC tells the hub, so the hub never sends a note inside them (it knows nothing else about them). */
export interface QuietHint {
  /** The quiet-hours schedule (weekly rows; only an enabled one is kept). */
  schedule: WeeklySchedule;
  /** The PC's `Date.getTimezoneOffset()` (minutes, west positive), to read the hub's clock as the PC's wall clock. */
  tz: number;
}

/**
 * Reads a quiet-hours hint from untrusted input.
 *
 * @param x - The input (`{schedule, tz}`).
 * @returns A clean hint, or undefined when quiet hours are off or the input is not one.
 */
export function cleanQuietHint(x: unknown): QuietHint | undefined {
  if (!x || typeof x !== "object") return undefined;
  const o = x as Record<string, unknown>;
  const schedule = normalizeSchedule(o.schedule);
  const tz = typeof o.tz === "number" && Number.isFinite(o.tz) && Math.abs(o.tz) <= 14 * 60 ? Math.round(o.tz) : undefined;
  return schedule?.enabled && tz !== undefined ? { schedule, tz } : undefined;
}

/**
 * Whether it is quiet hours on the PC's wall clock now (works whatever time zone this code runs in).
 *
 * @param q - The hint (none: never quiet).
 * @param now - Now (ms).
 */
export function quietAtPc(q: QuietHint | undefined, now: number): boolean {
  if (!q) return false;
  const w = new Date(now - q.tz * 60_000); // its UTC fields are the PC's wall clock
  const local = new Date(w.getUTCFullYear(), w.getUTCMonth(), w.getUTCDate(), w.getUTCHours(), w.getUTCMinutes());
  return isInSchedule(q.schedule, local);
}

/** Longest the hub waits before it says the PC is offline (hours), and the default. */
export const OFFLINE_NOTICE_HOURS = 3;

/** What the hub knows about a PC when it decides. */
export interface OfflineNoticeInput {
  now: number;
  /** Whether the PC's link is on now. */
  online: boolean;
  /** When the hub last heard from it (ms). */
  lastSeen?: number;
  /** Task messages waiting for it in the hub's queue. */
  queuedTasks: number;
  /** Its quiet-hours hint. */
  quiet?: QuietHint;
  /** The `lastSeen` of the outage already told (one note per outage). */
  toldFor?: number;
  /** The hours after which to say it (default {@link OFFLINE_NOTICE_HOURS}). */
  afterHours?: number;
}

/** What to tell the phone. */
export interface OfflineNotice {
  hours: number;
  queued: number;
}

/**
 * Whether the hub should tell the owner's phone "the PC has been offline for N hours, M tasks wait": the PC is off,
 * it has been for a few hours, work waits for it, this outage has not been told, and it is not quiet hours (inside
 * them the note waits for the next hourly look after they end, and is then still true or dropped because the PC is
 * back). Never sent for a PC that never connected or has nothing queued.
 *
 * @param i - What the hub knows.
 * @returns The note's numbers, or undefined for "say nothing now".
 */
export function offlineNoticeDue(i: OfflineNoticeInput): OfflineNotice | undefined {
  if (i.online || i.lastSeen === undefined || i.queuedTasks < 1 || i.toldFor === i.lastSeen) return undefined;
  const hours = Math.floor((i.now - i.lastSeen) / 3_600_000);
  if (hours < (i.afterHours ?? OFFLINE_NOTICE_HOURS)) return undefined;
  if (quietAtPc(i.quiet, i.now)) return undefined;
  return { hours, queued: Math.min(i.queuedTasks, 999) };
}

/**
 * The note's words (content-free: counts only; the push service sees them in the clear only inside the encrypted
 * push).
 *
 * @param n - The numbers.
 * @param pcName - The PC's name as the owner gave it (cut to 40 characters).
 * @param he - Hebrew (true) or English.
 * @returns The title and body.
 */
export function offlineNoticeText(n: OfflineNotice, pcName: string, he: boolean): { title: string; body: string } {
  const name = pcName.slice(0, 40);
  const h = he ? `${n.hours} ${n.hours === 1 ? "שעה" : "שעות"}` : `${n.hours} hour${n.hours === 1 ? "" : "s"}`;
  const t = he ? `${n.queued} ${n.queued === 1 ? "משימה ממתינה" : "משימות ממתינות"}` : `${n.queued} task${n.queued === 1 ? "" : "s"} waiting`;
  return he ? { title: "KesherAI", body: `${name} לא מחובר כבר ${h} · ${t}` } : { title: "KesherAI", body: `${name} has been offline for ${h} · ${t}` };
}

/** The "ago" of a record's end, for a status line ("2 h ago"). */
export function downtimeAgo(r: DowntimeRecord, now: number, he: boolean): string {
  return agoText(r.to, now, he);
}
