import type { AgentPromptItem, ChatCodeView, ClaudeState, CodeSubmission, CodexState, DispatchLogRow, DispatchRanking, DispatchStat, FailureSummary, InboxApprovalAsk, InboxRunAsk, InboxState, InboxTaskView, LeaseEvent, LimitStatusRow, OpenWorkItem, StepRule, TaskCategory, TaskReview } from "@kesher/shared";
import type { ChatCodeCheck, ChatCodeFields } from "./chat-code-view.js";
import type { CodexRunEnd } from "./codex-exec.js";
import type { DispatchMeasure } from "./dispatch-ask.js";
import type { UsageEntry, UsageDay, UsageQuery } from "./usage-log.js";
import type { CleanupResult, RecoverResult } from "./worktree-cleanup.js";

/**
 * The task runner as the rest of the app sees it (TR1 of "Task runner into kesherd", docs/WORK_PARTS.md): routes, the
 * server and the services name {@link TaskEngine}, never the class behind it, so another engine can stand in for it.
 * Today's engine is {@link import("./inbox-runner.js").TaskInbox}.
 */

/** What a message ask shows: the agent's task in a few words, the message, and where it runs. */
export interface MessageAskInfo {
  title: string;
  text: string;
  /** The project or copy it runs in (a name, never a full path). */
  where: string;
}

/** Starting, stopping, syncing and telling of changes. */
export interface TaskLifecycle {
  /** Starts fetching every few minutes while the inbox is on (Settings); call again after a settings change. */
  start(): void;
  /** Stops fetching (Off is the kill switch: it also stops a run). */
  stopAll(): Promise<void>;
  /**
   * Fetches the inbox branch, adds new tasks to the queue (and the board), follows self-work's board items, and
   * writes results that were not written yet. Only reads `tasks/*.md` through git (nothing is checked out from it).
   *
   * @param opts.fresh - Roee's "Refresh now" tap: Antigravity's quota is read again if the last reading (or try) is
   *   older than `AG_QUOTA_FRESH_MS`, instead of waiting the usual `AG_QUOTA_MS`.
   */
  sync(opts?: {
    fresh?: boolean;
  }): Promise<void>;
  /**
   * Calls back after every change of the queue (the hub's live agent activity watches it).
   *
   * @param cb - The callback (must not throw).
   * @returns A function that stops it.
   */
  onChange(cb: () => void): () => void;
  /** Commits the writes that still wait for others (the app is closing). */
  flushCommits(): Promise<void>;
  /**
   * Lets the duplicate guard see the Designs tab's proposals: a screen whose proposal waits for review gets no new
   * design task (design-auto.ts findOpenDesignProposal).
   *
   * @param list - Reads the proposals (a failed read counts as none).
   */
  useDesignProposals(list: () => Promise<ReadonlyArray<{
    id: string;
    screen: string;
    state: string;
  }>>): void;
}

