/**
 * The client half of "only the changed tasks" in `GET /api/task-inbox` (core inbox-delta.ts, 2026-12-06): the last
 * whole state of each list path is kept here, the next poll asks `?since=<rev>` and the few changed tasks are merged
 * in. Every caller of `api("/api/task-inbox…")` gets the whole state as before (api.ts routes the list path here), on
 * the PC and on the phone in remote alike.
 */

/** A task as the list carries it: only the id matters here. */
interface TaskLike {
  id: string;
}

/** The list's answer: the state, its tag, and `delta` when it holds only the changed tasks. */
export interface InboxAnswer {
  tasks: TaskLike[];
  rev?: string;
  delta?: { since: string; order?: string[] };
  [k: string]: unknown;
}

/**
 * The task list with each task as small as a row needs (core inbox-light.ts `summaryTask`, 2026-12-06: about 4x smaller
 * than the light list): the goal cut to 120 characters, no acceptance, paths, check or plan texts. For pages that show
 * rows and open a task through `/api/task-inbox/tasks/<id>` for its whole text (the task inbox, its Designs tab).
 * It is a delta path too, with its own states on the server.
 */
export const INBOX_SUMMARY_PATH = "/api/task-inbox?fields=summary";

/**
 * The summary list path with the viewer's timezone (`?tz=`, minutes west of UTC), for pages that show quota times.
 *
 * @param tz - The offset, default the browser's own.
 */
export function inboxSummaryPath(tz: number = new Date().getTimezoneOffset()): string {
  return `${INBOX_SUMMARY_PATH}&tz=${tz}`;
}

/**
 * Whether a path is the task list that can be asked for changes only (not `?full=1`, not already `since`, not a `limit`/`offset` page or a `status` filter: those are always whole).
 *
 * @param path - The request path with its query.
 */
export function isDeltaPath(path: string): boolean {
  return /^\/api\/task-inbox(\?|$)/.test(path) && !/[?&](full|since|limit|offset|status)=/.test(path);
}

/**
 * Merges a changed-only answer into the last whole state.
 *
 * @param prev - The last whole state (with its `rev`), if any.
 * @param ans - The new answer.
 * @returns The new whole state (without `delta`), or undefined when the answer does not follow `prev` (ask again whole).
 */
export function mergeInbox(prev: InboxAnswer | undefined, ans: InboxAnswer): InboxAnswer | undefined {
  if (!ans.delta) return ans;
  if (!prev || prev.rev !== ans.delta.since) return undefined;
  const byId = new Map<string, TaskLike>(prev.tasks.map((t) => [t.id, t]));
  for (const t of ans.tasks) byId.set(t.id, t);
  const order = ans.delta.order ?? prev.tasks.map((t) => t.id);
  const tasks: TaskLike[] = [];
  for (const id of order) {
    const t = byId.get(id);
    if (!t) return undefined;
    tasks.push(t);
  }
  const { delta: _delta, ...rest } = ans;
  return { ...rest, tasks };
}

/** Keeps the last whole state per list path and asks for changes only. One instance serves the interface. */
export class InboxDeltaClient {
  private last = new Map<string, InboxAnswer>();

  /** @param keep - How many list paths to remember (the path differs only by `?tz=`). */
  constructor(private readonly keep = 4) {}

  /**
   * The whole list state for a path.
   *
   * @param path - The list path (see {@link isDeltaPath}).
   * @param send - Makes one request.
   * @returns The whole state (a copy: a caller may change it).
   */
  async get<T>(path: string, send: (p: string) => Promise<unknown>): Promise<T> {
    const prev = this.last.get(path);
    let state: InboxAnswer | undefined;
    if (prev?.rev) state = mergeInbox(prev, (await send(`${path}${path.includes("?") ? "&" : "?"}since=${encodeURIComponent(prev.rev)}`)) as InboxAnswer);
    if (!state) state = mergeInbox(undefined, (await send(path)) as InboxAnswer);
    if (!state) throw new Error("task list: unexpected changes-only answer");
    this.last.delete(path);
    if (state.rev) this.last.set(path, state);
    while (this.last.size > this.keep) this.last.delete(this.last.keys().next().value as string);
    return structuredClone(state) as unknown as T;
  }
}

/** The interface's one list client (api.ts). */
export const inboxDeltas = new InboxDeltaClient();
