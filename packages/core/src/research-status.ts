/**
 * The research tab's logic (Tasks › Research) and the research library (#/research): which Gemini prompt stands where,
 * which recognised Gemini chats may be deleted by hand, and the saved reports as a list. Pure functions only; the reader
 * (gemini-reader.ts) feeds them its per-chat memory (ids and effective titles only, never a personal chat's text).
 */

import { sameTask } from "./research-tasks.js";

/** Where one generated prompt stands. */
export type PromptStatus = "not-sent" | "sent" | "scheduled" | "done";

/** One Gemini chat the reader recognised as KesherAI's (its id and effective title only). */
export interface ChatRecord {
  id: string;
  /** The effective title: the matching first-message line, else the sidebar title the reader matched. */
  title: string;
  /** The prompt id ("KesherAI#<n>") the title names, when it names one. */
  reqId?: number;
  /** When the reader last looked at it (ms). */
  at: number;
  /** Only Gemini's scheduling confirmation so far. */
  scheduled?: boolean;
  /** The saved report's file, once its report was saved. */
  file?: string;
  /** The owner's own mark: deleted in Gemini, or keep (no delete suggestion). */
  mark?: "deleted" | "keep";
}

/** A chat suggested for deleting by hand in Gemini, with why. */
export interface DeleteHint {
  id: string;
  reason: "saved-old" | "duplicate" | "schedule-done-elsewhere";
}

const ID_IN_TITLE = /^\s*kesherai#(\d{1,6})\b/i;

/**
 * The prompt id a chat's effective title names ("KesherAI#12 …" → 12).
 *
 * @param title - The effective title.
 * @returns The id, or undefined.
 */
export function promptIdOf(title: string): number | undefined {
  const m = ID_IN_TITLE.exec(title.replace(/[\u200b-\u200f\u202a-\u202e\u2066-\u2069\ufeff]/g, ""));
  return m ? Number(m[1]) : undefined;
}

/**
 * Where one prompt stands, from the request's own state and the chats that answer it.
 *
 * @param req - The request: `done` once its report was saved (read from a chat or sent through kesher_submit_research).
 * @param chats - The recognised chats (only those with the same `reqId` count).
 * @returns not-sent (no chat yet), sent (a chat with its line), scheduled (only a scheduling confirmation), done.
 */
export function promptStatus(req: { id: number; status: "asked" | "done" }, chats: readonly ChatRecord[]): PromptStatus {
  if (req.status === "done") return "done";
  const mine = chats.filter((c) => c.reqId === req.id);
  if (mine.some((c) => c.file)) return "done";
  if (!mine.length) return "not-sent";
  return mine.every((c) => c.scheduled) ? "scheduled" : "sent";
}

/**
 * The next prompt to send after one is done ("continue"): the oldest that is not sent yet.
 *
 * @param list - The prompts with their status, in any order.
 * @returns Its id, or undefined when none waits.
 */
export function nextPrompt(list: ReadonlyArray<{ id: number; status: PromptStatus }>): number | undefined {
  return [...list].filter((p) => p.status === "not-sent").sort((a, b) => a.id - b.id)[0]?.id;
}

/**
 * The recognised chats to suggest for deleting by hand (KesherAI never deletes in Gemini): a chat whose report is saved
 * and older than `days`; a second chat of the same prompt (the newest one is kept); a scheduling-only chat whose prompt's
 * report arrived in another chat or through the connector. A chat marked "keep" or "deleted" gets no suggestion.
 *
 * @param chats - The recognised chats.
 * @param doneIds - Prompt ids whose report is saved (by any route).
 * @param now - Now (ms).
 * @param days - How old a saved chat must be (default 7).
 * @returns One hint per chat at most.
 */