/** What the screens, tools and reports read. */
export interface TaskReads {
  /**
   * The queue and its state for the page.
   *
   * @param here - The request comes from this computer itself (Run works only then).
   * @param tzOffsetMinutes - The viewer's timezone offset (minutes west of UTC), for the relay report's hour bands.
   */
  state(here: boolean, tzOffsetMinutes?: number): Promise<InboxState>;
  /** The tasks as they are now, oldest first, without their diffs; each waiting one with its place in its line. */
  list(): Promise<InboxTaskView[]>;
  /** One task with its diff. */
  task(id: string): Promise<InboxTaskView>;
  /**
   * The task running now, for the "Continue what was running" record written on shutdown (after the start it is
   * marked failed, and runs again only on the user's Run).
   *
   * @returns Its id and title, or undefined when none runs.
   */
  runningTask(): {
    id: string;
    title: string;
  } | undefined;
  /** The project folder the inbox is set to, when it has one (the research reader's default target). */
  repoFolder(): string | undefined;
  /** Whether a game or another heavy job holds this PC now (the self-work watchdog waits then). */
  busyNow(): Promise<boolean>;
  /**
   * The review pane of a task (task-review.ts): its changed files and the diff of its branch against its base.
   *
   * @param id - The task.
   * @param openPr - The number of its open pull request, when the caller knows one.
   */
  review(id: string, openPr?: number): Promise<TaskReview>;
  /**
   * The "Why tasks fail" panel's data: failures of the last `days` days by side, by code and per executor, for
   * GET /api/task-inbox/failures.
   *
   * @param days - The window in days (7 or 30).
   */
  failures(days: number): Promise<FailureSummary>;
  /** The usage log for the API (empty when none is set). */
  usageLog(q: UsageQuery): Promise<{
    entries: UsageEntry[];
    totals: UsageDay[];
  }>;
  /** The remembered limits as rows for the page, the chat tool and the connector (ended ones dropped). */
  limitsView(): LimitStatusRow[];
  /**
   * Where the work of executors that are out of quota went: one entry per task moved off it that has not ended
   * (for the hub's Quotas page).
   *
   * @returns The moves, newest first, at most 40.
   */
  quotaMoves(): Promise<Array<{
    from: InboxTaskView["runBy"];
    to: InboxTaskView["runBy"];
  }>>;
  /** The names of the models the pickers offer (see {@link InboxState.models}), for the hub page. */
  modelNames(): string[];
  /**
   * Claude's work list (`docs/WORK_LIST.md` on `main` of the inbox's project), for "Tasks on all your devices"
   * (work-list-sync.ts). Fetches only `main` into its remote-tracking ref and reads the file through git (nothing is
   * checked out).
   *
   * @returns The file's text, or undefined when there is no project, the fetch failed or the file is missing or over `DOC_MAX_BYTES`.
   */
  workList(): Promise<string | undefined>;
  /**
   * Some of the project's docs from `main` (one fetch, then each read through git): the lead chat's context pack takes
   * `HANDOFF.md` and `WORK_LIST.md`. Only the names asked for under `docs/` are read, never a path from outside.
   *
   * @param names - File names under `docs/` (letters, digits, `_`, `-`, `.md`).
   * @returns The text of each file that exists and is under `DOC_MAX_BYTES`.
   */
  docFiles(names: readonly string[]): Promise<Record<string, string>>;
  /** The work list's open items for the whole-category estimate (read in the background, at most every 10 minutes). */
  readonly workItems: {
    now: () => OpenWorkItem[];
    fresh: () => Promise<OpenWorkItem[]>;
  };
  /** The research backlog for the hub and the phone: counts by executor, and the lead tasks waiting for a decision. */
  researchBacklog(): {
    byWho: Record<string, number>;
    lead: Array<{
      key: string;
      title: string;
      source: string;
    }>;
    made: number;
  };
  /** Antigravity's quota for the hub's cards: the summary of the last reading, when it is under an hour old. */
  agQuotaSummary(): {
    left: number;
    resetAt?: number;
  } | undefined;
  /** The run-results summary per (executor, model, task class), for GET /api/task-inbox/dispatch/stats (none without a store). */
  dispatchStats(): Promise<DispatchStat[]>;
  /**
   * The dispatcher's preview for one task (D2; the same scoring D4 uses for "auto" tasks and the order): the executors it may go to,
   * best first, with a reason each, and those a hard rule leaves out.
   *
   * @param id - The task's id.
   */
  dispatchPreview(id: string): Promise<DispatchRanking>;
  /**
   * Measures a small CPU model as the dispatcher's helper (POST /api/task-inbox/dispatch/measure): 10 fixed sample
   * tasks through it. Refused while the PC is busy, since it would take the game's processor.
   *
   * @param model - A GGUF file name in the models folder.
   * @returns Time per pick (p50/p95), peak memory, how many answers parsed.
   */
  dispatchMeasure(model: string): Promise<DispatchMeasure>;
  /** The newest decision-log rows, newest first (GET /api/task-inbox/dispatch/log; none without a log). */
  dispatchLogRows(limit?: number): Promise<DispatchLogRow[]>;
}

