/**
 * Agent runs on the server (the shared rules are in @kesher/shared runs.ts): the one-time migration that marks the run
 * chats the task inbox made before runs had a mark, the list GET /api/runs answers, and a run's read-only transcript.
 * A run is a conversation with a `run` mark, so nothing here copies a transcript or keeps a second store.
 */
import { existsSync } from "node:fs";
import { writeFile } from "node:fs/promises";
import { oldRunTitle, runState, RUN_STATES, type AgentEvent, type Conversation, type ConversationSummary, type InboxTaskView, type RunLine, type RunState, type RunView } from "@kesher/shared";
import type { Library } from "./library.js";

/**
 * Marks the run chats from before the run mark ("◈ OpenCode Go · <task>", "👻 GhostCLI · <task>") as runs, once: the
 * marker file says it was done, so a chat the user later continued (mark taken off) is never marked again.
 *
 * @param library - The loaded library.
 * @param markerFile - The file that records that the migration ran (in the app's data folder).
 * @returns How many conversations were marked.
 */
export async function markOldRunChats(library: Library, markerFile: string): Promise<number> {
  if (existsSync(markerFile)) return 0;
  let marked = 0;
  for (const s of library.listConversations()) {
    const old = s.run ? undefined : oldRunTitle(s.title);
    if (!old) continue;
    const c = await library.getConversation(s.id);
    if (!c) continue;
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
  await writeFile(markerFile, JSON.stringify({ at: new Date().toISOString(), marked }));
  return marked;
}

/** What the run list needs from the rest of the app. */
export interface RunSources {
  library: Pick<Library, "listConversations">;
  /** Ids of conversations with an approval card waiting. */
  approvals: () => ReadonlySet<string>;
  /** The task inbox's tasks (none when the inbox is off). */
  tasks: () => Promise<readonly InboxTaskView[]>;
}

/** The filters of GET /api/runs. */
export interface RunQuery {
  /** Only these states (any when empty). */
  states?: readonly RunState[];
  /** Only the runs of this task. */
  taskId?: string;
  /** At most this many, newest first (default 50, at most 200). */
  limit?: number;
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
    const task = run.taskId ? tasks.get(run.taskId) : undefined;
    // Only the newest run of a task speaks for the task (the list is newest first).
    const newest = !!run.taskId && !seen.has(run.taskId);
    if (run.taskId) seen.add(run.taskId);
    if (q.taskId && run.taskId !== q.taskId) continue;
    const state = runState(run, { approval: approvals.has(c.id), ...(newest && task ? { task: task.status } : {}) });
    if (q.states?.length && !q.states.includes(state)) continue;
    const last = newest ? task?.stepLog?.at(-1) : undefined;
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
