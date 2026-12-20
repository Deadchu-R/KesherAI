/**
 * The small counts object of `GET /api/task-inbox` (2026-12): the number on every top tab and category chip of the Task
 * inbox page. It rides on the light payload, so the page's own poll (3 s, ETag) keeps the numbers live.
 */
import { TASK_CATEGORIES, type TaskCategory } from "./task-category.js";

/** What the page shows next to each tab and category chip: the open items in it. */
export interface InboxCounts {
  /** Open tasks (waiting, queued, running, deferred by a quota). */
  tasks: number;
  /** Regular research prompts not sent or sent (waiting for a report). */
  research: number;
  /** Deep Research prompts not sent or sent. */
  deep: number;
  /** Open code tasks. */
  code: number;
  /** Open code tasks held for or taken by a Gemini chat agent (Tasks > Gemini code). */
  gcode: number;
  /** Open tasks per category (only categories that have one). */
  categories: Partial<Record<TaskCategory, number>>;
}

/** The task statuses that count as open: the work is not finished and not refused. */
const OPEN = new Set(["waiting", "queued", "running", "deferred-quota", "waiting-batch"]);

/** A research prompt as the count sees it. */
export interface CountPrompt { status: string; deep?: boolean }

/**
 * The counts of the inbox page.
 *
 * @param tasks - The inbox tasks (status, kind, category).
 * @param prompts - The Gemini research prompts (status, deep); empty when the reader is off.
 * @returns The numbers for the tabs and category chips.
 */
export function inboxCounts(tasks: ReadonlyArray<{ status: string; kind?: string; category?: string; runBy?: string }>, prompts: readonly CountPrompt[] = []): InboxCounts {
  const open = tasks.filter((t) => OPEN.has(t.status));
  const categories: Partial<Record<TaskCategory, number>> = {};
  for (const t of open) {
    const c = TASK_CATEGORIES.find((k) => k === t.category);
    if (c) categories[c] = (categories[c] ?? 0) + 1;
  }
  const waiting = prompts.filter((p) => p.status === "not-sent" || p.status === "sent" || p.status === "scheduled");
  return {
    tasks: open.length,
    research: waiting.filter((p) => !p.deep).length,
    deep: waiting.filter((p) => p.deep).length,
    code: open.filter((t) => t.kind === "code").length,
    gcode: open.filter((t) => t.runBy === "gemini-chat").length,
    categories,
  };
}
