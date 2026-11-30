/**
 * The research tab's logic (Tasks › Research) and the research library (#/research): which Gemini prompt stands where,
 * which recognised Gemini chats may be deleted by hand, and the saved reports as a list. Pure functions only; the reader
 * (gemini-reader.ts) feeds them its per-chat memory (ids and effective titles only, never a personal chat's text).
 */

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

/** One saved report in the library. */
export interface LibraryEntry {
  /** The file's name without `.md` (the id in `/api/research/:id`). */
  id: string;
  title: string;
  /** The day it was saved (YYYY-MM-DD). */
  date: string;
  source: "reader" | "connector";
  tasks: number;
  summary: string;
}

/**
 * The library's line for one saved report file (researchFileText in gemini-reader.ts wrote it).
 *
 * @param id - The file's name without `.md`.
 * @param text - Its text.
 * @returns The entry: title from the `# ` line, date from the name, source from its "Source:" line, the task count from
 *   its "Tasks:" part, and the first real paragraph (cut to 300 characters) as the summary.
 */
export function libraryEntry(id: string, text: string): LibraryEntry {
  const lines = text.split("\n");
  const title = (lines.find((l) => l.startsWith("# ")) ?? `# ${id}`).slice(2).trim().slice(0, 200);
  const date = /(\d{4}-\d{2}-\d{2})/.exec(id)?.[1] ?? "";
  const source = /^Source:.*(?:connector|kesher_submit_research)/im.test(text) ? "connector" : "reader";
  const tasksAt = lines.findIndex((l) => /^\s*(?:#+\s*)?(?:\*\*)?tasks:?(?:\*\*)?\s*:?\s*$/i.test(l));
  const tasks = tasksAt >= 0 ? lines.slice(tasksAt + 1).filter((l) => /^\s*(?:[-*]|\d+[.)])\s+\S/.test(l)).length : 0;
  const summary = text.split(/\n\s*\n/).map((p) => p.trim()).find((p) => p && !p.startsWith("#") && !/^Source:/i.test(p) && !/^(?:you said|אמרת|kesherai#|kesherai research:)/i.test(p) && p.length > 40) ?? "";
  return { id, title, date, source, tasks, summary: summary.replace(/\s+/g, " ").slice(0, 300) };
}

/** A file name the library may open: a saved Gemini report (`gemini-…`) or a research id, no folders. */
export const LIBRARY_ID = /^[\w][\w.-]{0,120}$/;
