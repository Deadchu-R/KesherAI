/**
 * Agent runs (RESEARCH_LOG "Where agent task runs live", 29.11): a task-inbox run (OpenCode Go, the free models,
 * GhostCLI) stays a conversation under the hood, so its transcript, tools and "continue" keep working, but it carries a
 * `run` mark. The chat list leaves marked conversations out; the Runs page (#/runs) lists them instead, grouped by
 * state, and "Continue as a chat" takes the mark off so the conversation joins the chat list.
 *
 * Pure (no I/O): the types the server and the interface share, and the rules for a run's state.
 */
import type { InboxStatus, InboxTaskView } from "./task-inbox.js";
import { describeStep, estimateTaskSteps, type StepEstimateInput, type StepNote } from "./task-steps.js";
import { latestTodo, todoProgress } from "./todo-list.js";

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
  /** When the raw step log (the chat's `events`) of this archived run was deleted; the summary and messages stay. */
  logDeletedAt?: number;
}

/** A finished run is archived once it ended this many days ago. */
export const RUN_ARCHIVE_DAYS = 30;

/** The raw step log of an archived run is deleted this many days after it was archived. */
export const RUN_LOG_DAYS = 7;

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
  /** The agent's own step list in the run (its newest `todo` list): done and total steps, the one in progress. Newest run of a task only. */
  steps?: RunSteps;
  /** Why the newest run of its task did not succeed and on whose side (task-failure.ts), when known. */
  failure?: import("./task-failure.js").TaskFailure;
  updatedAt: string;
}

/** One line of a run's read-only transcript (GET /api/runs/:id/transcript). */
export interface RunLine {
  role: "user" | "assistant" | "tool" | "error";
  text: string;
}

