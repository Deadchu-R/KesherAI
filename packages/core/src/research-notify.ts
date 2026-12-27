/**
 * Notifications of the Gemini research loop (Roee, 30.11), on the computer and the phone through the usual notifier:
 * - "N research prompts are waiting to be sent to Gemini": when new waiting prompts appear, at most once a day unless
 *   the count grows;
 * - "Gemini finished: <title> — N tasks added": when a report is read;
 * - "Scheduled research hasn't answered": a scheduled prompt more than {@link OVERDUE_MS} past its time.
 * Every one has the "🔬 מחקר:" title prefix, the research kind (its own Android channel "מחקרים", icon, colour and group)
 * and opens the task inbox's Research view ({@link RESEARCH_PATH}). Off with the research tab's toggle.
 *
 * Everything here is pure; gemini-reader.ts keeps the state ({@link NoteState}) in its file and sends the notes.
 */
import { bi, fromEn, fromHe } from "./ui-lang.js";

/** The title prefix that makes research notifications recognisable among KesherAI's other ones. */
export const RESEARCH_PREFIX = "🔬 מחקר:";

/** The task inbox's Research view (App.tsx routes `#/task-inbox?research` to it). */
export const RESEARCH_PATH = "#/task-inbox?research";

/** How long past its time a scheduled research may stay silent before the owner hears about it. */
export const OVERDUE_MS = 2 * 3_600_000;

/** Without a time in its schedule line, a scheduled research is expected within a day of being seen. */
const DEFAULT_DUE_MS = 24 * 3_600_000;

/** One research notification for the notifier. */
export interface ResearchNote {
  title: string;
  body: string;
  path: string;
}

/** What is remembered between checks, so nothing is said twice. */
export interface NoteState {
  /** The day ("YYYY-MM-DD") the waiting count was last told. */
  waitingDay?: string;
  /** The count told then. */
  waitingCount?: number;
  /** Keys of the overdue scheduled researches already told (newest last). */
  overdueTold?: string[];
}

const note = (title: string, body: string): ResearchNote => ({ title: `${fromHe(RESEARCH_PREFIX, "🔬 Research:")} ${title}`.slice(0, 120), body: body.slice(0, 400), path: RESEARCH_PATH });

/**
 * The "prompts waiting to be sent" note: only when the count is above zero and either not told today or grown since.
 *
 * @param count - Prompts not sent to Gemini yet.
 * @param state - What was told before.
 * @param today - Today's date ("YYYY-MM-DD", the computer's day).
 * @returns The note (or undefined) and the state to keep.
 */
export function waitingNote(count: number, state: NoteState, today: string): { note?: ResearchNote; state: NoteState } {
  if (count <= 0) return { state: { ...state, waitingCount: 0 } };
  const grew = state.waitingCount !== undefined && count > state.waitingCount;
  if (state.waitingDay === today && !grew) return { state: count < (state.waitingCount ?? 0) ? { ...state, waitingCount: count } : state };
  const n = note(
    count === 1 ? bi("מחקר אחד מחכה ל-Gemini", "1 research prompt waiting") : bi(`${count} מחקרים מחכים ל-Gemini`, `${count} prompts waiting`),
    count === 1 ? fromEn("מחקר אחד מחכה להישלח ל-Gemini. הקישו כדי להעתיק.", "1 research prompt is waiting to be sent to Gemini. Tap to copy it.") : fromEn(`${count} מחקרים מחכים להישלח ל-Gemini. הקישו כדי להעתיק.`, `${count} research prompts are waiting to be sent to Gemini. Tap to copy them.`),
  );
  return { note: n, state: { ...state, waitingDay: today, waitingCount: count } };
}

/**
 * The "Gemini finished" note for one saved report.
 *
 * @param title - The research's title.
 * @param tasks - How many tasks it added.
 */
export function finishedNote(title: string, tasks: number): ResearchNote {
  return note(`${bi("Gemini סיים", "Gemini finished")}: ${title}`, fromEn(`Gemini סיים: ${title} — נוספו ${tasks} משימות.`, `Gemini finished: ${title} — ${tasks} task${tasks === 1 ? "" : "s"} added.`));
}

