/**
 * The Gemini reader's prompts (`KesherAI#<n>`) in the task lists (the PC's page, the phone and the connector): a prompt
 * made for an inbox task gives that task's row its number; every other prompt is a row of its own, so each research is
 * listed once.
 */
import type { InboxResearchRow } from "@kesher/shared";
import type { PromptStatus } from "./research-status.js";

/** A reader prompt as the lists need it (gemini-reader.ts `promptRows`). */
export interface PromptInfo {
  id: number;
  title: string;
  /** `inbox:<task id>` for a prompt made for a task of the inbox. */
  ref?: string;
  at: number;
  doneAt?: number;
  status: PromptStatus;
  /** Why the last reading of its chat failed (it is tried again on the next run). */
  readFail?: string;
  deep?: boolean;
  /** Cancelled before it was sent: not listed. */
  cancelled?: boolean;
  /** The Gemini chat it ran in (its title). */
  chat?: string;
  /** The saved report's file. */
  report?: string;
}

/** The most finished researches a task list carries (the Research tab has them all). */
export const DONE_ROWS = 30;

const inboxTaskOf = (ref: string | undefined): string | undefined => (ref?.startsWith("inbox:") ? ref.slice(6) : undefined);

/**
 * The research number of each inbox task that has a prompt (the newest one).
 *
 * @param prompts - The reader's prompts.
 * @returns Task id to research number.
 */
export function researchNumbers(prompts: readonly PromptInfo[]): Map<string, number> {
  const out = new Map<string, number>();
  for (const p of [...prompts].sort((a, b) => a.id - b.id)) {
    const task = inboxTaskOf(p.ref);
    if (task && !p.cancelled) out.set(task, p.id);
  }
  return out;
}

/**
 * A task's title with its research number first.
 *
 * @param title - The task's title.
 * @param n - Its research number, if it has one.
 * @returns "#n title", or the title as it was.
 */
export function numberedTitle(title: string, n: number | undefined): string {
  return n === undefined || new RegExp(`#${n}(?!\\d)`).test(title) ? title : `#${n} ${title}`;
}

/**
 * The prompts that are rows of their own: not cancelled, and with no task in the list.
 *
 * @param prompts - The reader's prompts.
 * @param taskIds - The ids of the tasks the list already has.
 * @returns Every waiting and running one and the newest {@link DONE_ROWS} done, oldest first.
 */
export function promptOnlyRows(prompts: readonly PromptInfo[], taskIds: ReadonlySet<string>): InboxResearchRow[] {
  const rows = prompts
    .filter((p) => !p.cancelled && !taskIds.has(inboxTaskOf(p.ref) ?? ""))
    .map((p): InboxResearchRow => ({
      id: `research-${p.id}`,
      n: p.id,
      title: numberedTitle(p.title.replace(/^KesherAI(?=#\d)/, ""), p.id),
      state: p.status === "done" ? "done" : p.readFail ? "failed" : p.status === "not-sent" ? "waiting" : "running",
      ...(p.readFail && p.status !== "done" ? { failure: p.readFail.slice(0, 160) } : {}),
      deep: p.deep === true,
      at: p.at,
      ...(p.doneAt ? { doneAt: p.doneAt } : {}),
      ...(p.chat ? { chat: p.chat.slice(0, 120) } : {}),
      ...(p.report ? { report: p.report.replace(/^.*\//, "").replace(/\.md$/, "") } : {}),
    }))
    .sort((a, b) => a.n - b.n);
  const done = new Set(rows.filter((r) => r.state === "done").sort((a, b) => (b.doneAt ?? b.at) - (a.doneAt ?? a.at)).slice(0, DONE_ROWS).map((r) => r.id));
  return rows.filter((r) => r.state !== "done" || done.has(r.id));
}