/** Making and changing tasks. */
export interface TaskChanges {
  /**
   * A task the user writes in the app ("+ Task", also from the phone): added to the queue and written to the inbox
   * branch so Claude sees it too.
   *
   * @param input - Title, goal and the rest; paths and limits default to Settings. `extraPaths`: more folders the task
   *   may change, only `integrations/<engine>/<folder>/**` (an engine plugin's AI-converted copy, engine-support.ts). `maxFiles`: 1–60 (default 15).
   *   `paths`: the task's own allowed paths (the Claude connector's `kesher_add_code`), instead of Settings' list; each must be a plain relative path
   *   inside Settings' allowed paths, or the task is refused.
   */
  add(input: {
    title: string;
    goal: string;
    executor?: string;
    risk?: string;
    check?: string;
    acceptance?: string;
    extraPaths?: string[];
    paths?: string[];
    maxFiles?: number;
    size?: string;
    kind?: string;
    source?: string;
    priority?: string;
    category?: string;
    held?: boolean;
    quiet?: boolean;
  }): Promise<InboxTaskView>;
  /**
   * Adds the tasks of one saved research report as runnable inbox work (Roee, 30.11: every research turns into tasks).
   * Each is checked like a task file, routed by its explicit executor (local → the task board for self-work; Antigravity
   * → waits, and starts only on the owner's Run tap; auto research → free Gemini or GhostCLI; never Claude), and all are
   * written to the inbox branch in one commit. One notification for the set, not an ask per task.
   *
   * @param items - The tasks (research-status.ts `researchQueuePlan`).
   * @param source - The saved report's path (`docs/research/<file>.md`), kept as each task's source.
   * @returns The new tasks, in order (a task the checks refuse is left out).
   */
  addResearchTasks(items: ReadonlyArray<{
    title: string;
    goal: string;
    check: string;
    size: "S" | "M" | "L";
    kind: "code" | "research";
    executor: "local" | "antigravity" | "auto";
  }>, source?: string, category?: TaskCategory): Promise<InboxTaskView[]>;
  /**
   * Records a research that already happened outside the inbox (the Gemini research reader, gemini-reader.ts) as a done
   * "research" item, so Claude sees it through `kesher_tasks` without reading files. It is never queued, routed, put on
   * the board or written to the inbox branch (nothing runs, nothing leaves this computer).
   *
   * @param input - The title, a short summary (the card's report) and the saved file's path (`source`).
   * @returns The new done task.
   */
  recordResearch(input: {
    title: string;
    summary: string;
    source?: string;
  }): Promise<InboxTaskView>;
  /**
   * Removes the done research items {@link recordResearch} made for these saved files (the Gemini reader's one-time
   * clean-ups). Only its own items: executor "gemini", kind "research", and a matching source (or, without one, the file
   * its summary names).
   *
   * @param sources - The saved files' paths, as given to recordResearch.
   * @returns How many items were removed.
   */
  dropResearch(sources: readonly string[]): Promise<number>;
  /**
   * A task from the Kesher Cloud hub that targets Antigravity: prepared in the queue (linked to its board item, whose
   * result goes back to the hub), and it waits for Run on the PC like every Antigravity task. The phone may see it,
   * never start it.
   *
   * @param t - The hub's task (its spec is data).
   * @param boardId - The board item hub-client.ts made for it.
   */
  fromHub(t: {
    taskId: string;
    title: string;
    spec: string;
  }, boardId: string | undefined): Promise<void>;
  /**
   * A task another of the user's devices wrote to Google Drive (tasks-sync.ts): checked like a task file and queued
   * once (an id already in the queue is left alone), marked as from `device`. Nothing the PC runs by itself may take
   * it (security scan 167: anyone holding the Drive app-folder token could write one): it goes to Antigravity, which
   * waits for the user's Run on the PC or the phone, or, when Claude was asked, stays for Claude (the PC never runs
   * those). Self-work (the local model) never takes it by itself.
   *
   * @param t - The queue id (made by tasks sync), title, goal and the executor the device asked for (data only).
   * @returns Whether it was added.
   */
  fromDrive(t: {
    id: string;
    title: string;
    goal: string;
    executor: string;
  }): Promise<boolean>;
  /**
   * The autonomy loop's CI fix (autonomy.ts): a finished task whose pull request failed CI goes back once to the
   * executor that did it, continuing from its own branch (renamed `-partial` so resumeRef picks it up), with the
   * failing log excerpt at the top of its prompt.
   *
   * @param id - The task (done and pushed).
   * @param note - The failing log excerpt, already through the leak guard (cut to 4000 characters here).
   * @returns The task, waiting or queued again.
   */
  ciFix(id: string, note: string): Promise<InboxTaskView>;
  /**
   * Puts a task that vanished from the inbox back as a new one with the same words (the night self-check).
   *
   * @param t - The task as it was last seen.
   */
  restoreTask(t: InboxTaskView): Promise<void>;
  /**
   * Releases a held task: it takes its executor's usual waiting state (and runs as any new task would).
   *
   * @param id - The task.
   */
  release(id: string): Promise<InboxTaskView>;
  /**
   * Skips a waiting task (its board item is blocked with why).
   *
   * @param id - The task.
   * @param note - What the task shows (default: skipped by the user; a replaced task names its replacement).
   */
  skip(id: string, note?: string): Promise<InboxTaskView>;
  /**
   * Takes a skipped task back to waiting (the task chat's Undo of a skip). Only a task that was skipped, not one that
   * ended some other way.
   *
   * @param id - The task.
   */
  unskip(id: string): Promise<InboxTaskView>;
  /**
   * Marks a task "already built": the feature it asks for is found in the code, so it ends as done (counted with the
   * done tasks, not the failed ones) without a run. A waiting, queued, failed, partial or deferred task can be marked;
   * a running one must be stopped first, and a done, declined or skipped one has already ended. Its board item (if
   * any) is closed as done too.
   *
   * @param id - The inbox id.
   * @param note - Optional: the commit or file that shows it is built (cleaned, one short line).
   * @returns The task as it is now.
   * @throws 409 when it runs or has already ended.
   */
  markBuilt(id: string, note?: string): Promise<InboxTaskView>;
  /**
   * The owner's answer in the review pane. The caller (the route) has already checked who asks and, for an open pull
   * request, merged or closed it; this changes the task:
   * - `approved`: marked approved (the work stays done);
   * - `rejected`: the task is declined and its branch is kept for 14 days (REVIEW_LIMITS.keepDays) (nothing deleted here);
   * - `changes`: the note becomes the start of its next prompt and the task goes back to the executor that did it, once
   *   more, continuing from its own branch.
   *
   * @param id - The task (done, or partial for reject and changes).
   * @param decision - The answer.
   * @param by - Who answered: this computer or a paired phone's id.
   * @param o.note - For `changes`: what to change (required, cleaned here).
   * @param o.prNumber - The pull request that was merged or closed.
   */
  reviewDecide(id: string, decision: "approved" | "rejected" | "changes", by: string, o?: {
    note?: unknown;
    prNumber?: number;
  }): Promise<InboxTaskView>;
  /**
   * Sets a task's place weight in the dispatcher's order ("move to the top" = high) and puts the order right again.
   *
   * @param id - The task.
   * @param priority - `high`, `low` or `normal` (normal removes the weight).
   */
  setPriority(id: string, priority: "high" | "normal" | "low"): Promise<InboxTaskView>;
  /**
   * Sets a task's category by hand (kept: the guess never overrides it) and puts the order right again.
   *
   * @param id - The task.
   * @param category - A category id, or "" to go back to the guess from its words.
   */
  setCategory(id: string, category: string): Promise<InboxTaskView>;
  /**
   * The owner changes which files a code task may change. Only between runs (never one that is going, so a run is
   * never widened), and only inside the allowed paths of the settings; the forbidden paths stay as they are.
   *
   * @param id - The task.
   * @param paths - 1 to 20 plain relative paths or globs.
   */
  setAllowedPaths(id: string, paths: unknown): Promise<InboxTaskView>;
  /**
   * "Only this executor" (Roee, 28.11): on, the quota failover never moves the task (the user chose to wait for its
   * executor); off, the executor is a preference and the task moves when it has no quota. Off also lets the next
   * failover pass look at it at once.
   *
   * @param id - The task.
   * @param on - Whether the task stays with its executor.
   */
  setOnlyThis(id: string, on: boolean): Promise<InboxTaskView>;
  /**
   * Picks the model a task runs on ("Who does it" → model, on the PC, the phone or the hub page). Empty: the default
   * for its kind. Only a model Antigravity lists as available (or a known name before it was asked once).
   *
   * @param id - The task (waiting, queued or ended; a running task keeps its model).
   * @param model - A model's name or id from {@link InboxState.models}, or "" for the default.
   * @returns The task.
   */
  setModel(id: string, model: string): Promise<InboxTaskView>;
  /**
   * Works out every task's sensitivity again (the chat card's "Check again"; useful after the word list changed). Only
   * the stored label changes: no task is moved or restarted.
   *
   * @returns How many tasks changed, and the totals now.
   */
  recheckSensitivity(): Promise<{
    changed: number;
    sensitive: number;
    clean: number;
  }>;
}