export function deleteHints(chats: readonly ChatRecord[], doneIds: ReadonlySet<number>, now: number, days = 7): DeleteHint[] {
  const out: DeleteHint[] = [];
  const open = chats.filter((c) => !c.mark);
  const newest = new Map<number, ChatRecord>();
  for (const c of chats) if (c.reqId !== undefined && c.mark !== "deleted" && (!newest.has(c.reqId) || newest.get(c.reqId)!.at < c.at || (newest.get(c.reqId)!.at === c.at && !!c.file && !newest.get(c.reqId)!.file))) newest.set(c.reqId, c);
  for (const c of open) {
    if (c.file && now - c.at > days * 86_400_000) out.push({ id: c.id, reason: "saved-old" });
    else if (c.scheduled && !c.file && c.reqId !== undefined && doneIds.has(c.reqId)) out.push({ id: c.id, reason: "schedule-done-elsewhere" });
    else if (c.reqId !== undefined && newest.get(c.reqId) !== c) out.push({ id: c.id, reason: "duplicate" });
  }
  return out;
}

/**
 * Puts the scheduling line before a prompt ("Copy with schedule…").
 *
 * @param prompt - The prompt (its first line is the chat's title).
 * @param time - "HH:MM" (24 h, Israel time).
 * @returns The prompt with the line, or the prompt as it is for a time that is not HH:MM.
 */
export function withSchedule(prompt: string, time: string): string {
  if (!/^([01]\d|2[0-3]):[0-5]\d$/.test(time)) return prompt;
  return `Schedule this task: run it once at ${time} (Israel time). Title the chat exactly as the next line.\n${prompt}`;
}
  
/**
 * The Gemini app's cap on active scheduled actions (Gemini app / Antigravity, docs/research/gemini/
 * gemini-2026-12-01-google-gemini-app-and-antigrav.md): KesherAI counts a schedule as active when a chat only has its
 * scheduling confirmation (no report yet) and stops at this many.
 */
export const GEMINI_SCHEDULE_CAP = 10;
  
/**
 * Counts the active Gemini schedules: every chat the reader found with only its scheduling confirmation (no report yet)
 * is one active scheduled action in the Gemini app, capped by {@link GEMINI_SCHEDULE_CAP}.
 *
 * @param chats - The recognised chats.
 * @returns How many schedules are active, at most {@link GEMINI_SCHEDULE_CAP}.
 */
 export function activeScheduleCount(chats: readonly Pick<ChatRecord, "scheduled" | "file">[]): number {
  return Math.min(GEMINI_SCHEDULE_CAP, chats.filter((c) => c.scheduled && !c.file).length);
 }
  
/**
 * Checks a time before a schedule is copied: with `used` schedules already active the next one must be under the
 * {@link GEMINI_SCHEDULE_CAP} and must not sit in a window another active schedule already uses.
 *
 * @param time - The "HH:MM" picked for the schedule.
 * @param used - The times ("HH:MM") of the schedules already active.
 * @returns `null` when the schedule may be created, else the sentence to show the user (blocked at the cap, a warning
 * when the window is already taken but a free one is left).
 */
export function scheduleSlotConflict(time: string, used: readonly string[]): string | null {
  if (used.length >= GEMINI_SCHEDULE_CAP) return `Gemini allows ${GEMINI_SCHEDULE_CAP} active scheduled actions. Delete or finish a schedule in the Gemini app first, then copy this one.`;
  if (!/^([01]\d|2[0-3]):[0-5]\d$/.test(time)) return null;
  const taken = new Set(used.filter((t) => /^([01]\d|2[0-3]):[0-5]\d$/.test(t)).map((t) => slotOf(t)));
  if (!taken.has(slotOf(time))) return null;
  const free = staggeredSlot(used);
  return free ? `That window already has a schedule. Pick ${free} so the runs stay apart (Gemini allows ${GEMINI_SCHEDULE_CAP} schedules).` : `That window already has a schedule. Gemini allows ${GEMINI_SCHEDULE_CAP} active scheduled actions, and every one of their windows is taken.`;
}
  