/**
 * The "Gemini finished design" note: how many boards were saved and how many of them are cut off.
 *
 * @param title - The design hand-over's title.
 * @param saved - Boards saved (partial ones included).
 * @param partial - How many of those are partial.
 * @param skipped - Boards skipped as too big (told only when there are some).
 */
export function designNote(title: string, saved: number, partial: number, skipped = 0): ResearchNote {
  return note(`${bi("Gemini סיים עיצוב", "Gemini finished design")}: ${title}`, fromEn(`Gemini סיים עיצוב: ${title} - נשמרו ${saved} לוחות (${partial} חלקיים)${skipped ? `, ${skipped} גדולים מדי ודולגו` : ""}`, `Gemini finished design: ${title} - ${saved} boards saved (${partial} partial)${skipped ? `, ${skipped} too big, skipped` : ""}`));
}

/**
 * The scheduled researches overdue by more than {@link OVERDUE_MS} and not told yet, and the note for them.
 *
 * @param scheduled - The scheduled prompts still without a report: a key, a title and when each is due.
 * @param state - What was told before.
 * @param now - The time (ms).
 * @returns The note (or undefined) and the state to keep.
 */
export function overdueNote(scheduled: ReadonlyArray<{ key: string; title: string; dueAt: number }>, state: NoteState, now: number): { note?: ResearchNote; state: NoteState } {
  const told = new Set(state.overdueTold ?? []);
  const late = scheduled.filter((s) => now - s.dueAt > OVERDUE_MS && !told.has(s.key));
  if (!late.length) return { state };
  const names = late.map((s) => s.title).join("; ");
  const n = note(bi("מחקר מתוזמן לא ענה", "Scheduled research hasn't answered"), fromEn(`${late.length === 1 ? "מחקר מתוזמן" : `${late.length} מחקרים מתוזמנים`} עדיין בלי תשובה: ${names}`, `${late.length === 1 ? "A scheduled research" : `${late.length} scheduled researches`} hasn't answered yet: ${names}`));
  return { note: n, state: { ...state, overdueTold: [...(state.overdueTold ?? []), ...late.map((s) => s.key)].slice(-100) } };
}

/** The offset of Israel time from UTC at a moment (ms), from the platform's time-zone data. */
function israelOffset(at: number): number {
  const parts = new Intl.DateTimeFormat("en-US", { timeZone: "Asia/Jerusalem", hourCycle: "h23", year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", second: "2-digit" }).formatToParts(new Date(at));
  const v = (t: string) => Number(parts.find((p) => p.type === t)?.value);
  return Date.UTC(v("year"), v("month") - 1, v("day"), v("hour"), v("minute"), v("second")) - Math.floor(at / 1000) * 1000;
}

/**
 * When a scheduled research is due: the "run it once at HH:MM (Israel time)" line KesherAI's "Copy with schedule" puts
 * before a prompt (research-status.ts `withSchedule`), at its first occurrence after six hours before the chat was seen
 * (the reader sees a chat up to a few hours after it was pasted); without such a line, a day after it was seen.
 *
 * @param prompt - The user message (with its schedule line, when it has one).
 * @param seenAt - When the reader first saw the scheduling confirmation (ms).
 */
export function scheduledDue(prompt: string, seenAt: number): number {
  const m = /run it once at ([01]\d|2[0-3]):([0-5]\d)/i.exec(prompt);
  if (!m) return seenAt + DEFAULT_DUE_MS;
  const from = seenAt - 6 * 3_600_000;
  const day = new Date(from + israelOffset(from));
  for (let d = 0; d < 3; d++) {
    const local = Date.UTC(day.getUTCFullYear(), day.getUTCMonth(), day.getUTCDate() + d, Number(m[1]), Number(m[2]));
    const at = local - israelOffset(local);
    if (at >= from) return at;
  }
  return seenAt + DEFAULT_DUE_MS;
}