/** Starting, stopping and moving runs, and the executors behind them. */
export interface TaskRuns {
  /**
   * Runs an Antigravity task, only from the user's own action: a press of Run on this computer, or a "Run" answer to
   * the PC's ask (see {@link answerRun}); one at a time, within the daily cap and the quota (a game or a busy PC doesn't hold it back: it runs in the cloud).
   * Returns at once; the run goes on in the background.
   *
   * @param id - The task.
   * @param how - `here`: the press came from this computer itself; `approvedBy`: the verified device that answered the ask.
   */
  run(id: string, how: {
    here: boolean;
  } | {
    approvedBy: string;
    byItself?: boolean;
  }): Promise<InboxTaskView>;
  /** Stops a running task: the agent's turn is cancelled, the work so far is kept as a `-partial` branch. */
  stop(id: string): Promise<boolean>;
  /**
   * Asks again "Run this task in Antigravity?" (the earlier ask expired or was answered "Not now").
   *
   * @param id - The task.
   * @returns The task with its new ask.
   */
  askRun(id: string): Promise<InboxTaskView>;
  /**
   * Hands a task to another executor ("Who does it", and the quota card's "move to the local model" / "give back to
   * Claude"): it goes back in the queue for the new one, and its board item is opened again for it. A running task is
   * refused (the caller asks the user, then stops it first); a finished one only with `again` (the user said yes).
   *
   * @param id - The task.
   * @param to - The local model (self-work, through the board), Claude's Opus agent, or Antigravity (waits for Run).
   * @param o.again - Run a finished task again with the new executor (the user confirmed).
   */
  reassign(id: string, to: "local" | "opus" | "antigravity" | "gemini" | "opencode" | "ghostcli" | "gemini-code" | "claude" | "codex", o?: {
    again?: boolean;
  }): Promise<InboxTaskView>;
  /**
   * Hands a task to a chat's sub-agent: it ends here as skipped, with where it went. A start like any other: the task is
   * written as moving under the queue file's lock before the chat is opened, so two presses (or two writers) open one
   * chat, and a chat that did not open leaves the task as it was.
   *
   * @param id - The task.
   * @param who - Who it goes to, in a few words ("a tester agent").
   * @param open - Opens the chat and starts the work; returns the chat's title.
   * @returns The chat's title.
   * @throws 409 when it runs or changed meanwhile; what `open` throws.
   */
  handToChat(id: string, who: string, open: () => Promise<string>): Promise<string>;
  /**
   * Whether an executor can take this task now (the failover's room: on, under its cap, not out of quota).
   *
   * @param id - The task.
   * @param to - The executor.
   */
  executorOpen(id: string, to: InboxTaskView["runBy"]): boolean | Promise<boolean>;
  /**
   * "Add to queue": puts a task in its executor's line (Antigravity or the local model). The tap is the user's own
   * start for it: when the executor's slot is free (and no heavy job runs) it starts at once, and otherwise the next
   * one starts by itself when the slot frees, or the PC asks "Next in line - Start?" when that executor's
   * "ask before the next task" setting is on.
   *
   * @param id - The task (waiting, failed, partial or deferred).
   * @param by - Who tapped, as verified by the caller (this computer or a paired device).
   * @returns The task with its note and place.
   */
  queueAdd(id: string, by: string): Promise<InboxTaskView>;
  /**
   * Takes a task out of its line (it waits for Run again).
   *
   * @param id - The task.
   * @returns The task.
   */
  queueRemove(id: string): Promise<InboxTaskView>;
  /** How many tasks wait for the local model (self-work takes them from the board). */
  localQueuedCount(): Promise<number>;
  /**
   * Hands the tasks waiting for the local model to the next executor that is ready (OpenCode Go, then GhostCLI; their
   * own safety rules apply), with a note. Used by the self-work watchdog when self-work stays down. A task nobody may
   * take stays where it is.
   *
   * @param why - What went wrong, for the note.
   * @returns How many tasks moved.
   */
  releaseLocalQueue(why: string): Promise<number>;
  /**
   * Frees an executor stuck as busy (the night self-check): a stop entry or run slot (Antigravity, Claude, Codex, OpenCode, Gemini Code, GhostCLI)
   * whose task is no longer running or waiting for an approval, and stayed that way for `ORPHAN_GRACE_MS` over two
   * looks. A running task, one that waits for an approval and anything while a game runs are never touched.
   *
   * @returns One short line per executor freed.
   */
  releaseStuckBusy(): Promise<string[]>;
  /**
   * Moves a task to Claude Code and starts it as Claude's next (the night self-check).
   *
   * @param id - The task.
   */
  startOnClaude(id: string): Promise<void>;
  /**
   * Whether Claude Code is idle: on, nothing of its own running or waiting for an approval, every guard open (the night self-check asks).
   */
  claudeIdle(): Promise<boolean>;
  /**
   * Checks Claude Code's install and login now (Settings › Connections › "Check again").
   *
   * @returns Its state (undefined when this KesherAI has no Claude Code support).
   */
  claudeCheckNow(): Promise<ClaudeState | undefined>;
  /** Puts the quota reading and the Claude runs seen now into the history the cost per agent-hour is measured from. */
  recordClaudeQuota(): Promise<void>;
  /**
   * Checks Codex's install and sign-in now (Settings › Task inbox › Codex › "Check again").
   *
   * @returns Its state (undefined when this KesherAI has no Codex support).
   */
  codexCheckNow(): Promise<CodexState | undefined>;
  /**
   * Whether Codex may answer a quick question now (`/v1/ask` with prefer "codex", Roee 14.12 for the Bootkeh
   * simulations), and the runner. Quick answers never wait for Codex's code task (a separate process) and do not count
   * in its daily task limit; Codex off, its sign-in, its usage limit and today's quick-answer cap
   * (`taskInbox.codex.askCap`) hold them back.
   *
   * @param used - Quick answers Codex gave today (counted by quick-ask.ts).
   * @returns The runner and model, or why not.
   */
  codexQuick(used: number): Promise<{
    ask: (o: { prompt: string; model: string; effort: "low" | "medium" | "high"; signal: AbortSignal }) => Promise<CodexRunEnd>;
    model: string;
    effort: "low" | "medium" | "high";
  } | {
    error: string;
  }>;
  /**
   * Runs the OpenCode Go code tasks by themselves, one at a time: no Run press is needed, because OpenCode Go is the
   * user's own flat-plan API key in KesherAI's own code chat, not an outside agent's account. A task waits with a note
   * while OpenCode Go is off, has no key, is at today's cap or at its plan's limit (after a 429, until the reset).
   *
   * @returns Resolves when no task is left to run now.
   */
  pumpOpencode(): Promise<void>;
  /**
   * Runs the GhostCLI tasks by themselves, up to `ghostcli.parallel` at once (`ghostcliLanes`), beside OpenCode Go's (another service): the same coding
   * agent, its own on/off, daily cap, model order and 429 cooldowns. A task waits with a note while GhostCLI is off, has
   * no key or is at today's cap.
   *
   * @returns Resolves when no task is left to run now.
   */
  pumpGhostcli(): Promise<void>;
  /**
   * Runs the waiting Codex tasks by themselves, up to `codex.parallel` at once (`codexLanes`), each in its own worktree, while nothing holds Codex back (the task keeps the reason
   * as its note). A limit or today's cap lets the quota failover move them on by its usual rules.
   *
   * @returns Resolves when no task is left to start now.
   */
  pumpCodex(): Promise<void>;
  /**
   * The savings finder (usage-log.ts, savings.ts): looks over the last week's log for ways to reach the same result with
   * less quota and writes `suggestion` entries (not twice for the same text). The small model words each in one plain
   * sentence when it is available. Nothing is applied. Runs once a day from the loop and on demand.
   *
   * @returns The new suggestions.
   */
  savingsPass(): Promise<string[]>;
}