/**
 * The staggered slot planner's grid: the {@link GEMINI_SCHEDULE_CAP} windows the day is split into for recurring runs,
 * each one 144 minutes long, so two schedules never run in the same window.
 *
 * @param slot - The window's index (0…`GEMINI_SCHEDULE_CAP - 1`), any number (wrapped).
 * @returns The window's own time, "HH:MM".
 */
export function staggeredSlotTime(slot: number): string {
  const n = GEMINI_SCHEDULE_CAP;
  const step = (24 * 60) / n;
  const i = ((Math.round(slot) % n) + n) % n;
  const m = Math.round(i * step + step / 2) % (24 * 60);
  return `${String(Math.floor(m / 60)).padStart(2, "0")}:${String(m % 60).padStart(2, "0")}`;
}
  
/** The window (0…`GEMINI_SCHEDULE_CAP - 1`) a "HH:MM" time falls in. */
function slotOf(time: string): number {
  const [h, m] = time.split(":").map(Number) as [number, number];
  return Math.floor(((h * 60 + m) % (24 * 60)) / ((24 * 60) / GEMINI_SCHEDULE_CAP));
}
  
/**
 * The planner's pick for the next schedule: the first window no active schedule is in, at that window's own time, so
 * every recurring run lands in a window of its own.
 *
 * @param used - The times ("HH:MM") of the schedules already active.
 * @returns The next "HH:MM", or undefined when every window is taken.
 */
export function staggeredSlot(used: readonly string[]): string | undefined {
  const taken = new Set(used.filter((t) => /^([01]\d|2[0-3]):[0-5]\d$/.test(t)).map((t) => slotOf(t)));
  for (let i = 0; i < GEMINI_SCHEDULE_CAP; i++) if (!taken.has(i)) return staggeredSlotTime(i);
  return undefined;
}
  
/** One saved report in the library. */
export interface LibraryEntry {
  /** The file's name without `.md` (the id in `/api/research/:id`). */
  id: string;
  title: string;
  /** The day it was saved (YYYY-MM-DD). */
  date: string;
  source: "reader" | "connector" | "reader-agent";
  tasks: number;
  summary: string;
}

/** Gemini's label before its answer on a saved chat page (English or Hebrew interface; "Show thinking" follows it). */
const ANSWER_LABEL = /^(?:gemini said|gemini אמר|show thinking|הצגת תהליך החשיבה|הצג את תהליך החשיבה)$/i;
/** Gemini's label before the user's message. */
const PROMPT_LABEL = /^(?:you said|אמרת)$/i;

/** A saved report split into its parts. */
export interface ReportParts {
  /** The file's own header (the `# ` title and the "Source:" line). */
  header: string;
  /** The message KesherAI sent (the text under "You said"); "" when the file has none (a connector report). */
  prompt: string;
  /** Gemini's report: the text after the last "Gemini said" label, or everything after the header without labels. */
  report: string;
}

/**
 * Splits a saved research file (researchFileText in gemini-reader.ts: a header, then the chat page's text with Gemini's
 * "You said" / "Gemini said" labels, or a connector's report) into header, prompt and report.
 *
 * @param text - The file's text.
 */
