/**
 * What a computer says about itself when it is about to sleep or shut down, and how every screen turns that and
 * "is it answering" into one status (online, asleep, offline) and one short line. Pure functions, shared by the
 * server, the computers menu and the hub page, so they never disagree.
 */

/** What is running on a computer that goes away (counts only, never names). */
export interface AwayNote {
  /** Downloads running, queued or paused. */
  downloads?: number;
  /** Task-inbox tasks running. */
  tasks?: number;
  /** Self-work was running. */
  selfWork?: boolean;
  /** It is restarting to install this version (e.g. "0.6.498"), not going to sleep: back in a minute or two. */
  update?: string;
  /** It shut down, restarted, signed out or KesherAI was closed (not sleep): "Off since 21:10". */
  off?: boolean;
}

/** One computer's status in a list. */
export type ComputerState = "online" | "asleep" | "offline";

const MAX_COUNT = 9999;

/**
 * Reads an away note from untrusted input (a request body or a hub frame): known fields only, counts clamped.
 *
 * @param x - The input.
 * @returns A clean note (empty when nothing valid).
 */
export function cleanAwayNote(x: unknown): AwayNote {
  const n = (x && typeof x === "object" ? x : {}) as Record<string, unknown>;
  const count = (v: unknown) => (typeof v === "number" && Number.isFinite(v) && v >= 1 ? Math.min(MAX_COUNT, Math.floor(v)) : undefined);
  const downloads = count(n.downloads);
  const tasks = count(n.tasks);
  const update = typeof n.update === "string" && /^\d{1,4}\.\d{1,4}\.\d{1,6}$/.test(n.update) ? n.update : undefined;
  return { ...(downloads ? { downloads } : {}), ...(tasks ? { tasks } : {}), ...(n.selfWork === true ? { selfWork: true } : {}), ...(update ? { update } : {}), ...(n.off === true && !update ? { off: true } : {}) };
}

/**
 * The status of a computer: answering is online; not answering but it said it was going to sleep is asleep; the
 * rest is offline. An older computer never says it sleeps, so it simply shows as offline.
 *
 * @param c - Whether it answers now, and when it said it went to sleep (if it did).
 */
export function computerState(c: { online: boolean; asleepSince?: string }): ComputerState {
  return c.online ? "online" : c.asleepSince ? "asleep" : "offline";
}

/**
 * "2 min ago": how long ago, in Hebrew or English.
 *
 * @param iso - The time.
 * @param now - Now (ms).
 * @param he - Hebrew (true) or English.
 * @returns The phrase, or "" when the time is unknown.
 */
export function agoText(iso: string | undefined, now: number, he: boolean): string {
  const at = iso ? Date.parse(iso) : NaN;
  if (Number.isNaN(at)) return "";
  const min = Math.max(0, Math.floor((now - at) / 60_000));
  if (min < 1) return he ? "הרגע" : "just now";
  if (min < 60) return he ? `לפני ${min} דק'` : `${min} min ago`;
  const h = Math.floor(min / 60);
  if (h < 48) return he ? `לפני ${h} שע'` : `${h} h ago`;
  const d = Math.floor(h / 24);
  return he ? `לפני ${d} ימים` : `${d} days ago`;
}

/**
 * "21:10" for a time today, "29.11 21:10" for an earlier day (local time of the screen that shows it).
 *
 * @param iso - The time.
 * @param now - Now (ms).
 * @returns The clock text, or "" when the time is unknown.
 */
export function sinceClock(iso: string | undefined, now: number): string {
  const at = iso ? new Date(iso) : undefined;
  if (!at || Number.isNaN(at.getTime())) return "";
  const pad = (v: number) => String(v).padStart(2, "0");
  const time = `${pad(at.getHours())}:${pad(at.getMinutes())}`;
  return at.toDateString() === new Date(now).toDateString() ? time : `${at.getDate()}.${at.getMonth() + 1} ${time}`;
}

/**
 * The line for a computer that said it went away: "Sleeping since 21:10 (said so) · 3 downloads paused", "Off since
 * 21:10 (said so)" when it shut down, restarted or closed KesherAI, or "PC restarting for update 0.6.N · 2 min ago"
 * when it went away to install an update. "(said so)" tells it apart from a computer that only stopped answering.
 *
 * @param away - When it said so, and what was running.
 * @param now - Now (ms).
 * @param he - Hebrew (true) or English.
 */
export function awayText(away: { at?: string; note?: AwayNote }, now: number, he: boolean): string {
  const n = away.note ?? {};
  const clock = sinceClock(away.at, now);
  const said = (heWord: string, enWord: string) => (clock ? (he ? `${heWord} מאז ${clock} (הודיע)` : `${enWord} since ${clock} (said so)`) : he ? heWord : enWord);
  // Restarting for an update is not sleep: say so, with the version, so nobody waits for a wake-up.
  const first = n.update ? (he ? `המחשב מופעל מחדש לעדכון ${n.update}` : `PC restarting for update ${n.update}`) : n.off ? said("כבוי", "Off") : said("בשינה", "Sleeping");
  const parts = [first, n.update ? agoText(away.at, now, he) : ""];
  if (n.downloads) parts.push(he ? `${n.downloads} ${n.downloads === 1 ? "הורדה מושהית" : "הורדות מושהות"}` : `${n.downloads} download${n.downloads === 1 ? "" : "s"} paused`);
  if (n.tasks) parts.push(he ? `${n.tasks} ${n.tasks === 1 ? "משימה נעצרה" : "משימות נעצרו"}` : `${n.tasks} task${n.tasks === 1 ? "" : "s"} stopped`);
  if (n.selfWork) parts.push(he ? "עבודה עצמית נעצרה" : "self-work stopped");
  return parts.filter(Boolean).join(" · ");
}
