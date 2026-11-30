/**
 * Agent runs (RESEARCH_LOG "Where agent task runs live", 29.11): a task-inbox run (OpenCode Go, the free models,
 * GhostCLI) stays a conversation under the hood, so its transcript, tools and "continue" keep working, but it carries a
 * `run` mark. The chat list leaves marked conversations out; the Runs page (#/runs) lists them instead, grouped by
 * state, and "Continue as a chat" takes the mark off so the conversation joins the chat list.
 *
 * Pure (no I/O): the types the server and the interface share, and the rules for a run's state.
 */
import type { InboxStatus } from "./task-inbox.js";
import type { StepNote } from "./task-steps.js";

/** How a run ended, as saved on its mark ("working" until it ends). */
export type RunStatus = "working" | "done" | "failed";

/** What the Runs page groups by: the saved status, plus "approval" while the run waits for the user's answer. */
export type RunState = "working" | "approval" | "done" | "failed";

/** The groups of the Runs page, in the order they are shown. */
export const RUN_STATES: readonly RunState[] = ["working", "approval", "done", "failed"];

/** The mark on a conversation that is an agent run (Conversation.run). Times in milliseconds. */
export interface RunMark {
  /** Who ran it: the inbox executor (`opencode`, `ghostcli`, …). */
  executor: string;
  /** The model id it ran on. */
  model: string;
  /** The task-inbox task it ran (absent for an old run chat whose task is not known). */
  taskId?: string;
  status: RunStatus;
  /** The git branch it worked on. */
  branch?: string;
  startedAt: number;
  endedAt?: number;
  /** When it was archived (a finished run older than {@link RUN_ARCHIVE_DAYS}); archived runs are left out of the Runs list. */
  archivedAt?: number;
}

/** A finished run is archived once it ended this many days ago. */
export const RUN_ARCHIVE_DAYS = 30;

/** One run as GET /api/runs lists it. The run's id is its conversation's id. */
export interface RunView {
  id: string;
  conversationId: string;
  /** The task's title (or the conversation's, without the old "◈ OpenCode Go · " prefix). */
  title: string;
  executor: string;
  model: string;
  taskId?: string;
  branch?: string;
  state: RunState;
  startedAt: number;
  endedAt?: number;
  /** The last thing it did (from its task's step log), when known. */
  lastStep?: StepNote;
  /** Why the newest run of its task did not succeed and on whose side (task-failure.ts), when known. */
  failure?: import("./task-failure.js").TaskFailure;
  /** When it was archived (only for `GET /api/runs?archived=1`): the Runs page's archived view marks these. */
  archivedAt?: number;
  updatedAt: string;
}

/** One line of a run's read-only transcript (GET /api/runs/:id/transcript). */
export interface RunLine {
  role: "user" | "assistant" | "tool" | "error";
  text: string;
}

/**
 * The title of a run chat the task inbox made before runs had a mark (inbox-runner.ts: `${icon} ${lane} · ${title}`):
 * "◈ <lane> · …" or "👻 GhostCLI · …". The one-time migration marks these.
 */
const OLD_RUN_TITLE = /^(◈ [^·]{1,40}|👻 GhostCLI) · (.+)$/su;

/**
 * Whether a conversation's title is one the task inbox gave a run chat, and the task's own title in it.
 *
 * @param title - The conversation's title.
 * @returns The lane's executor and the task title, or undefined for any other title.
 */
export function oldRunTitle(title: string): { executor: string; task: string } | undefined {
  const m = OLD_RUN_TITLE.exec(title);
  if (!m) return undefined;
  return { executor: m[1]!.startsWith("👻") ? "ghostcli" : "opencode", task: m[2]!.trim() };
}

/**
 * A run's state for the Runs page. An approval card waiting in a working run wins. For the newest run of a task, the
 * task's own outcome wins once it has ended (the checks after the agent can still fail a run the agent finished, and a
 * run the app restarted in the middle of never updated its mark).
 *
 * @param mark - The run's mark.
 * @param live - `approval`: an approval card waits in its conversation; `task`: its task's status (newest run only).
 * @returns The state to group it by.
 */
export function runState(mark: Pick<RunMark, "status">, live: { approval?: boolean; task?: InboxStatus }): RunState {
  const t = live.task;
  if (mark.status === "working" && (live.approval || t === "needs-approval")) return "approval";
  if (t === "done") return "done";
  if (t && ["failed", "partial", "declined", "skipped", "deferred-quota"].includes(t)) return "failed";
  // Back in the queue after this run (a retry waits): this run did not finish the task.
  if (t === "waiting" && mark.status === "working") return "failed";
  return mark.status;
}
