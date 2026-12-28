/**
 * Agent runs on the server (the shared rules are in @kesher/shared runs.ts): the one-time migration that marks the run
 * chats the task inbox made before runs had a mark, the list GET /api/runs answers, and a run's read-only transcript.
 * A run is a conversation with a `run` mark, so nothing here copies a transcript or keeps a second store.
 */
import { existsSync } from "node:fs";

import { oldRunTitle, runState, runStepsOf, RUN_ARCHIVE_DAYS, RUN_LOG_DAYS, RUN_STATES, type AgentEvent, type RunSteps, type Conversation, type ConversationSummary, type InboxTaskView, type RunLine, type RunState, type RunView } from "@kesher/shared";
import type { Library } from "./library.js";
import { writeFileSafe } from "./replace-file.js";

/**
 * Whether a chat was made by the task inbox: its folder is a worktree the inbox named `ocgo-<task id>-<attempt>` or
 * `gcli-<task id>-<attempt>` (inbox-runner.ts) for a task the inbox still knows. A chat the user opened and only gave
 * a title that looks like a run's has no such folder, so it is never taken for a run.
 *
 * @param workspace - The conversation's folder (`workspace`, or its worktree's path).
 * @param taskIds - The ids of the inbox's saved tasks.
 * @returns true when the inbox made it.
 */
export function madeByInbox(workspace: string | undefined, taskIds: ReadonlySet<string>): boolean {
  const m = /(?:^|[\\/])(?:ocgo|gcli)-(.+)-\d+$/.exec((workspace ?? "").replace(/[\\/]+$/, ""));
  return !!m && taskIds.has(m[1]!);
}

/**
 * Marks the run chats from before the run mark ("◈ OpenCode Go · <task>", "👻 GhostCLI · <task>") as runs, once: the
 * marker file says it was done, so a chat the user later continued (mark taken off) is never marked again. Only a chat
 * the inbox made counts ({@link madeByInbox}); the title alone is not enough.
 *
 * @param library - The loaded library.
 * @param markerFile - The file that records that the migration ran (in the app's data folder).
 * @param taskIds - The ids of the inbox's saved tasks, or undefined when the inbox is not running (nothing is marked and
 *   the marker is not written, so the migration runs at a later start).
 * @returns How many conversations were marked.
 */
export async function markOldRunChats(library: Library, markerFile: string, taskIds: ReadonlySet<string> | undefined): Promise<number> {
  if (existsSync(markerFile) || !taskIds) return 0;
  let marked = 0;
  for (const s of library.listConversations()) {
    const old = s.run ? undefined : oldRunTitle(s.title);
    if (!old) continue;
    const c = await library.getConversation(s.id);
    if (!c || !madeByInbox(c.worktree?.path ?? c.workspace, taskIds)) continue;
    await library.saveConversation({
      ...c,
      run: {
        executor: old.executor,
        model: c.modelId,
        // Its outcome was never saved: the run is over (the task's own status, when known, refines it on the Runs page).
        status: "done",
        ...(c.worktree?.branch ? { branch: c.worktree.branch } : {}),
        startedAt: Date.parse(c.createdAt) || 0,
        endedAt: Date.parse(c.updatedAt) || 0,
      },
    });
    marked++;
  }
  await writeFileSafe(markerFile, JSON.stringify({ at: new Date().toISOString(), marked }));
  return marked;
}

/**
 * Archives finished runs (done or failed) that ended more than {@link RUN_ARCHIVE_DAYS} days ago: they get `archivedAt`
 * and leave the Runs list (GET /api/runs?archived=1 still lists them). Drop the step log but keep the messages.
 *
 * @param library - The loaded library.
 * @param setRun - Patches a run's mark (ConversationManager.setRun).
 * @param now - The time (ms).
 * @returns The folders of the archived runs' chats, for the worktree sweep.
 */
export async function archiveOldRuns(library: Pick<Library, "listConversations">, setRun: (id: string, patch: { archivedAt: number; logDeletedAt: number }) => Promise<unknown>, now = Date.now()): Promise<string[]> {
  const limit = now - RUN_ARCHIVE_DAYS * 86_400_000;
  const folders: string[] = [];
  for (const c of library.listConversations()) {
    const r = c.run;
    if (!r || r.archivedAt || (r.status !== "done" && r.status !== "failed")) continue;
    if ((r.endedAt || r.startedAt) >= limit) continue;
    await setRun(c.id, { archivedAt: now, logDeletedAt: now });
    const dir = c.worktree?.path ?? c.workspace;
    if (dir) folders.push(dir);
  }
  return folders;
}

/**
 * Deletes the raw step log (the conversation's `events`) of archived runs {@link RUN_LOG_DAYS} days after they were
 * archived. The run's mark and its messages (the summary line) stay, so the run is still listed under "archived"; the
 * mark gets `logDeletedAt` so the run is never looked at again.
 *
 * @param library - The loaded library.
 * @param now - The time (ms).
 * @returns The ids of the runs whose log was deleted.
 */
