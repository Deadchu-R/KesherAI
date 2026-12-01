/**
 * The light task list of `GET /api/task-inbox` (2026-12): the page polls the list every few seconds, and with every
 * task's diff, step log, review, decisions and report the answer was ~750 KB. The list keeps what a row and a card show
 * (title, status, executor, category, order, plan, the short goal ...); the whole task is `GET /api/task-inbox/tasks/:id`.
 */
import { createHash } from "node:crypto";
import type { InboxTaskView } from "@kesher/shared";

/** The most characters of a task's goal the list carries (the run ask shows 600). */
export const LIGHT_GOAL_CHARS = 600;

/** Fields only the task page shows: they are what makes a task big. */
const HEAVY = ["diff", "researchReport", "summary", "decisions", "watchLog", "review", "files", "stepLog", "checks"] as const;

/**
 * A task without its heavy fields and with the goal cut short.
 *
 * @param t - The whole task.
 * @returns The list's version of it (`lite: true` says it is cut).
 */
export function lightTask<T extends InboxTaskView>(t: T): T & { lite: true } {
  const out = { ...t } as unknown as Record<string, unknown>;
  for (const k of HEAVY) delete out[k];
  if (typeof out.goal === "string" && out.goal.length > LIGHT_GOAL_CHARS) out.goal = out.goal.slice(0, LIGHT_GOAL_CHARS);
  out.lite = true;
  return out as unknown as T & { lite: true };
}

/**
 * A weak ETag of a JSON body: the same state gives the same tag, so a poll that finds nothing new answers 304.
 *
 * @param body - The serialized answer.
 */
export function etagOf(body: string): string {
  return `W/"${createHash("sha1").update(body).digest("base64url").slice(0, 22)}"`;
}

/**
 * Whether the request's `If-None-Match` names this tag.
 *
 * @param header - The header's value.
 * @param etag - The answer's tag.
 */
export function etagMatches(header: string | string[] | undefined, etag: string): boolean {
  const h = Array.isArray(header) ? header.join(",") : header;
  return !!h && h.split(",").some((x) => x.trim() === etag || x.trim() === "*");
}