/** The questions that wait for the owner, their answers and the saved rules. */
export interface TaskAsks {
  /** The open asks, for the hub (sent to the phone as approval requests). */
  openAsks(): Array<{
    title: string;
    text: string;
    where: string;
    ask: InboxRunAsk;
  }>;
  /**
   * The background steps that wait at a Needs-approval gate now (a task in `needs-approval` with its `pending` ask),
   * for the hub's approval snapshot, so the phone shows them as Approve / Edit / Deny cards. An Always-allow step never
   * waits and a Blocked one is refused before it is asked, so neither is ever listed.
   *
   * @returns One entry per waiting step: the task's id and title, and its ask.
   */
  openSteps(): Array<{
    id: string;
    title: string;
    pending: InboxApprovalAsk;
  }>;
  /**
   * Asks "Run this in Antigravity?" before one message a chat's agent sends to Antigravity (the `@antigravity`
   * sub-agent): the same ask as an inbox task (the PC, the phone in remote, the hub), one ask for one message, 30
   * minutes, never remembered, and a yes counts against the same daily limit.
   *
   * @param info - What the message is, for the card and the phone.
   * @returns The ask, and its answer when it comes ("timeout" after 30 minutes; "deny" when cancelled).
   * @throws When today's limit is reached or the quota ran out (nothing is asked).
   */
  askMessage(info: MessageAskInfo): {
    ask: InboxRunAsk;
    answer: Promise<"allow" | "deny" | "timeout">;
    cancel: () => void;
  };
  /**
   * The answer to a message ask (same verification as {@link answerRun}: the caller passes the verified sender).
   *
   * @returns Whether such an ask was open (it is used up either way).
   */
  answerMessage(requestId: string, decision: "allow" | "deny", by: string): Promise<boolean>;
  /**
   * The answer to an ask, from the user's own tap on the phone (remote, with its paired key, or through the hub,
   * sealed and signed by the paired phone) or on the PC. The ask is used up either way: one yes is one run, and an
   * expired or unknown ask starts nothing.
   *
   * @param requestId - The ask.
   * @param decision - `allow`: Run / Start. `deny`: Not now (for a "Next in line" ask the same as `skip`). `skip`: leave
   *   this one and ask about the one after. `clear`: empty the queue (its tasks wait for Run again).
   * @param by - Who answered, as verified by the caller (the paired device's id or name, or "pc").
   * @returns The task, or undefined when no such ask is open.
   */
  answerRun(requestId: string, decision: "allow" | "deny" | "skip" | "clear", by: string): Promise<InboxTaskView | undefined>;
  /**
   * The user's answer to an asked step.
   *
   * @param id - The task.
   * @param requestId - From its `pending`.
   * @param decision - Allow once or deny; `allow-always` / `deny-always` also remember the step's kind (Always-allow or
   *   Blocked tier, see step-tiers.ts) when it has one.
   */
  answer(id: string, requestId: string, decision: "allow" | "deny" | "allow-always" | "deny-always"): Promise<boolean>;
  /**
   * The owner's "Edit" on an asked command step: the edited command is checked by the same policy and tiers (a hard
   * rule or a Blocked kind refuses the edit, and the step stays waiting); when it passes, the agent's step is denied,
   * the log row keeps the edit, and the agent is told to run the edited command instead, which is then allowed once.
   *
   * @param id - The task.
   * @param requestId - From its `pending`.
   * @param raw - The owner's command (one line, see `cleanStepEdit`).
   * @returns `ok`, or why not with an HTTP code (410 no longer waiting, 400 not editable or bad text, 409 refused).
   */
  editStep(id: string, requestId: string, raw: unknown): Promise<{
    ok: true;
  } | {
    ok: false;
    code: number;
    error: string;
  }>;
  /** The owner's remembered tiers for kinds of steps. */
  stepRules(): Promise<StepRule[]>;
  /**
   * Takes a remembered tier back, so that kind of step is asked again.
   *
   * @param key - The rule's key.
   * @returns Whether there was such a rule.
   */
  removeStepRule(key: string): Promise<boolean>;
}