export async function deleteArchivedRunLogs(library: Pick<Library, "listConversations" | "getConversation" | "saveConversation"> & Partial<Pick<Library, "isHeld">>, now = Date.now()): Promise<string[]> {
  const limit = now - RUN_LOG_DAYS * 86_400_000;
  const ids: string[] = [];
  for (const s of library.listConversations()) {
    const r = s.run;
    // A chat kesherd holds (it is open) keeps its log until a later round.
    if (!r?.archivedAt || r.logDeletedAt || r.archivedAt > limit || library.isHeld?.(s.id)) continue;
    const c = await library.getConversation(s.id);
    if (!c?.run) continue;
    await library.saveConversation({ ...c, events: [], run: { ...c.run, logDeletedAt: now } });
    ids.push(s.id);
  }
  return ids;
}

/** What the run list needs from the rest of the app. */
export interface RunSources {
  library: Pick<Library, "listConversations">;
  /** Ids of conversations with an approval card waiting. */
  approvals: () => ReadonlySet<string>;
  /** The task inbox's tasks (none when the inbox is off). */
  tasks: () => Promise<readonly InboxTaskView[]>;
  /** The agent's step list in a run conversation (see {@link runStepsReader}); absent: runs carry no `steps`. */
  steps?: (conversationId: string, updatedAt: string) => Promise<RunSteps | undefined>;
}

/** How many run conversations' step counts {@link runStepsReader} keeps. */
const STEPS_CACHE_MAX = 300;

/**
 * Reads the agent's step list of run conversations for the run list, cached by the conversation's `updatedAt`, so a
 * list polled every few seconds reads a conversation from disk only after it changed.
 *
 * An open (running) chat is read from memory instead: its `updatedAt` changes with every save, so the file cache missed
 * on every poll and the whole multi-MB chat was read, unzipped and parsed each time (06.12 loop blockers).
 *
 * @param library - The library to read conversations from.
 * @param live - The events of an open chat from memory (ConversationManager.liveEvents), or undefined when not open.
 * @param moved - kesherd's count of a closed chat's saved file (askRunSteps, kesherd-closed-chat.ts); undefined: read the file here.
 * @returns The reader for {@link RunSources.steps}.
 */
export function runStepsReader(library: Pick<Library, "getConversation">, live?: (id: string) => readonly AgentEvent[] | undefined, moved?: (id: string) => Promise<{ steps?: RunSteps } | undefined>): NonNullable<RunSources["steps"]> {
  const cache = new Map<string, { at: string; steps: RunSteps | undefined }>();
  return async (id, at) => {
    const mem = live?.(id);
    if (mem) return runStepsOf(mem);
    const hit = cache.get(id);
    if (hit && hit.at === at) return hit.steps;
    const read = await moved?.(id);
    const c = read ? undefined : await library.getConversation(id).catch(() => undefined);
    const steps = read ? read.steps : c ? runStepsOf(c.events) : undefined;
    cache.delete(id);
    cache.set(id, { at, steps });
    if (cache.size > STEPS_CACHE_MAX) cache.delete(cache.keys().next().value!);
    return steps;
  };
}

/** The filters of GET /api/runs. */
export interface RunQuery {
  /** Only these states (any when empty). */
  states?: readonly RunState[];
  /** Only the runs of this task. */
  taskId?: string;
  /** At most this many, newest first (default 50, at most 200). */
  limit?: number;
  /** Archived runs (see {@link archiveOldRuns}) instead of the others. */
  archived?: boolean;
}

/**
 * Parses GET /api/runs's `status` filter: comma-separated states; unknown ones are dropped.
 *
 * @param raw - The query value (`working,approval`), or undefined.
 * @returns The states asked for (empty: any).
 */
export function parseRunStates(raw: string | undefined): RunState[] {
  return (raw ?? "").split(",").map((x) => x.trim()).filter((x): x is RunState => (RUN_STATES as readonly string[]).includes(x));
}

/**
 * Lists the runs, newest first. The newest run of each task takes the task's status and last step.
 *
 * @param src - The library, the waiting approvals and the inbox's tasks.
 * @param q - Filters and the limit.
 * @returns The runs.
 */