export function reportParts(text: string): ReportParts {
  const lines = text.replace(/\r\n/g, "\n").split("\n");
  const label = (re: RegExp) => (l: string) => re.test(l.trim());
  const firstPrompt = lines.findIndex(label(PROMPT_LABEL));
  let answer = -1;
  lines.forEach((l, i) => void (ANSWER_LABEL.test(l.trim()) && (answer = i)));
  let headEnd = 0;
  while (headEnd < lines.length && (!lines[headEnd]!.trim() || lines[headEnd]!.startsWith("# ") || /^Source:/i.test(lines[headEnd]!))) headEnd++;
  if (answer < 0) {
    return { header: lines.slice(0, headEnd).join("\n").trim(), prompt: "", report: lines.slice(headEnd).join("\n").trim() };
  }
  // The prompt is the message right before the answer (a page can hold earlier turns too).
  let promptAt = -1;
  for (let i = answer - 1; i >= 0; i--) if (PROMPT_LABEL.test(lines[i]!.trim())) { promptAt = i; break; }
  const firstAnswerLabel = (() => { let i = answer; while (i > 0 && ANSWER_LABEL.test(lines[i - 1]!.trim())) i--; return i; })();
  const header = lines.slice(0, firstPrompt >= 0 ? Math.min(firstPrompt, headEnd) : headEnd).join("\n").trim();
  const prompt = promptAt >= 0 ? lines.slice(promptAt + 1, firstAnswerLabel).join("\n").trim() : "";
  return { header, prompt, report: lines.slice(answer + 1).join("\n").trim() };
}

/** A line that is a heading, not prose: Markdown `#`, a bold-only line, or a short line without a sentence's end. */
function isHeadingLine(l: string): boolean {
  const t = l.trim();
  if (/^#{1,6}\s/.test(t) || /^\*\*[^*]+\*\*:?$/.test(t) || /^[|>]/.test(t) || /^[-=_*]{3,}$/.test(t)) return true;
  const bare = t.replace(/[*_`]/g, "");
  if (/^\d+(?:\.\d+)*[.)]?\s+\S/.test(bare) && bare.length <= 90 && !/[.!?]$/.test(bare)) return true;
  return bare.length <= 60 && !/[.!?:;]$/.test(bare);
}

/**
 * The first real paragraph of a report (headings, tables and task lines skipped), on one line, at most `max` characters.
 *
 * @param report - The report part ({@link reportParts}).
 * @param max - The longest summary (280 by default).
 */
export function reportSummary(report: string, max = 280): string {
  const paras: string[] = [];
  let cur: string[] = [];
  const end = () => { if (cur.length) paras.push(cur.join(" ")); cur = []; };
  for (const l of report.split("\n")) {
    if (!l.trim() || isHeadingLine(l) || parseTaskLine(l)) end();
    else cur.push(l.trim().replace(/^[-*•]\s+/, ""));
  }
  end();
  const p = (paras.find((x) => x.length > 40) ?? "").replace(/[*_`]+/g, "").replace(/\s+/g, " ").trim();
  return p.length > max ? `${p.slice(0, max - 1).replace(/\s+\S*$/, "")}…` : p;
}

/** One task line of a report: its size, the task, and how to check it is done. */
export interface ReportTask {
  size: "S" | "M" | "L";
  title: string;
  /** How to check it is done ("" when the line does not say). */
  check: string;
}

/**
 * Reads one task line: `S — task — How to check it is done: …`, `**M** — …`, `- L: task (done when: …)`, numbered or
 * bulleted, with an em/en dash, a hyphen or a colon after the size.
 *
 * @param line - One line of a report.
 * @returns The task, or undefined when the line is not one.
 */
export function parseTaskLine(line: string): ReportTask | undefined {
  // The size first (`S — task`, `**M** — …`, `- L: task`), or marked in brackets after an optional id
  // (`**T1 (S):** task`, `- T2 (M): task`, `1. (L) task`, `**(S)** task`): the marker is never part of the title.
  const m = /^\s*(?:[-*•]\s+|\d+[.)]\s+)?(?:\*\*|__)?\[?([SML])\]?(?:\*\*|__)?\s*(?:[—–:]|-(?=\s)|\))\s*(.+)$/.exec(line)
    ?? /^\s*(?:[-*•]\s+|\d+[.)]\s+)?(?:\*\*|__)?(?:[A-Z]{1,4}-?\d{1,3}[a-z]?\s*)?[([]([SML])[)\]]\s*[:.—–-]?\s*(?:\*\*|__)?\s*[:.—–-]?\s*(.+)$/.exec(line);
  if (!m) return undefined;
  let rest = m[2]!.replace(/\*\*/g, "").trim();
  let check = "";
  const when = /\s*\((?:done when|how to check(?: it is done)?):\s*(.+)\)[.\s]*$/i.exec(rest);
  if (when) { check = when[1]!; rest = rest.slice(0, when.index); }
  else {
    const how = /\s+[—–-]\s+(?:how to check(?: it is done)?|done when|check|איך לבדוק(?: שזה נעשה)?|בדיקה)\s*:\s*(.+)$/i.exec(rest)
      ?? /\s+[—–]\s+(.+)$/.exec(rest);
    if (how) { check = how[1]!.replace(/^(?:how to check(?: it is done)?|done when)\s*:\s*/i, ""); rest = rest.slice(0, how.index); }
  }
  const title = rest.replace(/\s+/g, " ").replace(/[\s.;]+$/, "").trim();
  if (title.length < 4 || isJunkTitle(title)) return undefined;
  return { size: m[1] as ReportTask["size"], title: title.slice(0, 300), check: check.trim().slice(0, 300) };
}

