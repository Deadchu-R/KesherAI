/**
 * Research tasks in the inbox that wait for the free Gemini key (`kind: "research"`, executor `gemini`) get their own
 * Gemini prompt in Tasks › Research the moment the reader looks at the inbox, so the owner can send them by hand instead
 * of waiting behind the whole task queue. Pure helpers; the reader (gemini-reader.ts) keeps the state.
 */

/** The `ref` a prompt made for an inbox task carries ("inbox:<task id>"): how the two are matched again. */
export const INBOX_REF_PREFIX = "inbox:";

/** The most inbox tasks that get a prompt in one pass (the rest follow on the next look). */
export const ADOPT_LIMIT = 30;

/** The inbox statuses where a task still waits for its turn (a running one is already being answered). */
const WAITING = new Set(["waiting", "queued", "deferred-quota"]);

/** An inbox task as adoption sees it. */
export interface AdoptTask { id: string; title: string; kind?: string; executor?: string; status: string }

/** @returns The `ref` that links a prompt to the inbox task `id`. */
export function inboxRef(id: string): string {
  return `${INBOX_REF_PREFIX}${id}`;
}

/** @returns The inbox task id a prompt's `ref` points to, or undefined when it is not an inbox link. */
export function inboxIdOf(ref: string | undefined): string | undefined {
  return ref?.startsWith(INBOX_REF_PREFIX) ? ref.slice(INBOX_REF_PREFIX.length) : undefined;
}

/**
 * The inbox tasks that need a prompt: research tasks for Gemini, still waiting, whose id no prompt links to yet.
 *
 * @param tasks - The inbox tasks.
 * @param linked - The inbox task ids that already have a prompt.
 * @returns At most {@link ADOPT_LIMIT} tasks, oldest first (the inbox order).
 */
export function needingPrompt(tasks: readonly AdoptTask[], linked: ReadonlySet<string>): AdoptTask[] {
  return tasks.filter((t) => t.kind === "research" && t.executor === "gemini" && WAITING.has(t.status) && !linked.has(t.id) && t.title.trim()).slice(0, ADOPT_LIMIT);
}

/** A research prompt as the task list sees it. */
export interface ListPrompt { id: number; title: string; kind?: string; ref?: string; status: string; deep?: boolean; file?: string }

/** A research prompt shown as a task row: its number, title, state, where it runs and its saved report. */
export interface ResearchRow {
  /** `research-<n>`: the row's id (not an inbox id). */
  taskId: string;
  /** The prompt's number (`KesherAI#<n>`). */
  id: number;
  /** The title, always naming `KesherAI#<n>`. */
  title: string;
  /** waiting (not sent), running (at Gemini), done or failed. */
  state: "waiting" | "running" | "done" | "failed";
  /** Where it ran: Deep Research or Research (both at Gemini). */
  where: "deep-research" | "research";
  /** The saved report file, when there is one. */
  file?: string;
}

/**
 * The research prompts that have no inbox task: they get their own row in the task list. A prompt linked to an inbox task
 * that exists is that task's row, so it is left out (no duplicate).
 *
 * @param prompts - The reader's prompts.
 * @param taskIds - The ids of the inbox tasks.
 * @returns The rows, newest prompt first.
 */
export function researchRows(prompts: readonly ListPrompt[], taskIds: ReadonlySet<string>): ResearchRow[] {
  const rows: ResearchRow[] = [];
  for (const p of prompts) {
    if (p.kind && p.kind !== "research") continue;
    const linked = inboxIdOf(p.ref);
    if (linked !== undefined && taskIds.has(linked)) continue;
    const state = p.status === "done" ? "done" : p.status === "failed" ? "failed" : p.status === "not-sent" ? "waiting" : "running";
    const title = new RegExp(`KesherAI#${p.id}\\b`).test(p.title) ? p.title : `KesherAI#${p.id} ${p.title}`.trim();
    rows.push({ taskId: `research-${p.id}`, id: p.id, title, state, where: p.deep ? "deep-research" : "research", ...(p.file ? { file: p.file } : {}) });
  }
  return rows.sort((a, b) => b.id - a.id);
}