export async function listRuns(src: RunSources, q: RunQuery = {}): Promise<RunView[]> {
  const marked = src.library.listConversations().filter((c): c is ConversationSummary & { run: NonNullable<Conversation["run"]> } => !!c.run);
  if (!marked.length) return [];
  const tasks = new Map((await src.tasks().catch(() => [])).map((t) => [t.id, t]));
  const approvals = src.approvals();
  marked.sort((a, b) => b.run.startedAt - a.run.startedAt);
  const seen = new Set<string>();
  const limit = Math.min(200, Math.max(1, q.limit ?? 50));
  const out: RunView[] = [];
  for (const c of marked) {
    const { run } = c;
    if (!!run.archivedAt !== !!q.archived) continue;
    const task = run.taskId ? tasks.get(run.taskId) : undefined;
    // Only the newest run of a task speaks for the task (the list is newest first).
    const newest = !!run.taskId && !seen.has(run.taskId);
    if (run.taskId) seen.add(run.taskId);
    if (q.taskId && run.taskId !== q.taskId) continue;
    const state = runState(run, { approval: approvals.has(c.id), ...(newest && task ? { task: task.status } : {}) });
    if (q.states?.length && !q.states.includes(state)) continue;
    const last = newest ? task?.stepLog?.at(-1) : undefined;
    // The agent's own step list: the newest run of a task only (the one the task inbox shows).
    const steps = newest && src.steps ? await src.steps(c.id, c.updatedAt) : undefined;
    out.push({
      id: c.id,
      conversationId: c.id,
      title: task?.label?.name || task?.title || oldRunTitle(c.title)?.task || c.title,
      executor: run.executor,
      model: run.model,
      ...(run.taskId ? { taskId: run.taskId } : {}),
      ...(run.branch ? { branch: run.branch } : {}),
      state,
      startedAt: run.startedAt,
      ...(run.endedAt ? { endedAt: run.endedAt } : newest && task?.endedAt && state !== "working" && state !== "approval" ? { endedAt: task.endedAt } : {}),
      ...(last ? { lastStep: last } : {}),
      ...(steps ? { steps } : {}),
      ...(newest && task?.failure && state === "failed" ? { failure: task.failure } : {}),
      updatedAt: c.updatedAt,
    });
    if (out.length >= limit) break;
  }
  return out;
}

/** The most lines a transcript answer carries (the newest ones). */
export const TRANSCRIPT_LINES = 300;

/**
 * A run's read-only transcript: the user's and the model's messages, each tool step in one short line, and errors.
 * Long texts are cut (a tool's input never goes out whole: only its file, command or query).
 *
 * @param events - The conversation's events.
 * @returns The newest {@link TRANSCRIPT_LINES} lines.
 */
export function transcriptOf(events: readonly AgentEvent[]): RunLine[] {
  const lines: RunLine[] = [];
  for (const e of events) {
    if (e.type === "user") lines.push({ role: "user", text: e.text.slice(0, 4000) });
    else if (e.type === "assistant") lines.push({ role: "assistant", text: e.text.slice(0, 8000) });
    else if (e.type === "tool_call") {
      const i = e.input as Record<string, unknown>;
      const target = [i.path, i.file, i.command, i.query, i.pattern, i.url].find((v): v is string => typeof v === "string");
      lines.push({ role: "tool", text: `${e.name}${target ? ` ${target.slice(0, 200)}` : ""}` });
    } else if (e.type === "status" && e.status === "error") lines.push({ role: "error", text: (e.message ?? "").slice(0, 1000) });
  }
  return lines.slice(-TRANSCRIPT_LINES);
}

/**
 * Summarize successful edits without sending file contents to the run viewer.
 * @param events - Events from this run's conversation.
 * @param pending - Request ids still awaiting a decision in this session.
 */
export function runActivity(events: readonly AgentEvent[], pending: ReadonlySet<string>): import("@kesher/shared").RunActivity {
  const activity: import("@kesher/shared").RunActivity = { approvals: [], changes: [], receipt: false };
  const calls = new Map<string, { name: string; path?: string }>();
  const edits = new Map<string, { path: string; added: number; removed: number }>();
  for (const e of events) {
    if (e.type === "approval_request" && pending.has(e.requestId)) activity.approvals.push(e);
    if (e.type === "tool_call") {
      const path = e.input.path ?? e.input.file;
      calls.set(e.callId, { name: e.name, path: typeof path === "string" ? path : undefined });
    } else if (e.type === "tool_result") {
      const call = calls.get(e.callId);
      calls.delete(e.callId);
      if (!e.ok || !e.diff) continue;
      const path = call?.path ?? e.diff.match(/^\+\+\+ (?:b\/)?([^\r\n\t]+)/m)?.[1] ?? e.name;
      const edit = edits.get(path) ?? { path, added: 0, removed: 0 };
      let hunk = false;
      for (const line of e.diff.split("\n")) {
        if (line.startsWith("@@")) hunk = true;
        else if (hunk && line.startsWith("+")) edit.added++;
        else if (hunk && line.startsWith("-")) edit.removed++;
      }
      edits.set(path, edit);
      activity.receipt = false;
    } else if (e.type === "receipt") {
      activity.changes = e.files;
      activity.receipt = true;
    }
  }
  if (!activity.receipt) activity.changes = [...edits.values()];
  const current = [...calls.values()].at(-1);
  if (current) activity.current = [current.name, current.path].filter(Boolean).join(" ");
  return activity;
}