/**
 * Whether a title says nothing: only a size marker, an id or punctuation (`(S):`, `T1`, `**`), no real word.
 *
 * @param title - A task title.
 */
export function isJunkTitle(title: string): boolean {
  const words = title.replace(/\b[A-Z]{1,4}-?\d{1,3}[a-z]?\b/g, " ").replace(/[()[\]]\s*[SML]\s*[()[\]]/g, " ").match(/\p{L}{2,}/gu);
  return !words || words.length === 0;
}

/**
 * A task's title from its text: the first sentence, cut at `max` characters on a word edge, no trailing dot. When the
 * text starts with a size marker or id only, those are skipped.
 *
 * @param text - The task's text.
 * @param max - The longest title (110).
 * @returns The title, or "" when the text has no real words.
 */
export function taskTitle(text: string, max = 110): string {
  const flat = text.replace(/\*\*|__|`/g, "").replace(/\s+/g, " ").replace(/^\s*(?:[A-Z]{1,4}-?\d{1,3}[a-z]?\s*)?[([][SML][)\]]\s*/, "").replace(/^[\s:.—–-]+/, "").trim();
  if (isJunkTitle(flat)) return "";
  const first = /^(.+?[.!?])(?:\s|$)/.exec(flat)?.[1] ?? flat;
  const cut = first.length > max ? `${first.slice(0, max - 1).replace(/\s+\S*$/, "")}…` : first;
  return cut.replace(/[\s.;:]+$/, "");
}

/**
 * Every task line of a report ({@link parseTaskLine}), once each. The Gemini reader makes its work-list and inbox tasks
 * from these when the report has them (no model needed), and the library counts and lists the same ones.
 *
 * @param report - The report part only ({@link reportParts}): the prompt asks for this format, so it must not be read.
 */
export function reportTasks(report: string): ReportTask[] {
  const out: ReportTask[] = [];
  for (const l of report.split("\n")) {
    const t = parseTaskLine(l);
    if (t && !out.some((o) => o.title.toLowerCase() === t.title.toLowerCase())) out.push(t);
  }
  return out;
}

/**
 * The library's line for one saved report file (researchFileText in gemini-reader.ts wrote it).
 *
 * @param id - The file's name without `.md`.
 * @param text - Its text.
 * @returns The entry: title from the `# ` line, date from the name, source from its "Source:" line, the task count from
 *   the report's task lines (or its "Tasks:" list), and the report's first real paragraph (≤ 280 characters) as the
 *   summary; the prompt KesherAI sent is never read for either.
 */
export function libraryEntry(id: string, text: string): LibraryEntry {
  const lines = text.split("\n");
  const title = (lines.find((l) => l.startsWith("# ")) ?? `# ${id}`).slice(2).trim().slice(0, 200);
  const date = /(\d{4}-\d{2}-\d{2})/.exec(id)?.[1] ?? "";
  const source = /^Source:.*(?:connector|kesher_submit_research)/im.test(text) ? "connector" : /^Source:.*research agent/im.test(text) ? "reader-agent" : "reader";
  const { report } = reportParts(text);
  const rl = report.split("\n");
  const tasksAt = rl.findIndex((l) => /^\s*(?:#+\s*)?(?:\*\*)?tasks:?(?:\*\*)?\s*:?\s*$/i.test(l));
  const listed = tasksAt >= 0 ? rl.slice(tasksAt + 1).filter((l) => /^\s*(?:[-*]|\d+[.)])\s+\S/.test(l)).length : 0;
  const tasks = reportTasks(report).length || listed;
  const summary = reportSummary(report.split("\n").filter((l) => !/^(?:kesherai#|kesherai research:)/i.test(l.trim())).join("\n"));
  return { id, title, date, source, tasks, summary };
}

/** A task-inbox item, as much as the library needs. */
export interface InboxLite {
  id: string;
  title: string;
  status: string;
  summary?: string;
  source?: string;
  kind?: string;
}

/** Where one report task stands in the task inbox. */
export interface TaskInboxState {
  /** "task": an inbox task of its own; "listed": named in the report's research item; "saved": the report has a research item that does not name it; "none": not in the inbox. */
  state: "task" | "listed" | "saved" | "none";
  /** The inbox item's status (for "task") and id. */
  status?: string;
  inboxId?: string;
}

/**
 * Where each report task stands in the task inbox: an inbox task with the same title ({@link sameTask}), the report's
 * research item naming it in its summary, or that research item only (matched by the saved file's name).
 *
 * @param tasks - The report's tasks ({@link reportTasks}).
 * @param items - The task inbox's items.
 * @param id - The report's id (its file name without `.md`).
 */
export function tasksInInbox(tasks: readonly ReportTask[], items: readonly InboxLite[], id: string): TaskInboxState[] {
  const own = items.filter((i) => i.source && i.source.replace(/^.*\//, "").replace(/\.md$/, "") === id);
  const norm = (s: string) => s.toLowerCase().replace(/\s+/g, " ");
  return tasks.map((t) => {
    const task = items.find((i) => i.kind !== "research" && sameTask(i.title, t.title));
    if (task) return { state: "task", status: task.status, inboxId: task.id };
    const head = norm(t.title).slice(0, 60);
    const listed = own.find((i) => i.summary && norm(i.summary).includes(head));
    if (listed) return { state: "listed", inboxId: listed.id };
    return own[0] ? { state: "saved", inboxId: own[0].id } : { state: "none" };
  });
}

/** A file name the library may open: a saved Gemini report (`gemini-…`) or a research id, no folders. */
export const LIBRARY_ID = /^[\w][\w.-]{0,120}$/;

/** A report task only the owner can do (an account, a purchase, a sign-up): it goes to "needs Roee", never the inbox. */
const FOR_OWNER = /\b(?:sign(?:ing)?[\s-]?up|register(?:ing)? (?:for|with|at|on)\b|register (?:an? |the )?(?:account|domain|developer)|creat(?:e|ing) (?:an? |your )?(?:\w+ )?account|open (?:an? )?(?:\w+ )?account|buy|purchas(?:e|ing)|subscrib(?:e|ing) to|pay (?:for|a)|apply for|request (?:api )?access|get (?:an? )?(?:paid )?api key)\b|הרשמ|להירשם|לקנות|רכיש|לרכוש|מנוי|פתיחת חשבון|ליצור חשבון|לפתוח חשבון/i;

/**
 * Whether a report task is for the owner himself (register an account, buy, sign up), not for an agent.
 *
 * @param title - The task's text.
 */
export function forOwner(title: string): boolean {
  return FOR_OWNER.test(title);
}

/** A task that is research or a comparison, not code (the inbox's `research` kind: free Gemini or GhostCLI writes it). */
const RESEARCH_TASK = /^(?:research|investigate|compare|survey|evaluate|benchmark|study|explore|look into|find out)\b|^(?:מחקר|לחקור|חקר|השוואה|להשוות|לבדוק אילו)/i;

/** One inbox task to make from a report task ({@link researchQueuePlan}). */
export interface QueuePlanItem {
  /** The task's first sentence, at most 110 characters. */
  title: string;
  /** The task, "How to check: …" and "From research: <title> (#/research/<id>)". */
  goal: string;
  /** How to check it is done ("" when the report does not say): the task's acceptance. */
  check: string;
  size: "S" | "M" | "L";
  kind: "code" | "research";
  /**
   * The inbox's routing defaults for research tasks (never Claude): S → the local model (self-work), M/L → Antigravity
   * (it starts only on the owner's Run tap); a research task → auto (free Gemini, else GhostCLI).
   */
  executor: "local" | "antigravity" | "auto";
}

/**
 * Which of a report's tasks become queued inbox work, and which only the owner can do. A task already in the inbox (the
 * same title, {@link sameTask}) or picked earlier in the same report is skipped; at most `max` are queued.
 *
 * @param tasks - The report's tasks ({@link reportTasks}, or the connector's own list).
 * @param existing - The titles already in the task inbox.
 * @param report - The report's title and its library id (the file's name without `.md`).
 * @param max - The most tasks queued from one report (8).
 * @returns The tasks to queue, and the ones for the owner ("needs Roee").
 */
export function researchQueuePlan(tasks: readonly ReportTask[], existing: readonly string[], report: { title: string; id: string }, max = 8): { queue: QueuePlanItem[]; needsRoee: ReportTask[] } {
  const queue: QueuePlanItem[] = [];
  const needsRoee: ReportTask[] = [];
  const known = [...existing];
  for (const t of tasks) {
    const text = t.title.replace(/\s+/g, " ").trim();
    if (text.length < 4) continue;
    if (forOwner(text)) { if (!needsRoee.some((n) => sameTask(n.title, text))) needsRoee.push(t); continue; }
    if (queue.length >= max || known.some((k) => k.toLowerCase() === text.toLowerCase() || sameTask(k, text))) continue;
    known.push(text);
    // The first sentence is the title; a marker-only title falls back to the goal's first sentence (the text).
    const title = taskTitle(t.title) || taskTitle(text);
    if (!title) continue;
    const kind = RESEARCH_TASK.test(text) ? "research" : "code";
    const check = t.check.trim();
    const goal = `${text}\n\nHow to check: ${check || "the change works as the task says, and typecheck, lint and its tests pass."}\n\nFrom research: ${report.title} (#/research/${report.id})`;
    queue.push({ title, goal, check, size: t.size, kind, executor: kind === "research" ? "auto" : t.size === "S" ? "local" : "antigravity" });
  }
  return { queue, needsRoee };
}

/** The inbox tasks a saved report made, and its tasks for the owner (kept by the Gemini reader, by report id). */
export interface ReportLinks {
  /** The inbox tasks made from it, in the report's order. */
  ids: string[];
  /** The tasks only the owner can do (their text). */
  needsRoee: string[];
  /** When they were made (ms). */
  at: number;
}

/**
 * A report's made tasks with their inbox status (a task removed from the inbox shows as "gone").
 *
 * @param links - What the reader kept for the report, if anything.
 * @param items - The task inbox's items.
 */
export function linkedTasks(links: ReportLinks | undefined, items: readonly InboxLite[]): Array<{ id: string; title: string; status: string }> {
  return (links?.ids ?? []).map((id) => {
    const i = items.find((x) => x.id === id);
    return { id, title: i?.title ?? id, status: i?.status ?? "gone" };
  });
}