/** Coding tasks done in an outside chat. */
export interface ChatCodeTasks {
  /**
   * The code queue for the outbox (chat-code.ts): the tasks a Gemini chat agent may take, each with the current content of
   * its files on main. Empty while the switch is off, today's cap is reached, the repository is not set or main was never fetched.
   *
   * @param o - `done`: item ids already taken in; `leaks`: the privacy scan of the outbox.
   * @returns The items and the shared rules.
   */
  chatCodeQueue(o: {
    done: readonly string[];
    leaks: (text: string) => boolean;
  }): Promise<{
    codes: AgentPromptItem[];
    ending: string;
  }>;
  /**
   * The hub's lease events of the code queue: a task leased to a chat agent is held for it (its executor shows "Gemini
   * chat", no other executor takes it); a lease that ran out gives it back to the executor it had.
   *
   * @param events - The code queue's events (checked by the caller).
   */
  chatCodeLeases(events: readonly LeaseEvent[]): Promise<void>;
  /**
   * A diff a Gemini chat agent sent (`kesher_submit_code`), after the hub checked its shape: one at a time, it is checked,
   * applied on its own `gem/<task-id>-<slug>` branch from main in the task's own worktree, checked by the task's own checks
   * (lint, typecheck, changed tests) like any executor's work, committed and pushed as that branch. Never merged; nothing
   * touches `main` or the release branch. A diff refused here is offered once more with the exact reason; a second refusal
   * fails the task.
   *
   * @param c - The submission (the task's id, the agent, the diff).
   */
  chatCodeSubmit(c: CodeSubmission): Promise<void>;
  /**
   * The Gemini code lane for Tasks > Gemini code and the chat's `gemini_code_status` tool: the tasks a chat agent holds,
   * took or was refused, the agent letters and when each last asked for a task (chat-code-view.ts).
   *
   * @returns The view.
   */
  chatCodeView(): Promise<ChatCodeView>;
  /**
   * The eligibility of a task about to be added by hand (the same rules as `kesher_next_code`).
   *
   * @param f - The form's fields.
   */
  chatCodeCheck(f: ChatCodeFields): Promise<ChatCodeCheck>;
  /**
   * Adds a small code task for the Gemini chat agents by hand (Tasks > Gemini code). Refused with the reason when a chat
   * agent could not take it; otherwise added like "+ Task" with the executor Gemini code (its free key may take it first).
   *
   * @param f - The form's fields.
   * @returns The new task.
   */
  chatCodeAdd(f: ChatCodeFields): Promise<InboxTaskView>;
  /**
   * "Release": a task reserved for an agent letter goes back to the executor it had, at once (the same as an ended
   * reservation). The hub's own lease for that letter ends by its time.
   *
   * @param id - The task.
   */
  chatCodeRelease(id: string): Promise<void>;
  /**
   * "Offer again": a task a chat agent failed twice (or whose checks failed) is offered to a chat agent once more, with
   * its refusal count cleared.
   *
   * @param id - The task.
   */
  chatCodeReoffer(id: string): Promise<void>;
}

