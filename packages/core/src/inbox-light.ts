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

/** The most characters of a task's goal the summary list carries (a waiting "Run this task?" ask keeps the light 600). */
export const SUMMARY_GOAL_CHARS = 120;
/** The most characters of a short text (note, a plan step, the last failure) in the summary list. */
export const SUMMARY_TEXT_CHARS = 200;

/** The task page's long texts, dropped from the summary on top of {@link HEAVY}. */
const SUMMARY_DROP = ["readFirst", "acceptance", "outOfScope", "report", "allowedPaths", "forbiddenPaths", "check", "source", "researchReport", "stops"] as const;

/** A string cut to `n` characters (anything else as it is). */
const cut = (v: unknown, n: number): unknown => (typeof v === "string" && v.length > n ? v.slice(0, n) : v);

/**
 * A task as the summary list (`GET /api/task-inbox?fields=summary`, 2026-12-06) carries it: what a row, a chip, the
 * step meter and the run ask show. The light task without the task page's texts (acceptance, paths, check...), the goal
 * cut to {@link SUMMARY_GOAL_CHARS} (600 while a "Run?" ask waits, the ask shows it), the plan steps without their text
 * (the step meter reads only their states), and the note and last failure cut to {@link SUMMARY_TEXT_CHARS}. The whole task is `GET /api/task-inbox/tasks/:id`.
 *
 * @param t - The whole task.
 * @returns The summary (`lite: "summary"` says it is cut).
 */
export function summaryTask<T extends InboxTaskView>(t: T): T & { lite: "summary" } {
  const out = lightTask(t) as unknown as Record<string, unknown>;
  for (const k of SUMMARY_DROP) delete out[k];
  out.goal = cut(out.goal, t.runAsk ? LIGHT_GOAL_CHARS : SUMMARY_GOAL_CHARS);
  if ("note" in out) out.note = cut(out.note, SUMMARY_TEXT_CHARS);
  // The row's step meter reads only the steps' states; their text is on the task page.
  if (Array.isArray(out.plan)) out.plan = (out.plan as Array<{ content: string; status: string }>).map((p) => ({ content: "", status: p.status }));
  const lf = out.lastFail as { note?: string } | undefined;
  if (lf && typeof lf.note === "string") out.lastFail = { ...lf, note: cut(lf.note, SUMMARY_TEXT_CHARS) };
  out.lite = "summary";
  return out as unknown as T & { lite: "summary" };
}

/** The most task ids one goal search answers (a search box needs the first screens, not a whole backlog). */
export const GOAL_SEARCH_MAX = 200;

/** Lower-cases and folds a text for matching (accents, Hebrew niqqud and extra spaces do not matter). */
function foldText(s: string): string {
  return s.normalize("NFKD").replace(/[\u0300-\u036f\u0591-\u05c7]/g, "").toLowerCase().replace(/\s+/g, " ").trim();
}

/**
 * The ids of the tasks whose WHOLE goal holds every word of the query (any order). The summary list cuts the goal to
 * {@link SUMMARY_GOAL_CHARS}, so the page asks for this instead of carrying every goal (`GET /api/task-inbox/search?q=`).
 * Only ids leave: the payload stays tiny and the list's own paging, delta and ETag are untouched.
 *
 * @param tasks - The inbox's whole tasks (newest order is kept).
 * @param query - What the user typed (under 2 folded characters matches nothing).
 * @param max - The most ids to return.
 * @returns The matching ids.
 */
export function searchGoalIds(tasks: ReadonlyArray<{ id: string; goal?: string }>, query: string, max = GOAL_SEARCH_MAX): string[] {
  const words = foldText(query.slice(0, 200)).split(" ").filter(Boolean);
  if (!words.length || words.join("").length < 2) return [];
  const out: string[] = [];
  for (const t of tasks) {
    if (typeof t.goal !== "string") continue;
    const g = foldText(t.goal);
    if (words.every((w) => g.includes(w))) {
      out.push(t.id);
      if (out.length >= max) break;
    }
  }
  return out;
}

/**
 * Takes `limit` items from `offset` (both optional; bad values are ignored, limit is 1-1000).
 *
 * @param list - The whole list.
 * @param offset - From the query.
 * @param limit - From the query.
 * @returns The page and the whole list's length.
 */
export function pageOf<T>(list: readonly T[], offset?: string, limit?: string): { items: T[]; total: number; paged: boolean } {
  const lim = limit === undefined ? NaN : Math.floor(Number(limit));
  const off = offset === undefined ? 0 : Math.max(0, Math.floor(Number(offset)) || 0);
  if (!Number.isFinite(lim) && off === 0) return { items: list.slice(), total: list.length, paged: false };
  const n = Number.isFinite(lim) ? Math.min(1000, Math.max(1, lim)) : list.length;
  return { items: list.slice(off, off + n), total: list.length, paged: true };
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