/** Compact session details returned alongside a run's transcript. */
export interface RunActivity {
  approvals: Extract<import("./agent.js").AgentEvent, { type: "approval_request" }>[];
  changes: { path: string; added: number; removed: number }[];
  current?: string;
  receipt: boolean;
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

/** A run's step list, counted: what the task inbox's steps meter shows (the chat's TodoCard counts the same list). */
export interface RunSteps {
  done: number;
  total: number;
  /** The step in progress (its active form, "Writing the tests"), cut to {@link RUN_STEP_TEXT_MAX} characters. */
  current?: string;
}

/** The longest step text a run view carries. */
export const RUN_STEP_TEXT_MAX = 120;

/**
 * Counts a run's step list from its conversation's events: the agent's newest `todo` list.
 *
 * @param events - The run conversation's events.
 * @returns Done/total and the step in progress, or undefined when the agent wrote no list (or cleared it).
 */
export function runStepsOf(events: readonly { type: string; items?: unknown }[]): RunSteps | undefined {
  const items = latestTodo(events);
  if (!items?.length) return undefined;
  const p = todoProgress(items);
  const current = (p.current?.activeForm || p.current?.title || "").trim().slice(0, RUN_STEP_TEXT_MAX);
  return { done: p.done, total: p.total, ...(current ? { current } : {}) };
}

/** What a task's steps meter shows (TaskInboxPage: the queue row and the task's own page, on the PC and the phone). */
export interface TaskProgress {
  /** Steps done so far. */
  done: number;
  /** All the steps: the agent's own list when it wrote one, otherwise the estimate made when the task was queued. */
  total: number;
  /** True when `total` is the agent's own list; false for the estimate (shown as "~N"). */
  exact: boolean;
  /** The bar's fill, 0-100. An estimate stops at 95 until the task is done (the count can run past it). */
  pct: number;
  /** The step in progress, in words, while the task works. */
  current?: string;
  /** The task works now (running or waiting on an approval): the bar pulses and refreshes. */
  live: boolean;
}

/** The task fields the meter reads (a subset of an inbox task, so the hub page and the PC page share it). */
export type TaskProgressInput = StepEstimateInput & Pick<InboxTaskView, "status" | "steps" | "stepLog">;

/**
 * A task's steps meter: the agent's own step list from its newest run when there is one (exact), otherwise the count
 * of tool steps against the estimate made when it was queued. Pure, so it is tested without a page.
 *
 * @param t - The task.
 * @param run - Its newest run (absent for a task that has none, such as Antigravity or Claude Code).
 * @param he - Hebrew words for the step in progress.
 * @returns The meter, or undefined for a task that will not run (skipped or declined).
 */
export function taskProgress(t: TaskProgressInput, run: Pick<RunView, "steps"> | undefined, he: boolean): TaskProgress | undefined {
  if (t.status === "skipped" || t.status === "declined") return undefined;
  const live = t.status === "running" || t.status === "needs-approval";
  const last = t.stepLog?.at(-1);
  const lastText = live && last ? describeStep(last, he) : undefined;
  const own = run?.steps;
  if (own && own.total > 0) {
    const done = Math.min(own.done, own.total);
    const current = live ? own.current || lastText : undefined;
    return { done, total: own.total, exact: true, pct: Math.round((done / own.total) * 100), ...(current ? { current } : {}), live };
  }
  const total = estimateTaskSteps(t);
  const ran = t.steps ?? 0;
  // Done without a list of its own: the steps it took are the whole count (0 when none were logged).
  if (t.status === "done") return { done: ran, total: ran, exact: true, pct: 100, live: false };
  const pct = ran > 0 ? Math.min(95, Math.round((ran / total) * 100)) : 0;
  return { done: ran, total, exact: false, pct, ...(lastText ? { current: lastText } : {}), live };
}

/** One row of the Runs list: a task's newest run, with its earlier attempts (other models, retries) nested inside. */
export interface RunGroup {
  /** The newest run of the task (or a run with no task, alone). It sets the row's state and the section it is in. */
  head: RunView;
  /** The task's earlier runs, newest first (empty for a task with one run). */
  attempts: RunView[];
}

/**
 * Groups the Runs list by task: every run of one task becomes one row (the newest run) with the others as its
 * attempts. A run with no task stays alone.
 *
 * @param runs - The runs, newest first (as GET /api/runs answers).
 * @returns The rows in the order of their newest runs.
 */
export function groupRunsByTask(runs: readonly RunView[]): RunGroup[] {
  const byTask = new Map<string, RunGroup>();
  const out: RunGroup[] = [];
  for (const r of runs) {
    const g = r.taskId ? byTask.get(r.taskId) : undefined;
    if (g) {
      g.attempts.push(r);
      continue;
    }
    const fresh: RunGroup = { head: r, attempts: [] };
    if (r.taskId) byTask.set(r.taskId, fresh);
    out.push(fresh);
  }
  return out;
}

type RunObj = Record<string, unknown>;
const runObj = (v: unknown): v is RunObj => typeof v === "object" && v !== null && !Array.isArray(v);
const runStr = (v: unknown, d = ""): string => (typeof v === "string" ? v : d);
const runNum = (v: unknown, d = 0): number => (typeof v === "number" && Number.isFinite(v) ? v : d);

/**
 * The runs list (`GET /api/runs`) as the Runs page and the task inbox read it, made safe (2026-12-07 crash audit): a
 * busy server, an older PC or the relay may send a run without its model, with `null` fields or a state this copy does
 * not know. Rows without an id are dropped; an unknown state reads as "failed" (shown, never a crash); the optional
 * parts are kept only when they have what is read.
 *
 * @param x - The answer as it came.
 * @returns The runs, each in the shape {@link RunView} promises (an empty list when it was not a list).
 */
export function safeRunViews(x: unknown): RunView[] {
  if (!Array.isArray(x)) return [];
  const out: RunView[] = [];
  for (const r of x) {
    if (!runObj(r) || typeof r.id !== "string" || !r.id) continue;
    const step = r.lastStep;
    const steps = r.steps;
    out.push({
      id: r.id,
      conversationId: runStr(r.conversationId),
      title: runStr(r.title).trim() ? runStr(r.title) : r.id,
      executor: runStr(r.executor, "agent"),
      model: runStr(r.model),
      ...(typeof r.taskId === "string" && r.taskId ? { taskId: r.taskId } : {}),
      ...(typeof r.branch === "string" && r.branch ? { branch: r.branch } : {}),
      state: RUN_STATES.includes(r.state as RunState) ? (r.state as RunState) : "failed",
      startedAt: runNum(r.startedAt),
      ...(typeof r.endedAt === "number" && Number.isFinite(r.endedAt) ? { endedAt: r.endedAt } : {}),
      ...(runObj(step) && typeof step.tool === "string" && step.tool ? { lastStep: safeStep(step, step.tool) } : {}),
      ...(runObj(steps) ? { steps: { done: runNum(steps.done), total: runNum(steps.total), ...(typeof steps.current === "string" ? { current: steps.current } : {}) } } : {}),
      ...(runObj(r.failure) ? { failure: r.failure as unknown as NonNullable<RunView["failure"]> } : {}),
      updatedAt: runStr(r.updatedAt),
    });
  }
  return out;
}

/** A run's last step with only the parts describeStep reads, each of its type. */
function safeStep(s: RunObj, tool: string): StepNote {
  const fail = runObj(s.fail) && typeof s.fail.side === "string" && typeof s.fail.code === "string" ? { fail: s.fail as unknown as NonNullable<StepNote["fail"]> } : {};
  return { tool, at: runNum(s.at), ...(typeof s.target === "string" ? { target: s.target } : {}), ...(s.error === true ? { error: true } : {}), ...(typeof s.reason === "string" ? { reason: s.reason } : {}), ...fail };
}

const LINE_ROLES: readonly RunLine["role"][] = ["user", "assistant", "tool", "error"];

/**
 * A run's transcript lines (`GET /api/runs/:id/transcript`), made safe: lines without text are dropped and an unknown
 * role reads as the agent's.
 *
 * @param x - The `lines` field as it came.
 * @returns The lines.
 */
export function safeRunLines(x: unknown): RunLine[] {
  if (!Array.isArray(x)) return [];
  return x.filter(runObj).flatMap((l): RunLine[] => (typeof l.text === "string" ? [{ role: LINE_ROLES.includes(l.role as RunLine["role"]) ? (l.role as RunLine["role"]) : "assistant", text: l.text }] : []));
}