/** The tasks' work folders: free space and cleanup. */
export interface TaskCopies {
  /**
   * Cleans the work folders now to make room (a drive runs low, or a step failed with "No space left"), also while
   * tasks run: only their own folders are left alone. At most once in `SPACE_CLEAN_GAP_MS` unless `force`.
   *
   * @param force - Clean even when a cleanup just ran.
   */
  cleanForSpace(force?: boolean): Promise<void>;
  /** The free space of the work folders' drive and what the cleanups freed since the app started (PC Health). */
  spaceStatus(): Promise<{
    freeBytes?: number;
    freedBytes: number;
    lastBytes?: number;
    lastAt?: string;
    waiting: boolean;
    cleanupPaused?: boolean;
  }>;
  /**
   * Once a day: removes finished worktrees of the project (session-worktrees.ts `sweepWorktrees`: pushed, clean, no task
   * running, over a day old), each logged to the usage log (info).
   *
   * @returns The folders removed.
   */
  sweepWorktreesOnce(): Promise<string[]>;
  /**
   * The chat's worktree cleanup (chat-tools-worktrees.ts): the same rules as the automatic one (merged, empty, exact
   * duplicate), run on request, with a dry run for the preview. A folder an open task or the pool uses is never touched.
   *
   * @param dryRun - Only list what would go.
   */
  cleanupForChat(dryRun: boolean): Promise<CleanupResult>;
  /** The last worktree cleanup that ran, for the chat's preview. */
  lastCleanup(): InboxState["cleanup"];
  /**
   * The chat's worktree recovery: a branch that still exists gets a folder again (worktree-cleanup.ts
   * `recoverWorktree`); a folder an open task or the pool uses is never touched.
   *
   * @param branch - The branch to give a worktree.
   */
  recoverForChat(branch: string): Promise<RecoverResult>;
}

/** Everything the app asks of its task runner. */
export interface TaskEngine extends TaskLifecycle, TaskReads, TaskChanges, TaskRuns, TaskAsks, ChatCodeTasks, TaskCopies {}
