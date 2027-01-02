import { countRestartCut, RESTART_LOOP_NOTE } from "./restart-cuts.js";
import { dataLayout } from "./data-drive.js";
import { findLeftovers } from "./retention.js";
import { cleanStepEdit, STEP_EDIT_MAX, stepRulesOf, tierOfVerdict, withStepRule, type StepRule, designTaskKey, findOpenDesignProposal, findOpenDesignTask, mergeDesignGoal, planDesignDedupe } from "@kesher/shared";
import { createHash, randomBytes } from "node:crypto";
import { AGENT_GIT_IDENTITY } from "@kesher/agent";
import { existsSync } from "node:fs";
import { hostname } from "node:os";
import { copyFile, mkdir, readdir, readFile, rm, writeFile } from "node:fs/promises";
import { basename, dirname, join, resolve } from "node:path";
import { capText, GHOSTCLI_MAX_PARALLEL, FailureWatch, NO_AUTO_ANTIGRAVITY, detectLimit, limitRows, limitSwitchLine, limitUntil, rememberLimit, withLimits, type LimitMemory, leadAlertSettings, DESIGN_TASK_PATH, isDesignTask, planAutoDesign, pruneAutoDesignKeys, failoverBlock, planRescue, rescueAsk, rescueKey, type RescuePlan, pickStaleMove, staleChainOf, staleRunHours, staleMoveLine, RELAY_PIN, relayNeedsProbe, GHOSTCLI_DEFAULTS, ghostcliCompat, type GhostcliSettings, type GhostcliState, GEMINI_CODE_DEFAULTS, GEMINI_CODE_SIZES, type GeminiCodeSettings, type GeminiCodeState, GEMINI_CHAT_DEFAULTS, type GeminiChatSettings, type GeminiChatState, codeTaskId, CODE_RETRY_SUFFIX, type CodeSubmission, type LeaseEvent, type AgentPromptItem, matchModel, isSecurityFile, antigravityQuotaSummary, type AntigravityQuota, defaultFamilyFor, familyOf, isModelUnavailable, type ModelFamily, modelChain, pickableModels, BUSY_RUN_TEXT, INBOX_GIT_MISSING, OPENCODE_DEFAULTS, isFreeOpencodeModel, OPENCODE_PROVIDER, FREE_PROVIDERS, RELAY_PROVIDERS, relayProviderOf, matchRelayModel, safeForRelay, touchesSecurity, taskSensitivity, isTaskSensitivity, type TaskSensitivity, stepNote, relayReport, addRelayHour, allowedRelayBands, decayRelayHours, nextAllowedBand, relayHoursFromLog, type GhostcliHours, type RelayHourBand, type RelayRun, type RelayProbe, freeModelsFor, freeProviderOf, inboxModelAllowed, safeForTrainingProvider, trainingRiskOf, pinnedModel, pinnedReason, isClaudeModelId, type FreeProviderState, opencodeFreeFirst, opencodeFreeModel, opencodeModelFor, opencodeModelOrder, opencodeModelName, type OpencodeSettings, type OpencodeState, type InboxApprovalAsk, type InboxBusy, type InboxRunAsk, type InboxCheck, type InboxModel, type InboxSettings, type InboxState, type InboxStatus, type InboxTaskSpec, type InboxTaskView, CLAUDE_DEFAULTS, pickClaudeModel, claudeQuotaBlock, codexSettingsOf, codexRunChoice, isCodexModel, type CodexSettings, type CodexState, type ClaudeCostMeasure, type ClaudeQuota, type ClaudeSettings, type ClaudeState, cleanFailoverOrder, EXECUTOR_NAMES, STOPS_KEPT, FAILOVER_DEFAULTS, failoverWhy, keepsFailing, pickFailover, type ExecutorRoom, type FailoverSettings, type FailoverTarget, type FailoverTask, buildHandoffNote, handoffPromptHead, serverDropNote, SERVER_DROPS_BEFORE_MOVE, handoffWorth, leftoverSize, pickHandoff, claudeKeeps, partialOnTwo, stoppedExecutors, type HandoffTarget, type InboxHandoff, scoreExecutors, taskClassOf, type DispatchRanking, type DispatchStat, type DispatchHourStat, summarizeHourBand, dispatchConfigOf, orderQueue, lineOrder, lineReason, type LineInput, categoryIsGuessed, categoryOf, categoryRank, classifyCategory, isTaskCategory, type TaskCategory, type DispatchConfig, type DispatchLogRow, type DispatchText, type OrderEntry, type OrderInput, classifyFailure, classifyStepError, isFailureStatus, summarizeFailures, type FailureSummary, RULE_STOP } from "@kesher/shared";
import { antigravityReadingStale, lastAntigravityOkAt } from "@kesher/shared";
import { runningAgents, type AcpAgent, type AcpHandlers, type AcpPermission } from "./acp.js";
import { agyRestartWait, agyStartLine, type AgyRunEnd } from "./agy-start.js";
import { optionFor } from "./acp-chat.js";
import { releaseStaleQuota } from "./quota-release.js";
import { attentionNote, cleanBuiltNote, heldByHours, nextScheduleChange, normalizeSchedule, stuckMinutes, stuckNote, stuckOutcome, stuckStopActive, type StuckStopRecord, WINDOW_NOTE, validCodePath, type ChatCodeSeen, type ChatCodeView, type NotifyCategory } from "@kesher/shared";
import { InboxQueueStore } from "./inbox-queue-store.js";
import { CLAIM_LEASE_MS, ClaimList, claimBlocks, claimItem, partIdOf, sameWork, type ClaimState } from "./claim-list.js";
import { restoredSaved } from "./inbox-saved.js";
import { BATCH_POLL_MS, BatchRunner, cleanBatchSaved, type BatchSaved } from "./batch-runner.js";
import type { BatchProvider } from "@kesher/providers";
import { geminiModelOf, ghostcliModelOrder, sendChecks } from "./inbox-agent-send.js";
import { harmlessExtra, MAX_LEFT_OUT, applyStepRules, checkStepEdit, isEditedStep, stepCommandOf, stepRuleKey, changesVersion, checkPaths, matchesAny, decideStep, isResearchReport, redactReport, scanDiff } from "./inbox-policy.js";
import { isPrivacySkip, readLeaks } from "./privacy-guard.js";
import { fileStoppingTask } from "./pre-read-check.js";
import { mayRunUnattended } from "./agy-unattended.js";
import { codexCheckBlock, type CodexCheck, type CodexEvent, type CodexRunEnd } from "./codex-exec.js";
import type { MessageAskInfo } from "./inbox-engine.js";
export type { MessageAskInfo };
import { buildChatCodeQueue, chatCodeEligible, chatCodeFiles, checkChatDiff, geminiChatRoom } from "./chat-code.js";
import { buildChatCodeView, checkChatCodeFields, type ChatCodeCheck, type ChatCodeFields } from "./chat-code-view.js";
import { DispatchAsk, measureDispatch, type DispatchMeasure } from "./dispatch-ask.js";
import { DispatchLog, DispatchRuns, runRowOf } from "./dispatch-runs.js";
import type { AskJson } from "./tool-router.js";
import type { RunNoteKind } from "./run-notify.js";
import { driveStopped } from "./remove-folder.js";
import { isTryFolder, retireTries, tryFolders } from "./task-tries.js";
import { safeToDrop, settleTask, type Settled } from "./inbox-folder-gone.js";
import { deleteExpiredRejected, deletedBranchLine } from "./rejected-branches.js";
import { cleanupWorktrees, recoverWorktree, type CleanupResult, type RecoverResult, type ListedWorktree } from "./worktree-cleanup.js";
import { followWorktrees } from "./clean-progress.js";
import { folderRegistry } from "./folder-registry.js";
import { createSessionWorktree, dropRebuildable, excludeWorktrees, getWorktreesRoot, dropOutputs, removeWorktree, runBaseCommit, sweepWorktrees, tidyWorktreesRoot, worktreeFolder, worktreesDirs, type Git, type SweptWorktree } from "./session-worktrees.js";
import { isOwnWorktree, type GitText } from "./worktree-guard.js";
import { WorktreePool, worktreePerfLine } from "./worktree-pool.js";
import { heavyGate } from "./heavy-gate.js";
import { localRuns } from "./local-runs.js";
import { UsageLog, baselineOf, overBaseline, type UsageEntry } from "./usage-log.js";
import { findSavings } from "./savings.js";
import { ClaudeCapWatch, type ClaudeEvent, type ClaudeRunEnd } from "./claude-exec.js";
import { limitsFor, parseReview, parseWatchVerdict, reviewPrompt, rescuePrompt, RunGuard, RunWatch, stopNote, watchdogPrompt, type AgentStep, type GuardHooks, type StopReason } from "./agent-watch.js";
import { retryAfterMs } from "./free-cloud.js";
import { failureLine, generateCommand, lintCommand } from "./inbox-repo-checks.js";
import { allowDetected, detectProjectChecks } from "./project-check.js";
import { nextUtcMidnight, type FreeUsage } from "./openrouter-free.js";
import { claudeMayPull, ghostcliFailed, pickClaudePull } from "./claude-pull.js";
import { freedSlotNote, periodicDue, PERIODIC_STANDING, queueStep, standingId, standingPlan, STANDING_TEMPLATE_ID, TaskLines, QUEUE_EXECUTORS, type QueueExecutor } from "./inbox-queue.js";
import { ProgressTicker, progressRef, type ProgressNote } from "./inbox-progress.js";
import { REPORT_INCOMPLETE } from "./deep-research.js";
import { goalFor, nextForExecutor, parseResearchTasks, sameTask, titleKey, type ResearchTask } from "./research-tasks.js";
import { publishResearch } from "./research-publish.js";
import { newReports, scrubReport, syncDue, syncReports } from "./research-sync.js";
import { DRAIN_NOTE } from "./update-drain.js";
import { LOW_SPACE_NOTE } from "./drive-guard.js";
import { NotifyBurst } from "./inbox-burst.js";
import { projectFiles } from "./project-files.js";
import { NO_SEARCH_START } from "./research-search.js";
import { dailySummary, LINE_TARGET, localDay, LOOP_TICK_MS, loopState, standingDue, standingLoopNote, summaryDue, type LoopState } from "./work-loop.js";
import type { TaskBoard } from "./task-board.js";
import { pairReader, type BlobRead, type BlobReader } from "./git-blobs.js";
import { alreadyBuilt, MAX_BUILT_IDS, saysAlreadyBuilt, capTasks, isClosedStatus, parseResultFile, rememberClosed, restorableAge, idTime, RESTORE_PER_LOOK } from "./inbox-closed.js";
import { CommitBatcher } from "./commit-batch.js";
import { idDay, nextTaskId, raiseSeq, type IdSeq } from "./inbox-ids.js";
import { applyDecision, cleanChangeNote, decisionRefusal, readReview } from "./task-review.js";
import { detectCodeFolders, detectMainBranch, taskBaseRef } from "./project-layout.js";
import { runHistory } from "./inbox-history.js";
import { agentPrompt, boardSizeFor, branchFor, checkParts, fileCap, INBOX_DEFAULTS, parseTaskFile, priorityOf, OWNER_HELD, ownerHold, pushInboxHead, pushRef, resultFileText, routeTask, runCheckOf, slugOf, taskFileText, taskSize, validBranchName, validTaskId } from "./task-inbox.js";
import { workItemsCache } from "./one-list-inputs.js";
import { bi, fromEn, fromHe, hebrewOr, oneLanguage } from "./ui-lang.js";

/**
 * The task inbox on the PC (docs/RESEARCH_LOG.md, "A task inbox", plan steps 2, 4 and 6): fetches the `kesher-inbox`
 * branch, puts each new task in the queue and on the shared task board, and runs an Antigravity task **only when the
 * user presses Run on this computer**, one task per press, one prompt per task, never in parallel (Roee's decision and
 * Google's terms for a personal plan; see the 2026-11-19 terms entry). The agent works in its own worktree with no
 * secrets; KesherAI answers its permission requests by the inbox policy, then checks the work itself (paths, secrets
 * and privacy, version fields, the allowed check commands), commits it, and pushes only that `agy/*` branch and the
 * result file on the inbox branch. Local-model tasks go to self-work through the board; Opus tasks stay for Claude.
 */

/**
 * Runs a command: arguments as a list, never through a shell. For {@link TaskInboxDeps.git} the list holds only git's
 * arguments (`["fetch", …]`, without "git"); for {@link TaskInboxDeps.run} the program comes first.
 */
export type RunCmd = (cwd: string, args: string[], timeoutMs?: number) => Promise<{ code: number; out: string }>;

/** The row notes when the table's Antigravity pick went elsewhere: it needs the owner's OK for every run (r-20261220-65). */
export const NO_AUTO_AG_GHOSTCLI = "Runs on GhostCLI: nothing is given to Antigravity by itself (assign it to Antigravity to choose it).";
export const NO_AUTO_AG_CLAUDE = "Goes to Claude Code on the PC: nothing is given to Antigravity by itself, and this task is not safe for GhostCLI (sensitive or private).";
/** What a task kept for Claude's own Opus agent shows: it does not run by itself. */
export const OPUS_WAIT_NOTE = "Waiting for Claude: Claude's own agent takes it (it never runs by itself here).";

/**
 * A notification that asks to Run a task (an ask notification, ask-note.ts): the phone shows the task's title as the
 * question with "▶ Run" and "Not now", both answered through {@link TaskInbox.answerRun} (or answerMessage).
 */
export interface InboxAskNote {
  /** The ask's request id (its buttons answer exactly this ask). */
  requestId: string;
  /** The question line: the task's title. */
  question: string;
  /** When the ask ends (its buttons stop then, or at 15 minutes). */
  until: number;
}

/** What the inbox needs from KesherAI (injected, so it can be tested with a local bare repo and a fake agent). */
export interface TaskInboxDeps {
  /** Settings > Task inbox (already filled with defaults). */
  settings: () => Partial<InboxSettings>;
  /**
   * Whether an update waits for a free moment (update-drain.ts): no new run starts (the running one finishes), and
   * waiting tasks show {@link DRAIN_NOTE}. Absent: never.
   */
  draining?: () => boolean;
  /** Whether the system drive is almost full (drive-guard.ts): no new task starts, waiting ones show {@link LOW_SPACE_NOTE}. Absent: never. */
  lowSpace?: () => boolean;
  /** The free bytes of the drive that holds a folder: checked before a task's work folder is made. Absent: not checked. */
  freeBytes?: (dir: string) => Promise<number | undefined>;
  /** Where the queue is kept (KesherAI's data folder). */
  file: string;
  /** Runs git with these arguments (the program is git itself; the list starts with the git command, e.g. "fetch"). */
  git: RunCmd;
  /** Runs one check command (an argument list), at low priority. */
  run: RunCmd;
  /** The cleanup preview's worktree listing from kesherd (kesherd-worktrees.ts); absent or undefined: git here. */
  worktreeList?: (repo: string, roots: string[]) => Promise<ListedWorktree[] | undefined>;
  /** Whether kesherd may write the queue file too now (`kesherd.enabled`); absent: yes. Off: no lock, no reread. */
  sharedQueue?: () => boolean;
  /** The waiting tasks' line order from kesherd (kesherd-line.ts); absent, or undefined at once while it is off: {@link lineOrder} here. */
  lineOrder?: (tasks: () => LineInput[]) => Promise<string[] | undefined> | undefined;
  /** Reads many files out of git with one process (git-blobs.ts); absent: one pair of git commands per file. */
  blobs?: BlobReader;
  /** Starts the unmodified `agy acp` in the folder (it signs in by itself; no token passes through KesherAI). */
  startAgent: (cwd: string, h: AcpHandlers) => Promise<AcpAgent>;
  board?: TaskBoard;
  /** Tells the user (PC and phone); `path` is where a tap on it goes in the app (default Settings). */
  /** `category`: what kind of note it is for "What reaches the phone" (NOTIFY_CATEGORIES in @kesher/shared). */
  notify: (title: string, body: string, opts?: { path?: string; actions?: Array<{ label: string; path: string }>; ref?: string; kind?: RunNoteKind; ask?: InboxAskNote; phone?: boolean; category?: NotifyCategory }) => void;
  /**
   * The lead chat's channel to Claude (lead-inbox.ts, `kesher_lead_inbox`): a task that failed on most providers goes
   * there by itself with its id and last failure (`failed-on-most-providers`), and a task on Claude Code that the quota
   * guard holds (`task-too-big`). Absent: nothing is sent there.
   */
  forClaude?: (kind: string, text: string) => void;
  /**
   * Asks that ended since the last save (answered on any device, run, expired, withdrawn): their request ids, so their
   * notifications are cleared on the phone and their buttons stop working. Absent: nothing is told.
   */
  asksClosed?: (requestIds: string[]) => void;
  /**
   * The live progress notification of a running task (Antigravity, GhostCLI, OpenCode Go, Codex, Claude Code), to the
   * phone app only (inbox-progress.ts); the same `ref` as the task's started and end notifications, so each one
   * replaces the last. Absent: none.
   */
  progress?: (n: ProgressNote) => void;
  /** Takes a task's progress note off the phone when no end note replaced it (the same id as {@link progress}'s `ref`). */
  progressEnd?: (ref: string) => void;
  /**
   * Whether a game, an editor, the graphics card or the light profile holds the PC. `view`: only to show the state
   * (the page), so a slightly older program list will do (inbox-busy.ts `ProgramsCache`).
   */
  busy: (opts?: { view?: boolean }) => Promise<InboxBusy>;
  /** Whether self-work is not running (the local line then does not wait for board items nobody takes). Absent: assumed running. */
  selfWorkDown?: () => boolean;
  /** The folder where the PC saves Gemini research reports (`gemini-research`); its new reports go to the repository (research-sync.ts). Absent: none. */
  geminiDir?: string;
  /** Antigravity starts a task by itself when agy-unattended.ts allows it (the app: on); absent, every run is a tap. */
  agyByItself?: boolean;
  /** This computer's user name and home folder, which the privacy scan looks for. */
  me?: { username?: string; home?: string };
  /** The Batch API adapter for a provider ("anthropic", "gemini") when its connection has a key (batch-runner.ts); absent: no batches. */
  batchProvider?: (name: string) => BatchProvider | undefined;
  /** The set of tasks a Gemini chat agent may take changed (a lease, a diff taken in or refused): the outbox is published again. */
  chatCodeChanged?: () => void;
  /** Saves a finished research task's report into the research library (the Research page); absent: not saved there. */
  saveReport?: (name: string, text: string) => Promise<unknown>;
  /** Whether a game runs now: "stop what is stuck" never counts that time (the stall clock pauses). */
  gameActive?: () => boolean;
  /** Hears every stop for no progress once (stuck-stops.ts records it, tells the lead channel and, when it waits, the phone). */
  onStuckStop?: (r: StuckStopRecord) => void;
  /** The dispatcher's run-results store (dispatch-runs.ts): one row per ended run. Absent: nothing is recorded. */
  runs?: DispatchRuns;
  /** The dispatcher's decision log (D6, dispatch-runs.ts): one row per "auto" assignment and reorder. Absent: nothing is logged. */
  dispatchLog?: DispatchLog;
  /**
   * The dispatcher's small CPU model (D3, dispatch-ask.ts): the JSON call for a model file with a thread count, and the
   * engine's peak memory. Absent: the setting `dispatch.model` does nothing and the plain scorer decides.
   */
  dispatchModel?: { ask: (model: string, threads: number) => Promise<AskJson | undefined>; peakRssMb: () => Promise<number | undefined> };
  /**
   * Small research tasks with the user's free "gemini" provider (route B; absent: none can run). `ready` says whether
   * that provider is configured; `run` writes the report for a question (deep-research.ts `researchReport`) and throws
   * the provider's own error, so a quota or billing error can be told apart here. `viaModel`: the same research on one
   * chosen model (GhostCLI's research tasks), with the privacy guard on every request and on every page it reads.
   */
  research?: { ready: () => boolean; run: (question: string, signal: AbortSignal) => Promise<string>; viaModel?: (question: string, model: string, signal: AbortSignal) => Promise<string> };
  /**
   * Code tasks on the user's flat OpenCode Go plan (absent: none can run). `ready`: its connection exists and has a key.
   * `models`: the models its connection lists. `run`: one task in a self-work style code chat (auto mode, unattended) in
   * the worktree, on the model; it resolves with the model's last answer, or throws the provider's error (a 429 carries
   * `retryAfterMs` when the answer said how long to wait).
   */
  /** Reads Antigravity's quota on this PC (antigravity-quota.ts); absent in tests. */
  agQuota?: (why?: (step: string) => void) => Promise<AntigravityQuota | undefined>;
  coder?: {
    ready: () => boolean;
    models: () => Promise<string[]>;
    /**
     * The free services after Beam Free (shared `FREE_PROVIDERS`), by connection id: `ready` (connection with a key),
     * its chat `models`, and `usage` (OpenRouter's own count of today's free requests, when it can say).
     */
    free?: Record<string, { ready: () => boolean; refused?: () => boolean; models: () => Promise<string[]>; usage?: () => Promise<FreeUsage | undefined>; probe?: (model: string, signal: AbortSignal) => Promise<string> }>;
    /**
     * `onStep` gets the step count and, when known, the step itself (tool and arguments) for the run guard.
     * `attach` is called once with a function that sends a user message into the running chat (the rescue hint).
     * `paths`: what the task may change; a write tool call outside them is refused when it is made (not at commit time).
     * `run`: the run's mark (who, which task, which branch): its chat is a run, kept out of the chat list (runs.ts).
     */
    run: (o: { worktree: string; title: string; prompt: string; model: string; signal: AbortSignal; onStep: (steps: number, step?: AgentStep) => void; /** Signs of life between steps: a command or a long answer goes on ("busy"), or the model says nothing ("silent"). */ pulse?: (state: "busy" | "silent" | "active") => void; attach?: (send: (text: string) => Promise<void>) => void; paths?: { allowed: readonly string[]; forbidden: readonly string[] }; run?: { executor: string; taskId: string; branch: string }; /** How much the model thinks (unset: its own default). */ thinking?: "low" | "high"; /** When the work in the worktree began (ms): a temporary folder made after it may be removed. */ since?: number }) => Promise<{ text: string }>;
  };
  /**
   * Claude Code on this PC (claude-exec.ts; absent: none can run), signed in with the user's own subscription. `check`:
   * installed and signed in (Claude Code's own `auth status`; the token is never read). `quota`: the last reading of the
   * subscription's limits. `run`: one task headless in the worktree; it resolves with how the run ended (a usage-limit
   * message in `limit`) and rejects only when the program could not start.
   */
  claude?: {
    check: () => Promise<Pick<ClaudeState, "installed" | "version" | "loggedIn" | "account" | "plan">>;
    quota: () => Promise<ClaudeQuota | undefined>;
    /** Records the reading and the task records for the cost per agent-hour (claude-quota-cost.ts). */
    observe?: (quota: ClaudeQuota | undefined, tasks: readonly InboxTaskView[], now: number) => ClaudeCostMeasure;
    run: (o: { worktree: string; prompt: string; model: string; maxTurns?: number; effort?: "low" | "medium" | "high"; commands: readonly string[]; signal: AbortSignal; onEvent: (e: ClaudeEvent) => void; attach: (send: (text: string) => Promise<void>) => void }) => Promise<ClaudeRunEnd>;
  };
  /**
   * OpenAI Codex CLI on this PC (codex-exec.ts; absent: none can run), signed in with the user's ChatGPT plan. `check`:
   * installed and signed in (`codex login status`; the login is never read). `run`: one task headless in the worktree;
   * it resolves with how the run ended (a limit, a sign-in or a server problem told apart) and rejects only when the
   * program could not start.
   */
  codex?: {
    check: () => Promise<CodexCheck>;
    run: (o: { worktree: string; prompt: string; model: string; effort?: "low" | "medium" | "high"; signal: AbortSignal; onEvent: (e: CodexEvent) => void }) => Promise<CodexRunEnd>;
    /** One quick answer (quick-ask.ts, prefer "codex"): read-only in an empty folder, at the given reasoning effort. */
    ask?: (o: { prompt: string; model: string; effort: "low" | "medium" | "high"; signal: AbortSignal }) => Promise<CodexRunEnd>;
  };
  /**
   * Second models for the run guard (agent-watch.ts). `ask`: a model other than the agent's, for one rescue hint and the
   * end review: the local chat model when loaded and idle, else an open free provider, never a paid one; `canTrain`
   * false means a service that may train on prompts must not get it. `look`: the small local router model for the
   * watchdog (undefined when it is not available). Absent: no rescue, no review, no watchdog (the hard rules stay).
   */
  helpers?: {
    ask: (o: { system: string; prompt: string; signal: AbortSignal; canTrain: boolean }) => Promise<{ text: string; model: string } | undefined>;
    look: (o: { system: string; prompt: string; signal: AbortSignal }) => Promise<string | undefined>;
  };
  /** The usage log (usage-log.ts): what every run used and every warning of the guard. Absent: nothing is logged. */
  usage?: UsageLog;
  /** How often the guard looks at a run (default 30 s) and how often the watchdog asks (default 3 min); tests make them short. */
  watchEveryMs?: number;
  lookEveryMs?: number;
  /** The pause after a start whose queue file write failed (default 15 s). */
  claimRetryMs?: number;
  now?: () => number;
  /** The heavy job that runs now (default: the app's heavy-job gate); a queued task waits while there is one. */
  heavy?: () => string | undefined;
  /** How long an asked step waits before it is denied (default 30 minutes). */
  approvalMs?: number;
  /** How long after the first new task the "new task" pushes are collected into one digest (absent or 0: each goes at once). */
  burstMs?: number;
  /** The least time between two such pushes (default 15 minutes). */
  burstGapMs?: number;
  /**
   * How long after the last write to the inbox branch its commit goes out, so one add, commit, pull and push carry
   * them all (a trailing debounce; default 0: each write is committed at once, before its caller goes on).
   */
  commitBatchMs?: number;
  /** The longest a write waits for its commit while more keep coming (default 5 minutes). */
  commitBatchMaxMs?: number;
}

/** The commit author for everything the inbox commits (never the user's own name or email). */
const AUTHOR = ["-c", `user.name=${AGENT_GIT_IDENTITY.GIT_AUTHOR_NAME}`, "-c", `user.email=${AGENT_GIT_IDENTITY.GIT_AUTHOR_EMAIL}`, "-c", "commit.gpgsign=false"];

/** What is kept in the queue file. */
/** kesherd's order of the line, and the line it was asked about. */
interface KesherdLine {
  asked: string;
  ids: string[];
}

interface Saved {
  tasks: InboxTaskView[];
  /** The Batch API's open batches and counters (batch-runner.ts); kept so collecting goes on after a restart. */
  batch?: BatchSaved;
  /** The last worktree cleanup (worktree-cleanup.ts), shown on the page and the phone. */
  cleanup?: NonNullable<InboxState["cleanup"]>;
  /** Gemini reports already sent to the repository (file name to hash) and when the last batch ran (research-sync.ts). */
  geminiSent?: Record<string, string>;
  geminiSyncAt?: number;
  /** The relay's attempts (GhostCLI trial), the last 200. */
  relayLog?: RelayRun[];
  /** The relay's last small "are you there" message (every 15 minutes): it gets tasks only while this answered. */
  relayHealth?: RelayProbe;
  /**
   * The durable per-band results (8 bands of 3 hours, the PC's local day): kept beyond the 200-entry log, every count
   * multiplied by 0.97 once a day (`decayedOn` = the local date of the last decay). Built once from `relayLog`.
   */
  relayHours?: { bands: RelayHourBand[]; decayedOn: string };
  /** Antigravity's quota, last read on this PC (every few minutes). */
  agQuota?: AntigravityQuota;
  /** Why the last reading of Antigravity's quota found nothing (shown on the page, to fix it from there). */
  agQuotaWhy?: string;
  today: { date: string; used: number };
  quota?: InboxState["quota"];
  /** The free Gemini key's limit ran out: no free-Gemini task starts before this (ms since epoch). */
  geminiUntil?: number;
  /** GhostCLI's refusals in a row and its rest, kept over a restart. */
  ghostcliBusy?: { refusals: number; at: number; until: number };
  /** The owner's remembered tiers for kinds of steps (step-tiers.ts); applied only to steps the policy is unsure about. */
  stepRules?: StepRule[];
  /** Usage limits seen mid-run, by provider, each with its reset time (limit-fallback.ts): not tried again before then, kept over a restart. */
  limits?: LimitMemory;
  /** Every web-search backend came back empty (blocked) until this time (ms): research waits, or goes to an agent that searches by itself. */
  searchUntil?: number;
  lastFetch?: number;
  lastError?: string;
  /** The models Antigravity listed in its last session, and when (the per-task picker shows the available ones). */
  models?: InboxModel[];
  modelsAt?: number;
  /** A model family whose quota ran out, and until when (ms): later tasks start on the next model of their chain. */
  familyUntil?: Partial<Record<ModelFamily, number>>;
  /** Families whose `familyUntil` came from Antigravity's own words ("Individual quota reached … Resets in 1h19m"), not a guess. */
  familySure?: Partial<Record<ModelFamily, boolean>>;
  /** OpenCode Go: tasks started today, and the end of its plan's limit after a 429 (ms since epoch). */
  opencode?: { date: string; used: number; modelUntil?: Record<string, number> };
  /** GhostCLI (its own executor since 27.11): tasks started today (UTC) and each model's 429 cooldown end (ms). */
  ghostcli?: { date: string; used: number; modelUntil?: Record<string, number> };
  /** Gemini code (the free Gemini key as a code executor): tasks started today (UTC) and its model's 429 / quota cooldown end (ms). */
  geminiCode?: { date: string; used: number; modelUntil?: Record<string, number> };
  /** Gemini chat (a chat agent of the Gemini connector doing small code tasks): diffs taken in today (UTC). */
  geminiChat?: { date: string; used: number };
  /** The last lease event seen from each Gemini code chat agent (letter), for Tasks > Gemini code. */
  chatAgents?: Record<string, ChatCodeSeen>;
  /** Claude Code: tasks started today (UTC), and the end of a usage limit its CLI reported (ms since epoch). */
  claude?: { date: string; used: number; tokens?: number; cacheRead?: number; until?: number };
  /** Codex: tasks started today (UTC), tokens reported, and the end of a usage limit it reported (ms since epoch). */
  codex?: { date: string; used: number; tokens?: number; until?: number };
  /** Codex's runs for its trial report (the shape of the relay's; per task, failures on Codex's side only), the last 200. */
  codexLog?: RelayRun[];
  /** The free services (shared FREE_PROVIDERS), by connection id: today's requests (UTC; failed ones too), the day's limit when known, and a stop until a time (402, 429 or the limit). */
  free?: Record<string, { date: string; used: number; limit?: number; until?: number }>;
  /** Research → tasks (research-tasks.ts): reports read (path → blob id), tasks not made yet, and the ones made. */
  research?: { seen: Record<string, string>; backlog: ResearchTask[]; made: string[]; at?: number };
  /**
   * Report tasks already made into inbox tasks by {@link TaskInbox.addResearchTasks}, as `<report file>#<title key>`
   * (newest last, at most 3000). Kept apart from the task list, which is capped, so a report never adds a task twice.
   */
  researchMade?: string[];
  /** Ids of closed tasks (newest last, at most 5000): outlives the capped list, so a task dropped from it is never read from the branch as new. */
  closedIds?: string[];
  /** Ids of tasks whose run found the work already built (never restored to the board). */
  builtIds?: string[];
  /** The per-day id counter (inbox-ids.ts): new ids are always above it, so a number is never handed out twice. */
  idSeq?: IdSeq;
  /** The work loop (work-loop.ts): the local day it last offered the standing task and sent the summary, and when. */
  loop?: { standingDay?: string; summaryDay?: string; summaryAt?: number; offer?: string[] };
  /**
   * Design tasks opened by themselves from screen changes (design-auto.ts): `keys` (`<day>|<screen>` → the design
   * task's id, kept a week), `fromTasks` (inbox tasks whose change already opened them, newest last, at most 300, so the
   * same work merged to main later opens nothing again), and the last commit of `main` read (`mainSha`) and when (`at`).
   */
  autoDesign?: { keys: Record<string, string>; fromTasks: string[]; mainSha?: string; at?: number };
}

/** An error with an HTTP status for the route. */
const fail = (msg: string, code: number) => Object.assign(new Error(msg), { code });

/** A held task's note, and why it cannot be run yet. */
const HELD_NOTE = "Held: made from the work list to be estimated; it does not start until you press Release. / מוחזקת: לא תתחיל עד שתלחץ שחרר.";
const HELD_FIRST = "The task is held: release it first. / המשימה מוחזקת: צריך קודם לשחרר אותה.";

/** Statuses a task can be Run from. */
const RUNNABLE = new Set<InboxStatus>(["waiting", "failed", "partial", "deferred-quota"]);

/** A task's item in the claim list; research and design tasks build nothing, so they never take a part. */
function itemOf(t: Pick<InboxTaskView, "id" | "title" | "kind">): string {
  return claimItem(t.id, t.kind === "research" || t.kind === "design" ? "" : t.title);
}

/** What stands in the way of a part. */
interface Taken {
  item: string;
  state: ClaimState;
  by: string;
  branch?: string;
}

/** "Part X is built on branch Y, so …", in Hebrew and English. */
function takenText(t: Taken, thenHe: string, thenEn: string): string {
  const he = t.state === "merged" ? "כבר מוזג" : t.state === "built" ? "כבר נבנה (עוד לא מוזג)" : "נמצא בעבודה";
  const en = t.state === "merged" ? "already merged" : t.state === "built" ? "already built (not merged yet)" : "being built";
  const by = t.by.slice(0, 40);
  const branch = t.branch?.slice(0, 100);
  return `החלק ${t.item} ${he} ${branch ? `בענף ${branch}` : "(לא נרשם ענף)"} אצל ${by}, ${thenHe}. / Part ${t.item} is ${en} ${branch ? `on branch ${branch}` : "(no branch recorded)"} by ${by}, ${thenEn}.`;
}

/** This computer's name in the shared claim list; kesherd's task engine claims under the same one. */
export function claimHolder(queueFile: string): string {
  return `pc-${createHash("sha256").update(`${hostname()}\n${queueFile}`).digest("hex").slice(0, 8)}`;
}

/** A Gemini chat diff's claim: `release` puts the task and today's count back (once; true when it did) until `keep`. */
interface ChatClaim {
  release: () => boolean;
  keep: () => void;
}

/** The note of a task while its chat is being opened ({@link TaskInbox.handToChat}). */
const MOVING_NOTE = "Moving to a chat…";

/** The run in progress. */
interface Active {
  /** The start is still being written to the queue file ({@link TaskInbox} `claim`). */
  claiming?: boolean;
  id: string;
  agent?: AcpAgent;
  why?: "stop" | StopReason;
  /** A rescue hint waiting to be sent as the next prompt (the turn was cancelled to send it). */
  hint?: string;
  /** The last step KesherAI refused (the policy or the missing step ask), to name it when the turn ends "cancelled". */
  refused?: { what: string; rule?: string };
  answer?: (decision: "allow" | "deny" | "timeout") => void;
  /** The hint is the owner's own words (an edited step), sent as it is rather than as a colleague's suggestion. */
  hintFrom?: "owner";
  /** The step waiting for an answer: its policy context and its log row (Edit re-checks with the same context). */
  asked?: { ctx: Parameters<typeof decideStep>[1]; rec: NonNullable<InboxTaskView["decisions"]>[number]; what: string };
  /** The command the owner put in with Edit: the agent's next step with exactly this command is allowed once. */
  edited?: string;
  /** Started from the queue: no "started" notification of its own (the freed-slot one says it). */
  quiet?: boolean;
  done: Promise<void>;
  /** Resolves {@link Active.done}; {@link TaskInbox.releaseStuckBusy} calls it when it frees an orphaned slot. */
  end?: () => void;
}

/**
 * The remote-tracking ref git names as broken in a fetch error ("fatal: bad object refs/remotes/origin/release"), when
 * it is one: such a ref (left by a force-push into a shallow clone, or a cut-off fetch) makes every later fetch fail,
 * even one that asks for another branch. Only `refs/remotes/…` refs are named, since they are a copy that the next
 * fetch makes again; a local branch is never one.
 *
 * @param out - The fetch's output.
 * @returns The ref, or undefined.
 */
export function brokenRemoteRef(out: string): string | undefined {
  const m = /bad object (refs\/remotes\/[\w./-]+)/.exec(out);
  return m && !m[1]!.includes("..") ? m[1] : undefined;
}

/**
 * Runs `git fetch`, and when it fails on a broken remote-tracking ref, deletes that ref and tries again (at most twice:
 * a second broken ref can show once the first is gone). Fetches run without git's automatic housekeeping (a failed
 * `repack` after a good fetch would otherwise make it look failed).
 *
 * A ref file left empty or half-written (a power cut while git wrote it) cannot be removed with `git update-ref -d`
 * ("cannot lock ref"); then the loose file and its reflog are removed directly, only under `refs/remotes/`, and only
 * when the file does not hold a valid object id.
 *
 * @param git - Runs git in the repository.
 * @param repo - The repository.
 * @param args - The fetch's arguments, starting with "fetch".
 * @param log - Logs each repair step.
 * @param files - File access (tests pass fakes).
 * @returns The last fetch's result.
 */
export async function fetchRepairing(git: TaskInboxDeps["git"], repo: string, args: string[], log?: (line: string) => void, files: RefFiles = realRefFiles): Promise<{ code: number; out: string }> {
  // "fetch" stays first (the git runner picks the network sign-in by it).
  const quiet = args[0] === "fetch" ? ["fetch", "--no-auto-maintenance", ...args.slice(1)] : args;
  let r = await git(repo, quiet, 60_000);
  for (let i = 0; i < 2 && r.code !== 0; i++) {
    const ref = brokenRemoteRef(r.out);
    if (!ref) break;
    const del = await git(repo, ["update-ref", "-d", ref]);
    if (del.code !== 0 && !(await removeLooseRef(git, repo, ref, files, log))) {
      log?.(`task inbox: could not remove the broken ${ref}: ${del.out.slice(0, 160)}`);
      break;
    }
    log?.(`task inbox: removed the broken ${ref} and fetched again`);
    r = await git(repo, quiet, 60_000);
  }
  return r;
}

/** Repair lines go to KesherAI's log (the main log keeps console output). */
const repairLog = (line: string): void => console.info(line);

/** The file access {@link removeLooseRef} needs. */
export interface RefFiles {
  read: (path: string) => Promise<string | undefined>;
  remove: (path: string) => Promise<void>;
}

const realRefFiles: RefFiles = {
  read: (path) => readFile(path, "utf8").catch(() => undefined),
  remove: (path) => rm(path, { force: true }),
};

/**
 * Removes a broken loose remote-tracking ref file (and its reflog) that git itself cannot delete.
 *
 * @param git - Runs git in the repository (for its git folder).
 * @param repo - The repository.
 * @param ref - A `refs/remotes/…` ref.
 * @param files - File access.
 * @param log - Logs the removal.
 * @returns Whether a broken file was found and removed.
 */
export async function removeLooseRef(git: TaskInboxDeps["git"], repo: string, ref: string, files: RefFiles, log?: (line: string) => void): Promise<boolean> {
  if (!/^refs\/remotes\/[\w./-]+$/.test(ref) || ref.includes("..")) return false;
  const gd = await git(repo, ["rev-parse", "--absolute-git-dir"]);
  if (gd.code !== 0 || !gd.out.trim()) return false;
  const dir = gd.out.trim();
  const file = join(dir, ...ref.split("/"));
  const body = await files.read(file);
  // A valid object id is left alone: that ref is not the broken one.
  if (body === undefined || /^([0-9a-f]{40}|[0-9a-f]{64})\s*$/.test(body)) return false;
  await files.remove(file);
  await files.remove(join(dir, "logs", ...ref.split("/")));
  log?.(`task inbox: removed the damaged ref file ${ref} (${body.trim() ? "not an object id" : "empty"})`);
  return true;
}

/**
 * When the plan's quota resets, from the agent's error text ("retry in 1h35m", "try again in 20 minutes").
 *
 * @param msg - The error.
 * @param now - The time.
 * @returns The time, and whether it is a guess (an hour) because the text did not say.
 */
export function quotaUntil(msg: string, now: number): { until: number; estimated: boolean } {
  const after = /(?:retry|try again|resets?|available)([\s\S]{0,40})/i.exec(msg)?.[1] ?? "";
  const h = Number(/(\d{1,2})\s*h/i.exec(after)?.[1] ?? 0);
  const min = Number(/(\d{1,3})\s*m/i.exec(after)?.[1] ?? 0);
  if (h || min) return { until: now + (h * 60 + min) * 60_000, estimated: false };
  return { until: now + 60 * 60_000, estimated: true };
}

/**
 * Whether an agent's or provider's error is its plan's quota or rate limit, or an offer to pay (credits, an upgrade,
 * billing). Never paid for, ever (Roee, 2026-11-21): the task is deferred to the reset instead of failing or buying.
 * The free Gemini key must stay without a billing account, so it can never charge.
 */
export function isQuotaError(msg: string): boolean {
  return /quota|rate.?limit|resource.?exhausted|\b429\b|usage limit|limit reached|exceeded your|ai credits?|(buy|purchase|top.?up|add|get)\s+(more\s+)?credits?|\bpurchase\b|upgrade\s+(your\s+|to\s+|the\s+)?(a\s+)?(plan|subscription|pro|ultra|tier)|\bbilling\b/i.test(msg);
}

/**
 * Whether a model's error says too many requests ran at once (Z.AI's "concurrent limit": one request at a time), not
 * that a quota is used up. Checked before {@link isQuotaError}, which also matches its 429.
 *
 * @param msg - The error text.
 */
export function isConcurrencyError(msg: string): boolean {
  return /concurren|too many (requests )?(at once|in parallel|simultaneous)|parallel (request|limit)|simultaneous (request|limit)|at the same time|one request at a time|simultâneas?|muitas\s+solicita[cç][oõ]es/i.test(msg);
}

/** Provider HTTP statuses that mean "the server is down or busy for now" (gateway and Cloudflare 52x errors). */
const TRANSIENT_STATUS = /\b(502|503|504|52[0-4]|529)\b|upstream_error|Retry shortly|did not complete the request|closed the connection (twice|while answering)/i;

/**
 * Whether a provider error is transient: a 502/503/504/520-524/529 status (GhostCLI: "upstream rejected, retry shortly"), a dropped connection (model-turn.ts) or an HTML error page where JSON was expected.
 * The task should wait and retry, not stop.
 *
 * @param msg - The raw error text.
 */
export function isProviderTransientError(msg: string): boolean {
  return TRANSIENT_STATUS.test(msg) || /<!doctype html|<html[\s>]/i.test(msg);
}

/**
 * Makes a provider error short and safe to show (task status, phone notification): a transient error becomes one
 * line with the status code, any other text loses its HTML (tags, scripts, styles) and is cut to `max` characters.
 *
 * @param msg - The raw error text.
 * @param max - The longest result in characters.
 */
export function cleanProviderError(msg: string, max = 300): string {
  const html = /<!doctype html|<html[\s>]|<\/?(head|body|div|center|h1|title)[\s>]/i.test(msg);
  if (isProviderTransientError(msg)) {
    const code = TRANSIENT_STATUS.exec(msg)?.[1];
    return `GhostCLI server unavailable${code ? ` (${code})` : ""}`;
  }
  if (!html) return msg.slice(0, max);
  const text = msg.replace(/<(script|style)[\s\S]*?<\/\1>/gi, " ").replace(/<[^>]*>/g, " ").replace(/&[a-z#0-9]+;/gi, " ").replace(/\s+/g, " ").trim();
  return text.slice(0, max);
}

/** Minutes a task waits after the 1st, 2nd and 3rd transient provider failure (then it stops). */
export const TRANSIENT_BACKOFF_MIN = [2, 5, 15] as const;

/** The class of a GhostCLI run's error, for the support log: "" (none), stopped, concurrency, quota, provider-5xx, server or other. */
export function ghostcliErrorClass(error: string, stopped: boolean): GhostcliRunLog["errorClass"] {
  if (stopped) return "stopped";
  if (!error) return "";
  if (isConcurrencyError(error)) return "concurrency";
  if (isQuotaError(error)) return "quota";
  if (isProviderTransientError(error)) return "provider-5xx";
  return /\b(5\d\d)\b|bad gateway|timeout|timed out|unavailable|ECONNRESET|overloaded/i.test(error) ? "server" : "other";
}

/** One GhostCLI run in the support log: when it started and ended, the model, how it ended and the error's class. */
export interface GhostcliRunLog {
  id: string;
  startedAt: number;
  endedAt: number;
  model: string;
  outcome: string;
  errorClass: "" | "stopped" | "concurrency" | "quota" | "provider-5xx" | "server" | "other";
  /** The lanes allowed when it started. */
  lanes: number;
}

/** The most tasks one GhostCLI pass takes from other executors' queues (each runs before the next is taken). */
export const GHOSTCLI_PULLS_PER_PASS = 50;

/** The longest a free GhostCLI lane waits before it looks again for a task to take from another executor. */
export const GHOSTCLI_PULL_MAX_WAIT_MS = 4 * 60_000;

/**
 * Spaces out the looks for another executor's task after ones that found nothing: 15 s, 30 s, 1 min, 2 min, then every
 * {@link GHOSTCLI_PULL_MAX_WAIT_MS}. A queued task or an ended lane starts over ({@link PullBackoff.reset}).
 */
export class PullBackoff {
  private misses = 0;
  private at = 0;

  /** Whether to look now. */
  ready(now: number): boolean {
    return now >= this.at;
  }

  /** A look found nothing. */
  empty(now: number): void {
    this.at = now + Math.min(GHOSTCLI_PULL_MAX_WAIT_MS, 15_000 * 2 ** this.misses++);
  }

  /** Something changed: look at once. */
  reset(): void {
    this.misses = 0;
    this.at = 0;
  }
}

/** What a task that changes kesherd is checked with. */
export const RUST_CHECK = "cargo test --manifest-path apps/kesherd/Cargo.toml --workspace --locked";

/**
 * How long one check may run. Each task has a new work folder, so cargo compiles everything from nothing: 10 minutes
 * did not fit a whole workspace (30.12: tasks ended partial though their work was done).
 *
 * @param argv - The check's command.
 */
export function checkLimitMs(argv: readonly string[]): number {
  return (/^cargo(\.exe)?$/i.test(argv[0] ?? "") ? 30 : 10) * 60_000;
}

/** The biggest docs/ file {@link TaskInbox.docFiles} reads (WORK_LIST.md is 740 KB on 24.12). */
const DOC_MAX_BYTES = 4 * 1024 * 1024;

/**
 * Whether a GhostCLI error is about this one task (it changed no files, spent its answer on thinking, hit its step cap):
 * the provider is fine, so the other lanes go on.
 *
 * @param msg - The error text.
 */
export function isTaskOwnError(msg: string): boolean {
  return /changed no files|used all its tokens thinking|wrote no answer|step cap/i.test(msg);
}

/** A waiting task's note while the project's folder cannot be reached (its drive is not connected). */
export const DRIVE_NOTE = "Waiting: the project's drive is not connected. / ממתין: הכונן של הפרויקט לא מחובר.";

/** How long a provider runs one task at a time after a "too many requests" answer. */
export const BUSY_SERIAL_MS = 60 * 60_000;

/**
 * The GhostCLI lanes that may run now: the setting (default 3; the owner may raise it, though more than 3 heavy runs drew
 * "too many requests" on 11.12), or 1 while the hour after a "too many at once" answer lasts.
 *
 * @param parallel - The `ghostcli.parallel` setting (absent: 3).
 * @param serialUntil - End of the one-at-a-time hour (ms), 0 when none.
 * @param now - The clock (ms).
 */
export function ghostcliLanes(parallel: number | undefined, serialUntil: number, now: number): number {
  if (serialUntil > now) return 1;
  const n = Math.round(Number(parallel ?? 3));
  return Number.isFinite(n) ? Math.min(GHOSTCLI_MAX_PARALLEL, Math.max(1, n)) : 3;
}

/**
 * The Codex tasks that may run at once now: the setting (default 3), or 1 while the hour after a "too many requests"
 * answer lasts.
 *
 * @param parallel - The `codex.parallel` setting, already cleaned (codexSettingsOf).
 * @param serialUntil - End of the one-at-a-time hour (ms), 0 when none.
 * @param now - The clock (ms).
 */
export function codexLanes(parallel: number, serialUntil: number, now: number): number {
  return serialUntil > now ? 1 : parallel;
}

/** Minutes GhostCLI rests after each "too many at once" answer in a row (the first only drops it to one lane). */
export const GHOSTCLI_BUSY_WAITS_MIN = [0, 5, 15, 30, 60, 120] as const;

/**
 * How long all of GhostCLI rests after refusals in a row (14→15.12: 94 of 96 runs in one night were refused, each tried
 * again within minutes).
 *
 * @param refusals - "Too many at once" answers since it last answered a run (1 for the first).
 * @returns The wait in ms.
 */
export function ghostcliBusyWait(refusals: number): number {
  return (GHOSTCLI_BUSY_WAITS_MIN[Math.min(Math.max(refusals, 1), GHOSTCLI_BUSY_WAITS_MIN.length) - 1] ?? 0) * 60_000;
}

/**
 * Whether a free GhostCLI lane may take this waiting task from OpenCode Go or Gemini code (13.12: GhostCLI sat idle
 * all morning while 60 of its own tasks, handed on to OpenCode Go, waited there for OpenCode's daily cap). Only the
 * first gate: the caller also checks the relay's content rule and the privacy scan before it moves the task.
 *
 * @param t - The task.
 * @param busy - Ids of tasks running now on another executor.
 */
export function ghostcliMayPull(t: Pick<InboxTaskView, "id" | "runBy" | "executor" | "status" | "onlyThis" | "kind" | "risk" | "sensitivity" | "movedFrom" | "model">, busy: ReadonlySet<string>): boolean {
  if (busy.has(t.id)) return false;
  // A model the user picked is their choice of who runs it: a free lane would drop it.
  if (t.model) return false;
  // A task that already left GhostCLI (its server cut it, or a limit) never comes back by a free lane: no bouncing
  // (14.12: tasks moved off after 3 server cuts were pulled back at once and cut again, 15 times each).
  if (t.movedFrom && (t.movedFrom.from === "ghostcli" || t.movedFrom.via?.includes("ghostcli"))) return false;
  if (t.status !== "waiting" && t.status !== "deferred-quota") return false;
  if (t.runBy !== "opencode" && t.runBy !== "gemini-code") return false;
  if (t.kind === "research") return false;
  // "Only this executor" on another executor is the user's lock; on GhostCLI it brings the task home.
  if (t.onlyThis && t.executor !== "ghostcli") return false;
  // The executor the user chose for a task that is ready to start keeps it (a move to OpenCode Go was undone at once);
  // one waiting out that executor's limit (deferred-quota) may still be taken.
  if (t.status === "waiting" && t.executor === t.runBy) return false;
  if (t.risk === "high") return false;
  if (isTaskSensitivity(t.sensitivity) && t.sensitivity.level === "sensitive") return false;
  return true;
}

/** How long a Codex task waits after a short refusal (a 429, too many at once) or a limit with no reset named. */
export const CODEX_HELD_MS = 10 * 60_000;

/** The queues Codex takes unstarted tasks from while it has nothing of its own ({@link codexMayPull}). */
export const CODEX_PULL_FROM: readonly string[] = ["antigravity", "opus", "local", "opencode", "gemini-code", "ghostcli"];

/**
 * Whether Codex may take this task from another queue by itself (Roee 14.12: "like the other providers"): an unstarted
 * code or design task of another executor that Codex's own rules allow ({@link codexMayTake}: not research, not
 * security, safe for a relay and for a service that may train, a large one only with "take heavy tasks"), not marked
 * sensitive or high-risk, not locked to its executor, and not one that already left Codex (no bouncing).
 *
 * @param t - The task.
 * @param busy - Ids of tasks running now.
 * @param takeHeavy - Codex's "take heavy tasks" setting.
 * @param now - The time now (a deferred task waits for its retry time).
 */
export function codexMayPull(t: InboxTaskView, busy: ReadonlySet<string>, takeHeavy: boolean, now: number): boolean {
  if (busy.has(t.id) || !CODEX_PULL_FROM.includes(t.runBy)) return false;
  // A model the user picked is their choice of who runs it: Codex would drop it.
  if (t.model) return false;
  const ready = t.status === "waiting" || (t.status === "queued" && t.runBy === "local") || (t.status === "deferred-quota" && (t.retryAt ?? 0) <= now);
  if (!ready) return false;
  if (t.kind === "research") return false;
  if (t.movedFrom && (t.movedFrom.from === "codex" || t.movedFrom.via?.includes("codex"))) return false;
  if (t.onlyThis && t.executor !== "codex") return false;
  if (t.risk === "high") return false;
  if (isTaskSensitivity(t.sensitivity) && t.sensitivity.level === "sensitive") return false;
  return codexMayTake(t, takeHeavy).ok;
}

/**
 * The title of the ask after a task ended ("Done: X. Next in line: Y — Start?"), at most 160 characters: each title is
 * cut so the sentence always fits.
 *
 * @param done - The title of the task that ended.
 * @param next - The title of the task that is next in line.
 */
export function nextInLineTitle(done: string, next: string): string {
  const cut = (s: string, n: number) => (s.length > n ? `${s.slice(0, n - 1).trimEnd()}…` : s);
  return fromEn(`הסתיימה: ${cut(done, 60)}. הבאה בתור: ${cut(next, 60)} — להתחיל?`, `Done: ${cut(done, 60)}. Next in line: ${cut(next, 60)} — Start?`);
}

/**
 * Which task ids are recent enough to read from the inbox branch: ids carry their day (`o-20261127-05`); one more than
 * 14 days older than the newest id on the branch is old (already run, or pruned from the PC's list). Measured from the
 * branch itself, not the clock, so a wrong clock cannot hide or revive tasks (the clock only drops ids dated days
 * ahead of it). Ids without a day are read.
 *
 * @param ids - Every task id on the branch.
 * @param now - This computer's clock.
 * @returns The check.
 */
export function freshTaskId(ids: readonly string[], now = Date.now()): (id: string) => boolean {
  const dayOf = (id: string) => /-(\d{8})-/.exec(id)?.[1];
  const days = ids.map(dayOf).filter((d): d is string => !!d).sort();
  // One id dated in the future (a typo, a wrong clock where it was written) must not push every real task past the
  // 14 days: days more than two days ahead of this clock do not count, unless all are (then this clock is wrong).
  const ahead = new Date(now + 2 * 86_400_000).toISOString().slice(0, 10).replace(/-/g, "");
  const newest = days.filter((d) => d <= ahead).at(-1) ?? days.at(-1);
  if (!newest) return () => true;
  const t = Date.UTC(+newest.slice(0, 4), +newest.slice(4, 6) - 1, +newest.slice(6, 8)) - 14 * 86_400_000;
  const cutoff = new Date(t).toISOString().slice(0, 10).replace(/-/g, "");
  return (id) => {
    const day = dayOf(id);
    return !day || day >= cutoff;
  };
}

/**
 * A big task for the phone (Roee 30.11): one he runs himself (Antigravity, Claude Code) or sized L. Its start and end
 * reach the phone; small and automatic tasks end quietly on the computer.
 *
 * @param t - The task.
 * @returns True when it is big.
 */
function bigTask(t: Pick<InboxTaskSpec, "size" | "maxFiles" | "risk"> & { runBy?: string }): boolean {
  return t.runBy === "antigravity" || t.runBy === "claude" || taskSize(t) === "L";
}

/** The queue, its runs and the inbox branch. */
export class TaskInbox {
  private saved: Saved = { tasks: [], today: { date: "", used: 0 } };
  private loaded = false;
  private active?: Active;
  /** The failover pass is running (a quota stop inside it does not start a second pass). */
  private failingOver = false;
  /** Per task, the start time of the last run already in the run-results store (one row per run, never twice). */
  private runSeen = new Map<string, number>();
  /** Per task, what the connector's "changed since" watches (state, steps, executor, note) at the last save: a difference stamps `updatedAt`. */
  private readonly changeSig = new Map<string, string>();
  /**
   * Tasks the user pressed Run on while another ran, in order. Nothing in it starts by itself: when the running task
   * ends, the first one gets the ask "Next in line — Start?" and starts only on the user's own Start. Kept in memory:
   * a restart empties it (see {@link load}), the safe choice since nothing may start without a fresh answer.
   */
  /** The user's lines per executor (inbox-queue.ts), in memory only. */
  private readonly lines = new TaskLines();
  /** The title of the task that just ended, per executor, until its next queued task was asked about or started. */
  private readonly pendingDone: Partial<Record<QueueExecutor, string>> = {};
  private queueTimer?: ReturnType<typeof setInterval>;
  /** The asks open at the last save (their request ids), to tell {@link TaskInboxDeps.asksClosed} which ones ended. */
  private openAskIds = new Set<string>();
  private timer?: ReturnType<typeof setInterval>;
  /** The Batch API runner's poll timer (batch-runner.ts), and the runner. */
  private batchTimer?: ReturnType<typeof setInterval>;
  private batchRun?: BatchRunner;
  /** The work loop's one light timer (every {@link LOOP_TICK_MS}): feeds the lines, the standing task, the summary. */
  private loopTimer?: ReturnType<typeof setInterval>;
  private spaceTimer?: ReturnType<typeof setInterval>;
  /** The end of the last Antigravity run since the start (agy-start.ts: the wait after a quick failure). */
  private lastAgyEnd?: AgyRunEnd;
  /** A dispatcher-model measure is running ({@link dispatchMeasure}). */
  private measuring = false;
  /** Asks for one message to Antigravity from a chat's agent (kept in memory: a restart drops them, nothing runs). */
  private readonly messageAsks = new Map<string, { ask: InboxRunAsk; info: MessageAskInfo; done: (a: "allow" | "deny" | "timeout") => void }>();
  private saving: Promise<void> = Promise.resolve();
  private syncing?: Promise<void>;
  private syncingSince = 0;
  /** The free-Gemini research loop (one task at a time) and the stop for its current model call. */
  private geminiRun?: Promise<void>;
  /** Tasks the user stopped while they ran: their end is final (no automatic retry). */
  private readonly userStops = new Set<string>();
  /** Tasks already told to the Claude channel for failing on most providers: one message per task (sendFailedOnMost). */
  private readonly claudeAsked = new Set<string>();
  /** The recent failed runs, for the "failures repeat" alerts to Claude (lead-alerts.ts). */
  private readonly alertWatch = new FailureWatch();

  /** {@link rememberFail}, then the alert watch: a run's end feeds the repeat-failure summary when the alert is on. */
  private rememberFail(t: InboxTaskView, status: InboxStatus, at: number): void {
    rememberFail(t, status, at);
    const s = leadAlertSettings(this.d.settings().leadAlerts);
    if (!s.on || !this.d.forClaude) return;
    const provider = t.runBy ?? t.executor;
    if (status === "done") return this.alertWatch.ok(provider);
    if (status !== "failed" && status !== "partial" && status !== "deferred-quota") return;
    this.alertWatch.fail({ at, taskId: t.id, provider, ...(t.failure ? { side: t.failure.side, code: t.failure.code } : {}), reason: failureReason(t) });
    for (const m of this.alertWatch.due(at, s)) this.d.forClaude(m.kind, m.text);
  }
  private geminiStop?: AbortController;
  /** The OpenCode Go loop (one task at a time) and the stop for its running task. */
  private opencodeRun?: Promise<void>;
  /** The Claude Code run going on now (one at a time), and how to stop it. */
  private claudeRun?: Promise<void>;
  private claudeStop?: { id: string; ctl: AbortController; why?: "stop" | StopReason };
  private opencodeStop?: { id: string; ctl: AbortController; why?: "stop" | StopReason };
  /** The GhostCLI loop (one task at a time, beside OpenCode Go's: another service) and the stop for its running task. */
  private ghostcliRun?: Promise<void>;
  /** The running GhostCLI tasks' stops, by task id (each lane has its own; nothing is shared between lanes). */
  private readonly ghostcliStops = new Map<string, { id: string; ctl: AbortController; why?: "stop" | StopReason }>();
  /** Task ids a GhostCLI lane has taken and not finished (a task never starts twice). */
  private readonly ghostcliActive = new Set<string>();
  /** Wakes the GhostCLI loop when a task is queued while it waits for a free lane. */
  private ghostcliWake?: () => void;
  /** After a "too many at once" answer: until when GhostCLI runs one task at a time (ms). */
  private ghostcliSerialUntil = 0;
  /** "Too many at once" answers in a row, when the last one came, and until when GhostCLI rests ({@link ghostcliBusyWait}). */
  private get ghostcliBusy(): { refusals: number; at: number; until: number } {
    return (this.saved.ghostcliBusy ??= { refusals: 0, at: 0, until: 0 });
  }
  /** The last GhostCLI runs (start, end, model, outcome, error class) for a support report; the last 100. */
  private readonly ghostcliRunLog: GhostcliRunLog[] = [];
  /** The Gemini code loop (one task at a time, beside the other services') and the stop for its running task. */
  private geminiCodeRun?: Promise<void>;
  private geminiCodeStop?: { id: string; ctl: AbortController; why?: "stop" | StopReason };

  /** The dispatcher's last order of the waiting tasks (D4), by id; empty while it is off (see {@link refreshOrder}). */
  private orderCache = new Map<string, OrderEntry>();
  /** Tasks the user started by hand (Run, Add to queue): the autonomous work hours never hold or stop them. */
  private byHand = new Set<string>();

  /** The state's `window` part: absent while the setting is off; outside the hours it says when work resumes. */
  private windowState(): Pick<InboxState, "window"> {
    const c = normalizeSchedule(this.s.autonomousHours);
    if (!c?.enabled) return {};
    const open = !this.windowClosed();
    if (open) return { window: { open } };
    const next = nextScheduleChange(c, this.now());
    if (!next) return { window: { open } };
    const hhmm = `${String(next.at.getHours()).padStart(2, "0")}:${String(next.at.getMinutes()).padStart(2, "0")}`;
    return { window: { open, resumeAt: next.daysAhead === 0 ? hhmm : `${next.at.toLocaleDateString("en-US", { weekday: "short" })} ${hhmm}` } };
  }

  /** Whether the hours hold this executor back now (the PC's local clock): only the local model (heldByHours). */
  private windowClosed(executor = "local"): boolean {
    return heldByHours(executor, new Date(this.now()), this.s.autonomousHours);
  }

  /**
   * The window closed: each task running on the local model that the user did not start by hand is stopped (at this safe point, the loop's
   * 5-minute look) and goes back to the queue with {@link WINDOW_NOTE}, not as a failure. Its work so far is kept as a
   * partial branch, and the next run continues from it. Board work of self-work is the worker's own and is left alone.
   */
  private async closeWindow(): Promise<void> {
    if (!this.windowClosed()) return;
    // Roee 11.12: tasks may run at any hour; only work that needs this PC's own compute (the local model) is kept to the
    // night. Cloud executors (Antigravity, OpenCode Go, GhostCLI, Gemini, Claude) are never stopped by the window,
    // also when the task was written for the local model and another executor took it: what counts is who runs it (runBy).
    for (const t of this.saved.tasks.filter((x) => x.status === "running" && !this.byHand.has(x.id) && this.windowClosed(x.runBy))) {
      if (!(await this.stop(t.id).catch(() => false))) continue;
      this.userStops.delete(t.id);
      Object.assign(t, { status: "waiting" as InboxStatus, note: WINDOW_NOTE, resultWritten: false });
      delete t.endedAt;
    }
  }
  /** When a reorder was last logged per task (one log row per task per half hour at most). */
  private orderLogged = new Map<string, number>();

  /** @param d - What it needs from KesherAI. */
  /** One digest push per burst of new tasks (a research report adds several at once). */
  private readonly burst: NotifyBurst;
  /** Writes to the inbox branch, joined into few commits (commit-batch.ts). */
  private readonly commits: CommitBatcher;

  /** The queue's file, written under its lock over what it holds now (inbox-queue-store.ts). */
  private readonly store: InboxQueueStore;

  /** The claim list shared with cloud sessions (docs/INBOX.md): on once a part is claimed or `claims/` exists. */
  private readonly claims: ClaimList;
  /** Items this runner took, and those whose start is still being decided (never closed meanwhile). */
  private readonly myClaims = new Set<string>();
  private readonly startingClaims = new Set<string>();
  private settling: Promise<void> = Promise.resolve();

  /** @param d - What the inbox needs from KesherAI. */
  constructor(private readonly d: TaskInboxDeps) {
    this.claims = new ClaimList({
      git: (cwd, args) => this.d.git(cwd, args),
      repo: () => this.repo(),
      branch: () => this.branch(),
      push: (wt, br) => pushInboxHead(this.d.git, wt, br),
      author: AUTHOR,
      holder: claimHolder(d.file),
      now: () => this.now(),
    });
    this.store = new InboxQueueStore(d.file, d.sharedQueue);
    this.commits = new CommitBatcher(
      (message) => this.commitNow(message),
      { quietMs: d.commitBatchMs ?? 0, ...(d.commitBatchMaxMs !== undefined ? { maxWaitMs: d.commitBatchMaxMs } : {}) },
      (e) => {
        this.saved.lastError = `Could not commit to the inbox branch: ${(e as Error).message.slice(0, 160)}`;
      },
      () => this.now(),
    );
    this.burst = new NotifyBurst((n) => d.notify(n.title, n.body, { path: n.path, ...(n.phone ? { phone: true } : {}) }), d.burstMs ?? 0, d.burstGapMs ?? 15 * 60_000, () => this.now());
  }

  private now(): number {
    return this.d.now?.() ?? Date.now();
  }

  private get s(): InboxSettings {
    // Unset fields (lists the user never changed) keep the defaults.
    const given = Object.fromEntries(Object.entries(this.d.settings()).filter(([, v]) => v !== undefined));
    const ask = { ...INBOX_DEFAULTS.askBeforeNext, ...((given.askBeforeNext as Partial<InboxSettings["askBeforeNext"]> | undefined) ?? {}) };
    const opencode = { ...OPENCODE_DEFAULTS, ...((given.opencode as Partial<OpencodeSettings> | undefined) ?? {}) };
    const claude = { ...CLAUDE_DEFAULTS, ...((given.claude as Partial<ClaudeSettings> | undefined) ?? {}) };
    const ghostcli = { ...GHOSTCLI_DEFAULTS, ...((given.ghostcli as Partial<GhostcliSettings> | undefined) ?? {}) };
    const geminiCode = { ...GEMINI_CODE_DEFAULTS, ...((given.geminiCode as Partial<GeminiCodeSettings> | undefined) ?? {}) };
    const geminiChat = { ...GEMINI_CHAT_DEFAULTS, ...((given.geminiChat as Partial<GeminiChatSettings> | undefined) ?? {}) };
    const fo = { ...FAILOVER_DEFAULTS, ...((given.failover as Partial<FailoverSettings> | undefined) ?? {}) };
    const failover: FailoverSettings = { ...fo, code: cleanFailoverOrder("code", fo.code), research: cleanFailoverOrder("research", fo.research) };
    const dispatch = dispatchConfigOf(given.dispatch as Partial<DispatchConfig> | undefined);
    const codex = codexSettingsOf(given.codex);
    const out = { ...INBOX_DEFAULTS, ...given, askBeforeNext: ask, opencode, ghostcli, geminiCode, geminiChat, claude, codex, failover, dispatch } as InboxSettings;
    // Unset: the project's own code folders (project-layout.ts), else the standing list; read only when asked for.
    if (given.allowedPaths === undefined && given.detectPaths !== false) {
      Object.defineProperty(out, "allowedPaths", {
        enumerable: true,
        get: () => {
          const found = detectCodeFolders(out.repo);
          return found.length ? found : [...INBOX_DEFAULTS.allowedPaths];
        },
      });
    }
    return out;
  }

  /** The checks every code task gets: the user's `baseCheck` (empty: none); unset, the project's own. */
  private get baseCheck(): string {
    return this.s.baseCheck ?? detectProjectChecks(this.s.repo).join(" && ");
  }

  /** The task's prompt, naming only the documents the project has. */
  private promptFor(t: InboxTaskView, branch: string): string {
    return agentPrompt(t, branch, this.baseCheck, projectFiles(this.s.repo));
  }

  /** The dispatcher's settings (D6), with the defaults filled in. */
  private get dc(): DispatchConfig {
    return dispatchConfigOf(this.s.dispatch);
  }

  /** The Claude Code settings, with the defaults filled in. */
  private get cs(): ClaudeSettings {
    return { ...CLAUDE_DEFAULTS, ...this.s.claude };
  }

  /** Today's Claude Code count (UTC); a usage limit's end stays across the day. */
  private claudeToday(): { date: string; used: number; tokens?: number; cacheRead?: number; until?: number } {
    const date = new Date(this.now()).toISOString().slice(0, 10);
    if (this.saved.claude?.date !== date) this.saved.claude = { date, used: 0, ...(this.saved.claude?.until ? { until: this.saved.claude.until } : {}) };
    return this.saved.claude;
  }

  /** The OpenCode Go settings, with the defaults filled in. */
  private get oc(): OpencodeSettings {
    return this.s.opencode ?? OPENCODE_DEFAULTS;
  }

  /** The GhostCLI settings, with the defaults filled in. */
  private get gc(): GhostcliSettings {
    return this.s.ghostcli ?? GHOSTCLI_DEFAULTS;
  }

  /** The Gemini code settings, with the defaults filled in. */
  private get gcode(): GeminiCodeSettings {
    return this.s.geminiCode ?? GEMINI_CODE_DEFAULTS;
  }

  /** Today's Gemini code count (UTC); the model's cooldown stays across the day. */
  private geminiCodeToday(): { date: string; used: number; modelUntil?: Record<string, number> } {
    const date = new Date(this.now()).toISOString().slice(0, 10);
    if (this.saved.geminiCode?.date !== date) this.saved.geminiCode = { date, used: 0, ...(this.saved.geminiCode?.modelUntil ? { modelUntil: this.saved.geminiCode.modelUntil } : {}) };
    return this.saved.geminiCode;
  }

  /** Gemini code's model still cooling down after a 429 or a quota error (model id → end, ms); expired ones are dropped. */
  private geminiCodeCooldowns(): Record<string, number> {
    const day = this.geminiCodeToday();
    const now = this.now();
    const live = Object.fromEntries(Object.entries(day.modelUntil ?? {}).filter(([, u]) => u > now));
    if (Object.keys(live).length) day.modelUntil = live;
    else delete day.modelUntil;
    return live;
  }

  /**
   * Blocks Gemini code's model after its 429 or quota error: until the reset the answer named, else one hour. The free
   * key's research route keeps its own stop (`geminiUntil`).
   *
   * @param model - The model id.
   * @param wait - The wait the answer gave (ms), when it did.
   */
  private blockGeminiCodeModel(model: string, wait?: number): void {
    const day = this.geminiCodeToday();
    day.modelUntil = { ...day.modelUntil, [model]: this.now() + (wait && wait > 0 ? wait : 60 * 60_000) };
  }

  /** The model Gemini code runs: the setting when it is a free Gemini Flash id, else the default (never a paid model). */
  private geminiCodeModel(): string {
    return geminiModelOf(this.gcode);
  }

  /** The end of Gemini code's cooldown, when its model is cooling down (ms), else undefined. */
  private geminiCodeUntil(): number | undefined {
    return this.geminiCodeCooldowns()[this.geminiCodeModel()];
  }

  /** Why Gemini code cannot take a task now, or undefined: off, no Gemini key, today's cap reached or cooling down. */
  private geminiCodeBlocked(): string | undefined {
    if (!this.gcode.enabled) return "Gemini code is off (Settings > Task inbox).";
    if (!this.d.coder?.free?.gemini?.ready()) return "Waiting for the Gemini connection: add your free key (Settings > Connections).";
    if (this.geminiCodeToday().used >= this.gcode.dailyCap) return `Today's limit of ${this.gcode.dailyCap} Gemini code tasks is reached (Settings > Task inbox).`;
    const until = this.geminiCodeUntil();
    if (until) return `Gemini's free limit is reached; Gemini code goes again at ${new Date(until).toISOString()}.`;
    return undefined;
  }

  /** Whether heavy OpenCode tasks without sensitive content go to GhostCLI (its own setting, else the older OpenCode one). */
  private get gcTakesHeavy(): boolean {
    return this.gc.enabled && (this.gc.takeHeavy ?? this.oc.useRelay !== false);
  }

  /** Today's GhostCLI count (UTC); a model's cooldown stays across the day. */
  private gcToday(): { date: string; used: number; modelUntil?: Record<string, number> } {
    const date = new Date(this.now()).toISOString().slice(0, 10);
    if (this.saved.ghostcli?.date !== date) this.saved.ghostcli = { date, used: 0, ...(this.saved.ghostcli?.modelUntil ? { modelUntil: this.saved.ghostcli.modelUntil } : {}) };
    return this.saved.ghostcli;
  }

  /** GhostCLI's models still cooling down after a 429 (model id → end, ms); expired ones are dropped. */
  private ghostcliCooldowns(): Record<string, number> {
    const day = this.gcToday();
    const now = this.now();
    const live = Object.fromEntries(Object.entries(day.modelUntil ?? {}).filter(([, u]) => u > now));
    if (Object.keys(live).length) day.modelUntil = live;
    else delete day.modelUntil;
    return live;
  }

  /**
   * Blocks one GhostCLI model after its 429 (or a failed answer): until the reset the answer named, else an hour.
   *
   * @param model - The model id.
   * @param wait - The wait the answer gave (ms), when it did.
   */
  private blockGhostcliModel(model: string, wait?: number): void {
    const day = this.gcToday();
    day.modelUntil = { ...day.modelUntil, [model]: this.now() + (wait && wait > 0 ? wait : 60 * 60_000) };
  }

  /** How much the model thinks in a run on this executor (its Settings card); undefined: the model's own default. */
  private runThinking(runBy: string): "low" | "high" | undefined {
    const s = runBy === "gemini-code" ? this.gcode : runBy === "ghostcli" ? this.gc : runBy === "opencode" ? this.oc : undefined;
    return s?.thinking || undefined;
  }

  /**
   * GhostCLI's models for a task, in order: the task's own pick, then the settings' order (those the relay lists), then
   * the rest of what it lists, strongest first. With no order set, Sonnet leads (the cheap default).
   *
   * @param c - The coder (the GhostCLI connection).
   * @param first - The task's model, when it is one of GhostCLI's.
   */
  private async ghostcliOrder(c: NonNullable<TaskInboxDeps["coder"]>, first?: string): Promise<string[]> {
    const listed = await this.relayModels(c, true);
    return ghostcliModelOrder(this.gc.models, listed, first);
  }

  /** The PC's timezone offset now (minutes west of UTC, as `Date.getTimezoneOffset()`). */
  private tzOffset(): number {
    return new Date(this.now()).getTimezoneOffset();
  }

  /**
   * The durable hour bands: built once from the relay log (the migration), then decayed once per local day
   * (×0.97 for every day passed, at most a month at once).
   */
  private hourBook(): { bands: RelayHourBand[]; decayedOn: string } {
    const tz = this.tzOffset();
    const day = new Date(this.now() - tz * 60_000).toISOString().slice(0, 10);
    const book = (this.saved.relayHours ??= { bands: relayHoursFromLog(this.saved.relayLog ?? [], tz), decayedOn: day });
    if (book.decayedOn !== day) {
      const days = Math.min(30, Math.max(1, Math.round((Date.parse(day) - Date.parse(book.decayedOn)) / 86_400_000) || 1));
      book.bands = decayRelayHours(book.bands, days);
      book.decayedOn = day;
    }
    return book;
  }

  /** Adds one availability check or task run to the durable hour bands. */
  private noteHour(at: number, probe: boolean, ok: boolean): void {
    const book = this.hourBook();
    book.bands = addRelayHour(book.bands, at, this.tzOffset(), { probe, ok });
  }

  /**
   * GhostCLI's schedule: which bands it may start tasks in (the manual list, else what it learned), and, while the
   * current band is not allowed, when the next allowed one starts. With `goodHoursOnly` off it runs at every hour.
   */
  private ghostcliHours(): GhostcliHours {
    const book = this.hourBook();
    const a = allowedRelayBands(book.bands, this.gc.hours);
    const on = this.gc.goodHoursOnly !== false;
    const next = on ? nextAllowedBand(a.allowed, this.now(), this.tzOffset()) : undefined;
    return { enabled: on, source: a.source, allowed: on ? a.allowed : a.allowed.map(() => true), verdicts: a.verdicts, manual: this.gc.hours ?? [], ...(next ? { waitingUntil: next.start } : {}) };
  }

  /** The local clock of a time on this PC ("12:00"), for the waiting note. */
  private localClock(ms: number): string {
    return new Date(ms - this.tzOffset() * 60_000).toISOString().slice(11, 16);
  }

  /** Why GhostCLI cannot take a task now, or undefined: turned off, no connection with a key, today's cap reached, or outside its good hours. */
  private ghostcliBlocked(): string | undefined {
    if (!this.gc.enabled) return "GhostCLI is off (Settings > Task inbox > GhostCLI).";
    if (!this.d.coder?.free?.ghostcli?.ready()) return "Waiting for the GhostCLI connection: add it with your key (Settings > Connections).";
    if (this.gcToday().used >= this.gc.dailyCap) return `Today's limit of ${this.gc.dailyCap} GhostCLI tasks is reached (Settings > Task inbox > GhostCLI).`;
    // Outside its good hours (Roee, 29.11): the task waits; the checks and the cooldown clocks run on.
    const busy = this.ghostcliBusy;
    if (busy.until > this.now()) return `GhostCLI עמוס (${busy.refusals} סירובים ברצף): מנסים שוב ב-${this.localClock(busy.until)} / GhostCLI is busy (${busy.refusals} refusals in a row): it goes again at ${this.localClock(busy.until)}`;
    const wait = this.ghostcliHours().waitingUntil;
    if (wait) return `ממתין לשעות הטובות של GhostCLI (מ-${this.localClock(wait)}) / Waiting for GhostCLI's good hours (from ${this.localClock(wait)})`;
    return undefined;
  }

  /** Gemini code's state for its settings card and the quota page. */
  private geminiCodeState(): GeminiCodeState {
    const until = this.geminiCodeUntil();
    return { ready: !!this.d.coder?.free?.gemini?.ready(), used: this.geminiCodeToday().used, ...(until ? { until } : {}) };
  }

  /** GhostCLI's state for its settings card (its models are asked from the connection, never more than 5 s). */
  private async ghostcliState(): Promise<GhostcliState> {
    const conn = this.d.coder?.free?.ghostcli;
    const ready = !!conn?.ready();
    const models = ready ? (await this.connModels("ghostcli", conn!, true)).filter((m) => relayProviderOf(m)) : [];
    const cooldowns = this.ghostcliCooldowns();
    const order = this.gc.models.length ? this.gc.models : models;
    const until = order.length && order.every((m) => cooldowns[m]) ? Math.min(...order.map((m) => cooldowns[m]!)) : undefined;
    const h = this.saved.relayHealth;
    return { ready, hours: this.ghostcliHours(), used: this.gcToday().used, ...(until ? { until } : {}), ...(Object.keys(cooldowns).length ? { cooldowns } : {}), models: models.slice(0, 100), ...(h ? { answering: h.ok, checkedAt: h.at } : {}) };
  }

  /** Today's OpenCode Go count, reset at midnight (UTC, like Antigravity's). */
  private ocToday(): { date: string; used: number; modelUntil?: Record<string, number> } {
    const date = new Date(this.now()).toISOString().slice(0, 10);
    if (this.saved.opencode?.date !== date) this.saved.opencode = { date, used: 0, ...(this.saved.opencode?.modelUntil ? { modelUntil: this.saved.opencode.modelUntil } : {}) };
    return this.saved.opencode;
  }

  /** One free service's counters for today (UTC); the day resets the count, an unexpired stop stays. */
  private freeDay(id: string): { date: string; used: number; limit?: number; until?: number } {
    const date = new Date(this.now()).toISOString().slice(0, 10);
    const all = (this.saved.free ??= {});
    const cur = all[id];
    if (cur?.date === date) {
      if (cur.until !== undefined && cur.until <= this.now()) delete cur.until;
      return cur;
    }
    return (all[id] = { date, used: 0, ...(cur?.until && cur.until > this.now() ? { until: cur.until } : {}) });
  }

  /** Whether a free service may take a request now: not stopped, and under its day's limit. */
  private freeOpen(id: string): boolean {
    const d = this.freeDay(id);
    const limit = d.limit ?? FREE_PROVIDERS.find((f) => f.id === id)?.dailyLimit;
    return !d.until && (limit === undefined || d.used < limit);
  }

  /**
   * The free service models to try first for a small (S) task, in order (Z.ai, OpenRouter, then Mistral, NVIDIA and the
   * contributor models only with `freeTrainingOk`): only what each connection lists now, from services that are not
   * stopped or at their day's limit. OpenRouter's own request count is read first when it can say.
   *
   * @param c - The coder (its free connections).
   * @param opencodeListed - The OpenCode Go connection's models (for its contributor ones).
   * @param trainOk - Services that may train on prompts may be used (the setting is on and this task passed the safety gate).
   */
  private async freeServiceModels(c: NonNullable<TaskInboxDeps["coder"]>, opencodeListed: readonly string[], trainOk: boolean): Promise<string[]> {
    if (this.oc.useFree === false) return [];
    const listed: Record<string, readonly string[]> = { [OPENCODE_PROVIDER]: opencodeListed };
    for (const f of FREE_PROVIDERS) {
      const conn = c.free?.[f.id];
      if (f.id === OPENCODE_PROVIDER || !conn?.ready()) continue;
      listed[f.id] = await this.connModels(f.id, conn);
      await this.syncFreeUsage(f.id, conn);
    }
    return freeModelsFor(listed, trainOk).filter((m) => this.freeOpen(freeProviderOf(m)!.id));
  }

  /**
   * The relays' models to try (GhostCLI): what each relay connection with a key lists now, best first.
   *
   * @param c - The coder (its connections).
   */
  private async relayModels(c: NonNullable<TaskInboxDeps["coder"]>, pinned = false): Promise<string[]> {
    const out: string[] = [];
    // Only while the last small message answered (a relay that hangs would burn each task it gets); a task the user
    // gave to GhostCLI tries anyway.
    if (!pinned && !this.saved.relayHealth?.ok) return out;
    for (const r of RELAY_PROVIDERS) {
      const conn = c.free?.[r.id];
      if (!conn?.ready()) continue;
      const listed = await this.connModels(r.id, conn);
      const fine = pinned ? undefined : this.saved.relayHealth?.answered;
      out.push(...r.pick(listed).filter((m) => !fine || fine.includes(m)));
    }
    return out;
  }

  /** Takes a service's own count of today's requests (OpenRouter: `free_model_daily_requests`) when it answers; else the local count stays. */
  /** Model lists per connection, kept {@link CONN_CACHE_MS}: the page polls state(), which must not hit the network each time. */
  private modelsCache = new Map<string, { at: number; list: string[] }>();
  private usageAt = new Map<string, number>();

  private async connModels(id: string, conn: { models: () => Promise<string[]> }, lastIsFine = false): Promise<string[]> {
    const hit = this.modelsCache.get(id);
    if (hit && this.now() - hit.at < CONN_CACHE_MS) return hit.list;
    // A page view does not wait for the connection: it gets the last list, and this asks again behind it.
    if (hit && lastIsFine) {
      this.modelsCache.set(id, { at: this.now(), list: hit.list });
      void Promise.resolve().then(() => conn.models()).then((list) => this.modelsCache.set(id, { at: this.now(), list }), () => undefined);
      return hit.list;
    }
    const list = await Promise.race([conn.models().catch(() => [] as string[]), new Promise<string[]>((r) => setTimeout(() => r([]), 5000).unref?.())]);
    this.modelsCache.set(id, { at: this.now(), list });
    return list;
  }

  private async syncFreeUsage(id: string, conn: { usage?: () => Promise<FreeUsage | undefined> }): Promise<void> {
    if (this.now() - (this.usageAt.get(id) ?? -Infinity) < CONN_CACHE_MS) return;
    this.usageAt.set(id, this.now());
    const u: FreeUsage | undefined = await conn.usage?.().catch(() => undefined);
    if (!u) return;
    const d = this.freeDay(id);
    d.used = u.used;
    d.limit = u.limit;
  }

  /** Stops a free service until `until` (ms): the given models of it cool down, and the card shows it. */
  private stopFreeService(id: string, until: number, models: readonly string[]): void {
    this.freeDay(id).until = until;
    for (const m of models) if (freeProviderOf(m)?.id === id) this.blockOpencodeModel(m, until - this.now());
  }

  /**
   * Whether Antigravity cannot take a task now: every model family's quota is spent, its plan's quota ran out, or
   * today's cap is reached.
   */
  private antigravityOut(): boolean {
    const now = this.now();
    const families = (["opus", "sonnet", "flash"] as ModelFamily[]).every((f) => (this.saved.familyUntil?.[f] ?? 0) > now);
    return families || (this.saved.quota?.until ?? 0) > now || this.today().used >= this.s.dailyCap;
  }

  /**
   * Why OpenCode Go cannot take a task now, or undefined when it can: turned off, no connection with a key, today's cap
   * reached, or its plan's limit (a 429) not over yet.
   */
  private opencodeBlocked(): string | undefined {
    if (!this.oc.enabled) return "OpenCode Go is off (Settings > Task inbox).";
    if (!this.d.coder?.ready()) return "Waiting for the OpenCode Go connection: add it with your key (Settings > Connections).";
    const day = this.ocToday();
    const out = this.opencodeFamilyUntil();
    if (out) return `OpenCode Go limit reached until ${new Date(out).toISOString()}.`;
    const freeOpen = this.opencodeFreeOpen();
    if (day.used >= this.oc.dailyCap && !freeOpen) return `Today's limit of ${this.oc.dailyCap} OpenCode Go tasks is reached (Settings > Task inbox).`;
    return undefined;
  }

  /** The models still cooling down after a 429 (model id → end, ms); expired ones are dropped. */
  private opencodeCooldowns(): Record<string, number> {
    const day = this.ocToday();
    const now = this.now();
    const live = Object.fromEntries(Object.entries(day.modelUntil ?? {}).filter(([, u]) => u > now));
    if (Object.keys(live).length) day.modelUntil = live;
    else delete day.modelUntil;
    return live;
  }

  /**
   * Blocks one OpenCode Go model after its 429: until the reset the answer named, else 5 hours. The others stay open.
   *
   * @param model - The model id that answered 429.
   * @param wait - The wait the answer's headers or text gave (ms), when it did.
   */
  private blockOpencodeModel(model: string, wait?: number): void {
    const day = this.ocToday();
    day.modelUntil = { ...day.modelUntil, [model]: this.now() + (wait && wait > 0 ? wait : OPENCODE_LIMIT_MS) };
  }

  /** When OpenCode Go as a whole is free again (the earliest model's end), or undefined while any model is free. */
  private opencodeFamilyUntil(): number | undefined {
    const cool = this.opencodeCooldowns();
    const order = opencodeModelOrder(this.oc);
    if (opencodeFreeModel(order, cool, this.now())) return undefined;
    return Math.min(...order.map((m) => cool[m] ?? 0));
  }

  /**
   * A task's sensitivity: {@link taskSensitivity} (security words, paths, risk) plus the privacy scan of what would be
   * sent (personal data found in its text). Never weaker than the shared rules.
   *
   * @param t - The task (or its spec).
   */
  private sensitivityOf(t: InboxTaskSpec): TaskSensitivity {
    const base = taskSensitivity(t);
    const text = [t.title, t.goal, t.readFirst, t.acceptance, t.outOfScope].filter(Boolean).join("\n");
    if (!scanDiff(text.split("\n").map((l) => `+${l}`).join("\n"), this.d.me).length) return base;
    return { level: "sensitive", reasons: [...base.reasons.slice(0, 5), "private data"] };
  }

  /**
   * Stores a task's sensitivity again after its text changed (or when it has none yet).
   *
   * @param t - The task.
   * @returns Whether the stored value changed.
   */
  private refreshSensitivity(t: InboxTaskView): boolean {
    const now = this.sensitivityOf(t);
    const was = t.sensitivity;
    if (isTaskSensitivity(was) && was.level === now.level && was.reasons.join("|") === now.reasons.join("|")) return false;
    t.sensitivity = now;
    return true;
  }

  /**
   * The executor for a new task: the routing table, then the gap filler: an S/M code task that would wait for
   * Antigravity goes to OpenCode Go while Antigravity is out (quota or cap) and OpenCode Go can take it. L tasks stay.
   *
   * @param spec - The task.
   */
  private routeFor(spec: InboxTaskSpec): Exclude<InboxTaskSpec["executor"], "auto"> {
    const runBy = routeTask(spec);
    // A sensitive task the user did not assign by hand goes only to Claude or the local model; a clean one keeps the table's
    // pick (the external pool: Antigravity, GhostCLI, OpenCode) and the quota failover. A hand-picked executor is never moved.
    if (spec.executor === "auto" && this.sensitivityOf(spec).level === "sensitive" && !(["claude", "opus", "local"] as const).some((x) => x === runBy)) return "opus";
    // Big work, and a task OpenCode Go can't take (no connection, or turned off), used to go to Antigravity. It needs the
    // owner's OK for every run, so no automatic first assignment picks it any more (r-20261220-65): GhostCLI takes it, or
    // Claude Code on the PC when it is not safe for a relay. A hand-picked Antigravity task never gets here.
    if (this.antigravityRedirect(spec, runBy)) return this.ghostcliFirstOk(spec) ? "ghostcli" : "claude";
    // Research goes to Gemini first; GhostCLI writes it when Gemini is out of quota or not connected, or the task is
    // marked big, and only when nothing private would leave (Roee, 27.11).
    if (spec.executor === "auto" && runBy === "gemini" && ((this.saved.geminiUntil ?? 0) > this.now() || !this.d.research?.ready() || taskSize(spec) === "L") && this.ghostcliResearchOk(spec)) return "ghostcli";
    return runBy;
  }

  /** Whether an automatic first assignment would have gone to Antigravity (L work, or OpenCode Go cannot take it). */
  private antigravityRedirect(spec: InboxTaskSpec, runBy: Exclude<InboxTaskSpec["executor"], "auto">): boolean {
    return spec.executor === "auto" && runBy === "opencode" && (taskSize(spec) === "L" || !this.d.coder?.ready() || this.oc.enabled === false);
  }

  /** Whether GhostCLI may take this task at its creation: nothing sensitive or private would leave (the failover's relay check). */
  private ghostcliFirstOk(spec: InboxTaskSpec): boolean {
    const f = this.failoverTask({ ...spec, runBy: "ghostcli", branch: branchFor(spec, "ghostcli"), status: "waiting" });
    return f.relayOk && !f.sensitive;
  }

  /** Whether every GhostCLI model in its order (the saved one, else the last list read) cools down after a 429. */
  private ghostcliAllCooling(): number | undefined {
    const cool = this.ghostcliCooldowns();
    const order = this.gc.models.length ? this.gc.models : (this.modelsCache.get("ghostcli")?.list ?? []).filter((m) => relayProviderOf(m));
    if (!order.length || !order.every((m) => cool[m])) return undefined;
    return Math.min(...order.map((m) => cool[m]!));
  }

  /**
   * What each executor can do now, for {@link pickFailover}. The task's own executor counts as out only for a quota
   * reason (used up, capped, rate-limited, cooling down), never for being off or unconnected; any other executor must be
   * fully ready to be a target. Antigravity is a target only while its last reading shows quota left.
   *
   * @param t - The task the rooms are for.
   */
  private failoverRooms(t: InboxTaskView): Partial<Record<InboxTaskView["runBy"], ExecutorRoom>> {
    const now = this.now();
    const midnight = nextUtcMidnight(now);
    const mine = (ex: InboxTaskView["runBy"]) => t.runBy === ex;
    // Antigravity: every model family spent, its plan's stop, or today's cap.
    const agFamilies = (["opus", "sonnet", "flash"] as ModelFamily[]).map((f) => this.saved.familyUntil?.[f] ?? 0);
    const agOut = this.antigravityOut();
    const agUntil = (this.saved.quota?.until ?? 0) > now ? this.saved.quota!.until : agFamilies.every((u) => u > now) ? Math.min(...agFamilies) : this.today().used >= this.s.dailyCap ? midnight : undefined;
    // OpenCode Go: its plan's limit (every model cooling) or today's cap with no free model open; off / no key is not a quota.
    const ocLimit = this.opencodeFamilyUntil();
    const ocCapped = this.ocToday().used >= this.oc.dailyCap && !this.opencodeFreeOpen();
    const ocReady = this.oc.enabled && !!this.d.coder?.ready();
    // GhostCLI: today's cap or every model cooling down; it is a target only while its last check answered.
    // Outside its good hours it is treated like a cooldown until the next allowed band, so failover sends tasks elsewhere.
    const gcHours = this.ghostcliHours().waitingUntil;
    const gcCool = this.ghostcliAllCooling() ?? gcHours;
    const gcCapped = this.gcToday().used >= this.gc.dailyCap;
    const gcReady = this.gc.enabled && !!this.d.coder?.free?.ghostcli?.ready() && this.saved.relayHealth?.ok !== false && (t.kind !== "research" || !!this.d.research?.viaModel);
    // Its last runs all failed (15.12: 0 done, 7 failed, yet ~30 Codex tasks were moved there): never a target then.
    const gcFailing = keepsFailing(this.saved.relayLog, now);
    // Gemini code: today's cap or the model's cooldown after a 429; S/M tasks that are safe for a service that may train.
    const gmUntil = this.geminiCodeUntil();
    const gmCapped = this.geminiCodeToday().used >= this.gcode.dailyCap;
    const gmReady = this.gcode.enabled && !!this.d.coder?.free?.gemini?.ready();
    // Gemini (research): the free key's quota stop.
    const gemUntil = (this.saved.geminiUntil ?? 0) > now ? this.saved.geminiUntil : undefined;
    // Research whose search came back empty: while every web-search backend is blocked, Gemini and GhostCLI (both search through this PC) cannot help;
    // Antigravity searches by itself.
    const searchUntil = t.kind === "research" && t.searchTries && (this.saved.searchUntil ?? 0) > now ? this.saved.searchUntil : undefined;
    const claude = this.claudeBlocked();
    const codexNo = this.d.codex ? this.codexBlocked({ ignoreRun: true }) : undefined;
    const at = (ms: number | undefined) => (ms ? ` till ${hhmmUtc(ms)}` : "");
    const out = (until: number | undefined, reason: string): ExecutorRoom => ({ open: false, reason, ...(until ? { until } : {}) });
    // What is left of a daily allowance, for choosing the target with the most room and for the note.
    const left = (used: number, cap: number): Pick<ExecutorRoom, "left" | "leftText"> => (cap > 0 ? { left: Math.max(0, 1 - used / cap), leftText: `${Math.max(0, cap - used)}/${cap} left` } : {});
    return withLimits({
      antigravity: agOut ? { ...out(agUntil, `is out of quota${at(agUntil)}`), needsTap: true } : { open: mine("antigravity") || this.agQuotaLeft(), needsTap: true, ...left(this.today().used, this.s.dailyCap) },
      opencode: ocLimit || ocCapped ? out(ocLimit ?? midnight, ocLimit ? `plan limit${at(ocLimit)}` : "daily cap reached") : { open: mine("opencode") || ocReady, ...left(this.ocToday().used, this.oc.dailyCap) },
      ghostcli: searchUntil ? { ...out(searchUntil, `web search blocked${at(searchUntil)}`), relay: true } : gcCool || gcCapped ? { ...out(gcCool ?? midnight, gcCool ? (gcCool === gcHours ? `outside its good hours${at(gcCool)}` : `cooling down${at(gcCool)}`) : "daily cap reached"), relay: true } : { open: mine("ghostcli") || gcReady, relay: true, ...left(this.gcToday().used, this.gc.dailyCap), ...(gcFailing ? { failing: true } : {}) },
      "gemini-code": { ...(gmUntil || gmCapped ? out(gmUntil ?? midnight, gmUntil ? `free limit reached${at(gmUntil)}` : "daily cap reached") : { open: mine("gemini-code") || gmReady, ...left(this.geminiCodeToday().used, this.gcode.dailyCap) }), training: true, maxSize: "M" as const },
      gemini: searchUntil ? { ...out(searchUntil, `web search blocked${at(searchUntil)}`), training: true } : gemUntil ? { ...out(gemUntil, `free limit reached${at(gemUntil)}`), training: true } : { open: mine("gemini") || !!this.d.research?.ready(), training: true },
      // The local model has no quota; it takes tasks through the board (self-work). It is the last choice (left 0).
      local: { open: mine("local") || (!!this.d.board && !this.d.selfWorkDown?.()), left: 0 },
      // Claude Code is never a target (not in a fallback order); only whether a task on it is stopped by its limits.
      claude: claude && claude.code === 429 && claude.until ? out(claude.until, `limit reached${at(claude.until)}`) : { open: true },
      // Codex is never a target (not in a fallback order); only whether a task on it is held by its limit or today's cap.
      codex: codexNo && codexNo.code === 429 ? { ...out(codexNo.until, codexNo.until && codexNo.until !== midnight ? `limit reached${at(codexNo.until)}` : "daily cap reached"), relay: true, training: true } : { open: mine("codex"), relay: true, training: true },
      opus: { open: true },
    }, this.saved.limits, now);
  }

  /**
   * Remembers that a provider hit a usage limit (limit-fallback.ts) so no later task starts there before its reset, also
   * after a restart. Only the owner's own provider is ever recorded; a text that is not a limit changes nothing.
   *
   * @param ex - The provider (executor) that answered with the limit.
   * @param text - The error text it gave.
   * @param http - The HTTP status, when known.
   * @returns Whether a limit was recorded.
   */
  private noteLimit(ex: Exclude<InboxTaskView["runBy"], "opus" | "claude">, text: string, http?: number): boolean {
    const hit = detectLimit(text, this.now(), http);
    if (!hit) return false;
    this.saved.limits = rememberLimit(this.saved.limits, ex, hit, this.now());
    return true;
  }

  /** The remembered limits as rows for the page, the chat tool and the connector (ended ones dropped). */
  limitsView(): ReturnType<typeof limitRows> {
    return limitRows(this.saved.limits, this.now(), EXECUTOR_NAMES);
  }

  /** The task as {@link pickFailover} sees it: its size, and the relay, training and security checks on what would be sent. */
  private failoverTask(t: InboxTaskView): FailoverTask {
    const size = taskSize(t);
    const safe = safeForRelay(t);
    const sent = t.kind === "research" ? researchQuestion(t) : this.promptFor(t, t.branch);
    const clean = !scanDiff(sent.split("\n").map((l) => `+${l}`).join("\n"), this.d.me).length;
    const relayOk = safe.ok && clean;
    // The intake mark (stored when the task was added, worked out again when its text changes) decides; no new text scan.
    const sensitive = t.risk === "high" || /security|sensitive/.test(safe.why ?? "") || (isTaskSensitivity(t.sensitivity) ? t.sensitivity.level === "sensitive" : touchesSecurity(t));
    // Roee's rule (28.11): a task without security issues or private data may run on ANY provider, free ones that train
    // on data included. Only a sensitive, private or security-related task (or one the privacy scan flags) keeps the
    // restriction and never goes to a service that may train.
    const trainOk = clean && !sensitive;
    // The count of quota moves restarts once the task has started somewhere after its last move.
    const started = t.startedAt !== undefined && t.startedAt >= (t.movedFrom?.at ?? 0);
    return { kind: t.kind ?? "code", size, risk: t.risk, status: t.status, executor: t.executor, runBy: t.runBy, relayOk, trainOk, sensitive, ...(t.onlyThis || pinnedModel(t) ? { onlyThis: true } : {}), moves: started ? 0 : t.moves ?? 0, ...(t.movedFrom ? { movedFrom: t.movedFrom } : {}) };
  }

  /**
   * The quota failover pass (Roee, 27.11): every task that waits on an executor with no quota now moves to the next one
   * in its order that has quota and may take it (quota-failover.ts), and starts there by the normal rules (Antigravity
   * asks for its Run tap). A hand-picked task moves only with "move my tasks too"; otherwise the PC asks once per stop.
   * Runs after each fetch, each loop tick and each quota stop. A running task never moves.
   */
  private async quotaFailover(): Promise<void> {
    const s = this.s;
    const fo: FailoverSettings = { ...FAILOVER_DEFAULTS, ...s.failover };
    if (!s.enabled || s.paused || this.failingOver) return;
    this.failingOver = true;
    try {
      if (fo.enabled) await this.antigravityToGhostcli();
      if (fo.enabled) await this.failoverPass(fo);
      await this.stalePass(fo);
    } finally {
      this.failingOver = false;
    }
  }

  /** One pass of {@link quotaFailover} (the guard keeps two from running inside each other). */
  private async failoverPass(fo: FailoverSettings): Promise<void> {
    let changed = false;
    // "Ask first": the lead chat asks the owner and nothing moves by itself (provider-rescue.ts).
    if (fo.askFirst) return this.rescueAskPass(fo);
    for (const t of this.saved.tasks) {
      if (t.status !== "waiting" && t.status !== "queued" && t.status !== "deferred-quota") continue;
      if (this.active?.id === t.id || this.codexRuns.has(t.id) || t.unqueued) continue;
      const rooms = this.failoverRooms(t);
      const d = pickFailover(this.failoverTask(t), rooms, fo);
      if (d.action === "move") {
        await this.moveForQuota(t, d.to, d.back, failoverWhy(EXECUTOR_NAMES[t.runBy], rooms[t.runBy], EXECUTOR_NAMES[d.to], rooms[d.to]));
        changed = true;
      } else if (d.action === "stay" && d.why === NO_AUTO_ANTIGRAVITY && t.note !== NO_AUTO_ANTIGRAVITY) {
        // Only Antigravity is left (it needs the owner's OK per run): the task waits, and the board and phone say why.
        t.note = NO_AUTO_ANTIGRAVITY;
        changed = true;
      } else if (d.action === "ask" && (!t.quotaAskAt || this.now() - t.quotaAskAt > 6 * 3_600_000)) {
        t.quotaAskAt = this.now();
        t.note = `${EXECUTOR_NAMES[t.runBy]} is out of quota${d.back ? ` (back at ${hhmmUtc(d.back)})` : ""}; ${EXECUTOR_NAMES[d.to]} has quota: move it with "Who does it" (you picked this executor by hand).`;
        this.d.notify(fromEn(`↪ המכסה של ${EXECUTOR_NAMES[t.runBy]} נגמרה`, `↪ ${EXECUTOR_NAMES[t.runBy]} is out of quota`), fromEn(`${t.id}: ${t.title} · להעביר אל ${EXECUTOR_NAMES[d.to]}?`, `${t.id}: ${t.title} · move it to ${EXECUTOR_NAMES[d.to]}?`), { path: `#/task-inbox/${t.id}`, phone: true, category: "quotas" });
        changed = true;
      }
    }
    if (changed) await this.save();
  }

  /** The questions already asked (rescue key → when), so one stuck state is asked about once per 6 hours. */
  private readonly rescueAsked = new Map<string, number>();

  /**
   * The "ask first" pass of {@link quotaFailover}: plans the moves off stuck providers (out of quota, waiting for Run,
   * failing) by the owner's placement rules and sends ONE question to the lead chat (`move-ask`). It moves nothing: the
   * owner answers in the chat and the move is made with the normal task action.
   *
   * @param fo - The failover settings.
   */
  private rescueAskPass(fo: FailoverSettings): void {
    if (!this.d.forClaude) return;
    const now = this.now();
    for (const [k, at] of this.rescueAsked) if (now - at > 6 * 3_600_000) this.rescueAsked.delete(k);
    const merged: RescuePlan = { proposals: [], held: [] };
    for (const t of this.saved.tasks) {
      if (this.active?.id === t.id) continue;
      const since = Math.max(t.addedAt ?? 0, t.movedFrom?.at ?? 0, t.endedAt ?? 0, t.startedAt ?? 0);
      const one = planRescue([{ ...this.failoverTask(t), id: t.id, title: t.title, ...(since ? { waitedMs: now - since } : {}) }], this.failoverRooms(t), { now, gameRunning: this.d.gameActive?.() === true }, fo);
      merged.held.push(...one.held);
      for (const p of one.proposals) {
        const g = merged.proposals.find((x) => x.from === p.from && x.to === p.to);
        if (g) g.tasks.push(...p.tasks);
        else merged.proposals.push(p);
      }
    }
    const fresh = merged.proposals.filter((p) => !this.rescueAsked.has(rescueKey(p)));
    const text = rescueAsk({ proposals: fresh, held: merged.held });
    if (!text) return;
    for (const p of fresh) this.rescueAsked.set(rescueKey(p), now);
    this.d.forClaude("move-ask", text);
  }

  /**
   * Moves Antigravity tasks that wait too long for the user's Run tap (Settings > Task inbox > "Move tasks that wait for
   * Run too long", default 12 h, 0 = off) to the next automatic executor with quota that may take them. Antigravity itself
   * is never started here: only a task that still waits is moved, so a tap that came first changes nothing. Where it goes
   * follows the backup chain (`staleChain`, default GhostCLI → another available agent → Claude): when no executor step
   * can take it, the `claude` step sends it once to Claude's lead channel (`waited-too-long`) and it keeps waiting where it
   * is, so a later pass can still move it when an executor is free. Private and security tasks only reach that step (see
   * `pickStaleMove`). No notification: the task's note and history say it.
   *
   * @param fo - The failover settings (the order of executors).
   */
  private async stalePass(fo: FailoverSettings): Promise<void> {
    const hours = staleRunHours(this.s.moveStaleHours);
    if (hours <= 0 || fo.askFirst) return;
    const chain = staleChainOf(this.s.staleChain, fo.code);
    const now = this.now();
    let changed = false;
    // Most important category first (task-category.ts), so it is the first to move when the target has room for few.
    for (const t of [...this.saved.tasks].sort((a, b) => categoryRank(categoryOf(a)) - categoryRank(categoryOf(b)))) {
      if (t.runBy !== "antigravity" || t.status !== "waiting" || this.active?.id === t.id || t.unqueued) continue;
      // Waiting since the last time it (re)entered the line; unknown (old tasks without a date): never moved.
      const since = Math.max(t.addedAt ?? 0, t.movedFrom?.at ?? 0, t.endedAt ?? 0, t.startedAt ?? 0);
      if (!since) continue;
      // Sent to Claude after it last (re)entered the line: that step is done for this wait.
      const leadSent = (t.staleLeadAt ?? 0) >= since;
      const d = pickStaleMove(this.failoverTask(t), this.failoverRooms(t), fo, now - since, hours, chain, leadSent);
      if (d.action === "move") await this.moveForQuota(t, d.to, undefined, undefined, { staleHours: hours });
      else if (d.action === "lead" && this.d.forClaude) {
        const ft = this.failoverTask(t);
        this.d.forClaude("waited-too-long", staleLeadText(t, hours, !!ft.sensitive || !ft.relayOk || !ft.trainOk));
        const line = staleMoveLine(hours, "claude");
        t.staleLeadAt = now;
        t.watchLog = [...(t.watchLog ?? []), { at: now, text: line }].slice(-30);
        t.note = `M${line.slice(1)}. Claude takes it from the lead channel; a Run tap here still starts it in Antigravity.`;
        this.log(t, "quota", "info", {}, "sent to Claude's lead channel after waiting for Run");
        changed = true;
      }
    }
    if (changed) await this.save();
  }

  /**
   * Gives a task that turned out to touch private data to Claude (Roee: a task with security issues or private data keeps
   * its restrictions and Claude takes it, never another provider): Claude Code on the PC for code, Claude's own agent
   * for research. It is locked there (its executor is set), and the work kept so far stays on its -partial branch.
   *
   * Also the hand-off of a task too large for its executor, or held by Claude Code's quota guard ({@link claudeHandoffTarget}).
   *
   * @param t - The task (its run just ended, or it was not started).
   * @param why - Why it moves, for its note and log.
   * @param o - `to`: the target (default: Claude Code for code, Claude's own agent for research); `tag`: the log's label.
   */
  private async moveToClaude(t: InboxTaskView, why: string, o: { to?: "claude" | "opus"; tag?: string } = {}): Promise<void> {
    const from = t.runBy;
    const to = o.to ?? (t.kind === "research" ? "opus" : "claude");
    // A set model is never dropped by a move: the task stops and says why.
    const pin = pinnedModel(t);
    if (pin && !(to === "claude" && isClaudeModelId(pin))) return this.refusePinned(t, "רק Claude רשאי לקחת את המשימה עכשיו", `only Claude may take it now (${why})`);
    keepStop(t, this.now(), why);
    this.lines.remove(t.id);
    delete t.boardState;
    t.runBy = to;
    t.executor = to;
    if (t.model && !pinnedModel(t) && !this.offersModel(to, t.model)) delete t.model;
    for (const k of ["retryAt", "autoRetried", "retryByItself", "runAsk", "endedAt", "quotaAskAt", "searchRetry", "failure"] as const) delete t[k];
    t.status = "waiting";
    if (!(t.headSha && t.branch.endsWith("-partial"))) t.branch = branchFor(t, to);
    t.movedFrom = { from, at: this.now() };
    t.resultWritten = false;
    t.note = `Moved to ${to === "opus" ? "Claude's own agent" : EXECUTOR_NAMES[to]}: ${why}. ${to === "claude" ? this.claudeNote() : OPUS_WAIT_NOTE}`;
    t.watchLog = [...(t.watchLog ?? []), { at: this.now(), text: `Moved from ${EXECUTOR_NAMES[from]} to ${to === "opus" ? "Claude's own agent" : EXECUTOR_NAMES[to]}: ${why.slice(0, 200)}` }].slice(-30);
    this.log(t, "handoff", "info", {}, `${o.tag ?? "privacy"}: moved from ${from} to ${to}`);
    await this.save();
    if (to === "claude" && this.cs.askRun) this.makeAsk(t);
    else if (to === "claude") void this.pumpClaude().catch(() => undefined);
  }

  /** Ends a task whose set model cannot run it: failed, with the reason in Hebrew and English (never another model). */
  private async refusePinned(t: InboxTaskView, he: string, en: string): Promise<void> {
    Object.assign(t, { status: "failed" as InboxStatus, endedAt: this.now(), note: pinnedReason(t.model!, he, en) });
    for (const k of ["retryAt", "runAsk"] as const) delete t[k];
    this.rememberFail(t, "failed", this.now());
    await this.save();
  }

  /**
   * The first file the task will likely read, at its base commit, that the privacy guard would stop the run on.
   *
   * @param repo - The project.
   * @param base - The commit or branch the run starts from.
   * @param t - The task.
   */
  private wouldStop(repo: string, base: string, t: InboxTaskView): Promise<{ path: string; what: string } | undefined> {
    return fileStoppingTask(this.gitStrict, repo, repo, base, t);
  }

  /**
   * After a server cut (GhostCLI's or Codex's server answered 502/503/504/52x or cut the answer): not a failure of the
   * task. The next run continues from the work kept so far; it waits (2, 5 min) and goes again; the third cut moves it to
   * another executor when it is not marked sensitive (Roee, 11.12), else it waits 15 min once more and then stops. The
   * count is kept on the task (`serverDrops`), so a restart or the last wait does not start it again from one (14.12:
   * endless retries).
   *
   * @param t - The task whose run was cut (already through finish).
   * @param lane - The executor's name for the notes ("GhostCLI", "Codex").
   */
  private async serverDropped(t: InboxTaskView, lane: string): Promise<void> {
    const tries = (t.serverDrops ?? 0) + 1;
    t.serverDrops = tries;
    const kept = t.pushed && t.branch.endsWith("-partial") ? t.branch : undefined;
    t.handoff = { from: t.runBy, to: t.runBy as HandoffTarget, at: this.now(), ...(kept ? { branch: kept } : {}), note: serverDropNote({ drops: tries, ...(kept ? { branch: kept } : {}), ...(t.summary ? { summary: t.summary } : {}), ...(t.acceptance ? { acceptance: t.acceptance } : {}) }, this.d.me ?? {}) };
    if (tries >= SERVER_DROPS_BEFORE_MOVE && (await this.moveOffGhostcli(t, `its server cut ${tries} runs in a row`))) {
      delete t.serverDrops;
      await this.save();
      return;
    }
    const mins = TRANSIENT_BACKOFF_MIN[tries - 1];
    if (mins !== undefined) {
      Object.assign(t, { status: "deferred-quota" as InboxStatus, retryAt: this.now() + mins * 60_000, note: `שרת ${lane} לא זמין — ננסה שוב בעוד ${mins} דק' / ${lane} server unavailable, retrying in ${mins} min` });
      delete t.endedAt;
      await this.save();
      return;
    }
    // Out of waits and nowhere to move: it stops here for review (the work so far stays on its -partial branch).
    Object.assign(t, { status: "failed" as InboxStatus, note: `שרת ${lane} חתך את המשימה ${tries} פעמים ברצף — נעצרה לבדיקה / ${lane}'s server cut this task ${tries} times in a row: stopped for review.` });
    delete t.retryAt;
    delete t.serverDrops;
    await this.save();
  }

  /**
   * Moves a GhostCLI task to the next executor in its fallback order that may take it (Roee, 11.12): after
   * {@link SERVER_DROPS_BEFORE_MOVE} cut runs in a row. OpenCode Go or a free service come first (they start by themselves); never a task marked sensitive at intake,
   * never one locked to "only this executor". The work kept so far goes with it (the -partial branch and the note at the
   * top of its prompt). LiteLLM and OpenRouter do the same per request (retries, then the next model); here it is per
   * task, because a run is long.
   *
   * @param t - The task (its run just ended).
   * @param why - Why it leaves GhostCLI, for its note and log.
   * @returns Whether it moved.
   */
  private async moveOffGhostcli(t: InboxTaskView, why: string): Promise<boolean> {
    const fo: FailoverSettings = { ...FAILOVER_DEFAULTS, ...this.s.failover };
    const task = this.failoverTask(t);
    if (!fo.enabled || task.sensitive) return false;
    const rooms = { ...this.failoverRooms(t), [t.runBy]: { open: false, reason: why, relay: true } };
    // The user said yes to this move for every task (11.12), so a hand-picked GhostCLI task moves too.
    const d = pickFailover(task, rooms, { ...fo, moveManual: true });
    if (d.action !== "move") return false;
    await this.moveForQuota(t, d.to, undefined, `${EXECUTOR_NAMES[t.runBy]}: ${why}`);
    return true;
  }

  /**
   * Moves one waiting task to another executor because its own is out of quota: like {@link reassign}, but the task's
   * own choice (`executor`) is kept, and `movedFrom` says where it came from and when that one is back. The usage log
   * gets a line, the board item a note.
   *
   * @param t - The task (not running).
   * @param to - The executor with quota left.
   * @param back - When the first executor is expected back (ms), when known.
   */
  private async moveForQuota(t: InboxTaskView, to: FailoverTarget, back?: number, why?: string, stale?: { staleHours: number }): Promise<void> {
    const from = t.runBy;
    const started = t.startedAt !== undefined && t.startedAt >= (t.movedFrom?.at ?? 0);
    t.moves = (started ? 0 : t.moves ?? 0) + 1;
    const via = [...new Set([...(t.movedFrom?.via ?? []), ...(t.movedFrom ? [t.movedFrom.from] : [])])].filter((x) => x !== from).slice(-6);
    this.lines.remove(t.id);
    delete t.boardState;
    t.runBy = to;
    if (t.model && !pinnedModel(t) && !this.offersModel(to, t.model)) delete t.model;
    for (const k of ["retryAt", "autoRetried", "retryByItself", "runAsk", "endedAt", "quotaAskAt", "searchRetry"] as const) delete t[k];
    t.status = to === "local" ? "queued" : "waiting";
    if (!(t.headSha && t.branch.endsWith("-partial") && to !== "gemini" && to !== "local")) t.branch = branchFor(t, to);
    // A remembered usage limit of the provider it leaves: the line says so, and the row shows it (limit-fallback.ts).
    const hit = stale ? undefined : this.saved.limits?.[from as keyof LimitMemory];
    const limit = hit && limitUntil(this.saved.limits, from, this.now()) ? hit.kind : undefined;
    t.movedFrom = { from, at: this.now(), ...(limit ? { limit } : {}), ...(back ? { back } : {}), ...(via.length ? { via } : {}), ...(stale ? { reason: "stale-run" as const, waitedHours: stale.staleHours } : {}) };
    t.resultWritten = false;
    // A stale-Run move (no quota involved): the history line says how long it waited and where it went.
    const staleLine = stale ? staleMoveLine(stale.staleHours, to) : undefined;
    if (staleLine) t.watchLog = [...(t.watchLog ?? []), { at: this.now(), text: staleLine }].slice(-30);
    const line = staleLine ? `M${staleLine.slice(1)}.` : limit ? `${limitSwitchLine(EXECUTOR_NAMES[from], EXECUTOR_NAMES[to], back, limit)}.` : why ? `Moved to ${EXECUTOR_NAMES[to]}: ${why}.` : `Moved from ${EXECUTOR_NAMES[from]}: quota${back ? `, back at ${hhmmUtc(back)}` : ""}.`;
    // The reason under the provider it leaves (a stale-Run move is no stop).
    if (!stale) {
      t.runBy = from;
      keepStop(t, this.now(), line);
      t.runBy = to;
    }
    t.note = `${line} ${to === "antigravity" ? "Antigravity runs it after your Run." : to === "local" ? "Self-work takes it from the task board." : `${EXECUTOR_NAMES[to]} runs it by itself.`}`;
    this.log(t, "quota", "info", back ? { backInMinutes: Math.max(0, Math.round((back - this.now()) / 60_000)) } : {}, `moved from ${from} to ${to}`);
    if (t.boardId) await this.d.board?.change("kesher", to === "local" ? [{ op: "reopen", id: t.boardId }, { op: "edit", id: t.boardId, size: "small", forKesher: true }] : [{ op: "note", text: line, task: t.boardId }]).catch(() => undefined);
    await this.save();
    // No notice for a move (Roee, 30.11: moved tasks must not reach the phone); the task's note and log say it.
    if (to === "antigravity") this.makeAsk(t);
    else if (to === "gemini") void this.pumpGemini().catch(() => undefined);
    else if (to === "opencode") void this.pumpOpencode().catch(() => undefined);
    else if (to === "ghostcli") void this.pumpGhostcli().catch(() => undefined);
    else if (to === "gemini-code") void this.pumpGeminiCode().catch(() => undefined);
  }

  /**
   * Where the work of executors that are out of quota went: one entry per task moved off it that has not ended
   * (for the hub's Quotas page).
   *
   * @returns The moves, newest first, at most 40.
   */
  async quotaMoves(): Promise<Array<{ from: InboxTaskView["runBy"]; to: InboxTaskView["runBy"] }>> {
    await this.current();
    return this.saved.tasks
      .filter((t) => t.movedFrom && !isEnded(t.status))
      .sort((a, b) => b.movedFrom!.at - a.movedFrom!.at)
      .slice(0, 40)
      .map((t) => ({ from: t.movedFrom!.from, to: t.runBy }));
  }

  /**
   * Reads the queue file once; a run cut off by a restart is marked failed (its worktree stays for a look). Calls that
   * come while the first read is out wait for it (06.12: an add during the first read went into the empty list, and
   * the read then replaced the list without it).
   */
  private load(): Promise<void> {
    return (this.loading ??= this.loadOnce());
  }

  private loading: Promise<void> | undefined;

  private async loadOnce(): Promise<void> {
    this.loaded = true;
    try {
      const raw = JSON.parse(await this.store.read()) as Saved;
      this.saved = { tasks: Array.isArray(raw.tasks) ? raw.tasks : [], today: raw.today ?? { date: "", used: 0 }, ...(raw.quota ? { quota: raw.quota } : {}), ...(Array.isArray(raw.stepRules) && raw.stepRules.length ? { stepRules: stepRulesOf(raw.stepRules) } : {}), ...(raw.geminiUntil ? { geminiUntil: raw.geminiUntil } : {}), ...(raw.searchUntil ? { searchUntil: raw.searchUntil } : {}), ...(raw.opencode ? { opencode: raw.opencode } : {}), ...(raw.ghostcli ? { ghostcli: raw.ghostcli } : {}), ...(raw.ghostcliBusy && [raw.ghostcliBusy.refusals, raw.ghostcliBusy.at, raw.ghostcliBusy.until].every(Number.isFinite) ? { ghostcliBusy: raw.ghostcliBusy } : {}), ...(raw.geminiCode ? { geminiCode: raw.geminiCode } : {}), ...(raw.geminiChat ? { geminiChat: raw.geminiChat } : {}), ...(raw.claude ? { claude: raw.claude } : {}), ...(raw.codex ? { codex: raw.codex } : {}), ...(Array.isArray(raw.codexLog) ? { codexLog: raw.codexLog } : {}), ...(raw.free ? { free: raw.free } : {}), ...(raw.lastFetch ? { lastFetch: raw.lastFetch } : {}), ...(Array.isArray(raw.closedIds) ? { closedIds: raw.closedIds } : {}), ...(Array.isArray(raw.builtIds) ? { builtIds: raw.builtIds } : {}), ...(raw.idSeq && typeof raw.idSeq.day === "string" && Number.isFinite(raw.idSeq.n) ? { idSeq: raw.idSeq } : {}), ...(Array.isArray(raw.relayLog) ? { relayLog: raw.relayLog } : {}), ...(raw.relayHealth ? { relayHealth: raw.relayHealth } : {}), ...(raw.relayHours?.bands?.length === 8 ? { relayHours: raw.relayHours } : {}), ...(raw.batch ? { batch: cleanBatchSaved(raw.batch) } : {}), ...restoredSaved(raw, this.now()) };
    } catch (error) {
      // A damaged queue file is kept aside: the next save writes over it.
      if ((error as NodeJS.ErrnoException).code !== "ENOENT") await copyFile(this.d.file, `${this.d.file}.damaged-${Date.now()}`).catch(() => undefined);
      this.saved = { tasks: [], today: { date: "", used: 0 } };
    }
    for (const t of this.saved.tasks) this.changeSig.set(t.id, changeSigOf(t));
    for (const t of this.saved.tasks) {
      // Before 27.11 a GhostCLI task was an OpenCode task pinned to the relay: it is GhostCLI's own task now.
      if (ghostcliCompat(t.runBy, t.model) === "ghostcli") {
        t.runBy = "ghostcli";
        if (t.executor === "opencode") t.executor = "ghostcli";
        if (t.model === RELAY_PIN) delete t.model;
      }
      // Queued before the mark was saved: the note says so (the last one is what an earlier restart wrote over it).
      if (t.runBy === "claude" && !t.queuedByUser && /^(Next for Claude Code|Queued for Claude Code|The queue was cleared when KesherAI restarted)/.test(t.note ?? "")) {
        t.queuedByUser = true;
        t.note = "Next for Claude Code.";
      }
      // The user's Queue tap is still their start after a restart: no Run ask is waited for.
      if (t.queuedByUser) {
        this.byHand.add(t.id);
        if (t.runBy === "claude") delete t.runAsk;
      }
      // Cut off before its chat was known to have opened: back to waiting, for the user to run or move again.
      if (t.status === "skipped" && t.note === MOVING_NOTE) {
        t.status = t.runBy === "local" || t.runBy === "opus" ? "queued" : "waiting";
        delete t.endedAt;
        t.note = "KesherAI restarted while it was moved to a chat; look for the chat before you run it again.";
      }
      if (t.status === "running" || t.status === "needs-approval") {
        // Cut off by a restart, not by the agent: back in line where it was (creation order), ready for Run again.
        t.status = t.runBy === "local" ? "queued" : "waiting";
        // Its work so far is saved and continued at the next start (salvageCut), not started again from zero (Roee 14.12).
        if (t.status === "waiting" && t.startedAt && t.branch && validBranchName(t.branch) && t.runBy !== "gemini-chat") t.cutOff = t.branch;
        t.note = t.runBy === "opencode" || t.runBy === "ghostcli" || t.runBy === "gemini-code" || t.runBy === "codex" || (t.runBy === "claude" && (t.queuedByUser || !this.cs.askRun)) ? "KesherAI restarted during the run; it starts again by itself and continues from what it had done." : "KesherAI restarted during the run; it is back in line — press Run again (it continues from what it had done).";
        delete t.pending;
        if (countRestartCut(t)) {
          Object.assign(t, { status: "failed" as InboxStatus, endedAt: this.now(), note: RESTART_LOOP_NOTE });
          this.byHand.delete(t.id);
          delete t.queuedByUser;
          this.d.notify(fromEn("✗ משימה נעצרה: KesherAI הופעלה מחדש שוב ושוב בזמן שרצה", "✗ Task stopped: KesherAI kept restarting while it ran"), `${t.id}: ${t.title}`, { path: `#/task-inbox/${t.id}`, phone: true, category: "bigTasks" });
        }
      } else if (!t.queuedByUser && t.note?.startsWith("Queued") && RUNNABLE.has(t.status)) {
        // The line was in memory only: it is gone, the task waits for Run again.
        t.note = "The queue was cleared when KesherAI restarted; press Run again.";
      }
      // An open ask does not survive a restart either (its answer would start a task nobody is waiting on).
      if (t.runAsk?.next) delete t.runAsk;
    }
    // Tasks from before the categories: classified once from their words and saved (a category set by hand stays).
    let categorized = false;
    for (const t of this.saved.tasks) {
      if (!isTaskCategory(t.category)) {
        t.category = classifyCategory(t);
        categorized = true;
      }
    }
    // Tasks from before the sensitivity chip, and any whose text changed outside the app: worked out again and saved.
    let sorted = false;
    for (const t of this.saved.tasks) if (this.refreshSensitivity(t)) sorted = true;
    if (categorized || sorted) await this.save().catch(() => undefined);
    // Research that failed only because the web search found nothing (before the search retry): back once, by itself.
    requeueSearchFailures(this.saved.tasks, this.now());
    // Starts that failed on a left-over branch (fixed 2026-11-30): back in their line once, by themselves.
    this.branchRequeue = requeueBranchFailures(this.saved.tasks);
    // Tasks that ended before failures were tracked: classified once from their notes, so the panel is not empty.
    backfillFailures(this.saved.tasks, this.now());
    // Design tasks opened twice for one screen before the duplicate guard: folded into the oldest (06.12).
    await this.foldDuplicateDesigns();
    // Runs that ended before this start are already in the run-results store (or predate it).
    for (const t of this.saved.tasks) if (isEnded(t.status) && t.startedAt !== undefined) this.runSeen.set(t.id, t.startedAt);
  }

  private readonly listeners = new Set<() => void>();

  /**
   * Calls back after every change of the queue (the hub's live agent activity watches it).
   *
   * @param cb - The callback (must not throw).
   * @returns A function that stops it.
   */
  onChange(cb: () => void): () => void {
    this.listeners.add(cb);
    return () => this.listeners.delete(cb);
  }

  /**
   * An executor's queued task ids in line order ({@link lineOrder}, Roee 18.12): by category first (a tap and an urgent
   * task goes first only inside its category, r-20261220-10), then the dispatcher's rank (D4), then the oldest created (Roee, 2026-11-22). A task the dispatcher has not
   * ranked yet still gets its category's place, not the end of the line.
   */
  private ordered(ex: QueueExecutor): string[] {
    const inLine = new Set(this.lines.ids(ex));
    return this.inLineOrder(this.saved.tasks.filter((t) => inLine.has(t.id))).map((t) => t.id);
  }

  /** A task as {@link lineOrder} needs it: its category (the title's number first), the user's tap, urgent, the dispatcher's rank. */
  private lineInput(t: InboxTaskView): LineInput {
    const rank = this.dc.on ? this.orderCache.get(t.id)?.rank : undefined;
    return { id: t.id, category: categoryOf(t), ...(categoryIsGuessed(t) ? { guessed: true } : {}), ...(t.queuedByUser ? { tapped: true } : {}), ...(t.priority === "high" ? { urgent: true } : {}), ...(rank !== undefined ? { rank } : {}), ...(t.addedAt ? { addedAt: t.addedAt } : {}) };
  }

  /** Tasks in their executor's line order (Roee 18.12): by category, not by where they sit in the queue file. */
  private inLineOrder(tasks: InboxTaskView[]): InboxTaskView[] {
    const by = new Map(tasks.map((t) => [t.id, t]));
    return lineOrder(tasks.map((t) => this.lineInput(t))).map((x) => by.get(x.id)!);
  }

  /** The next queued task of an executor (the oldest created, or the dispatcher's first), taken out of its line. */
  private takeHead(ex: QueueExecutor): string | undefined {
    const id = this.ordered(ex)[0] ?? this.lines.first(ex);
    if (id && this.dc.on) {
      const inLine = new Set(this.lines.ids(ex));
      const old = this.saved.tasks.find((t) => inLine.has(t.id));
      if (old && old.id !== id) this.logOrder(id);
    }
    if (id) this.lines.remove(id);
    return id;
  }

  /**
   * The next task to start among those `pred` accepts: the first in the queue file (oldest created) while the
   * dispatcher is off, exactly as before; while it is on, the one its order ranks first (unranked ones after, oldest
   * first), except a task the user queued to go next. A pick that differs from the old one writes a log row.
   *
   * @param pred - Which tasks may start now.
   */
  private pickNext(pred: (t: InboxTaskView) => boolean): InboxTaskView | undefined {
    const can = this.saved.tasks.filter((t) => !t.unqueued && pred(t));
    const first = can[0];
    if (!first) return undefined;
    // Every executor's line goes by category (Roee 18.12): the user's own "Queue" tap first, then
    // 0a, 0b, 0c, 1 … 17 (urgent first inside one category), the dispatcher's rank, then the oldest (lineOrder).
    const best = this.inLineOrder(can)[0] ?? first;
    if (best !== first && this.dc.on && !best.queuedByUser) this.logOrder(best.id);
    return best;
  }

  /**
   * Recomputes the dispatcher's order of the waiting tasks (D4): each gets its D2 score for the executor that will run
   * it and that executor's room, then {@link orderQueue}. Off: the order is cleared (today's order holds).
   */
  private async refreshOrder(): Promise<void> {
    const dc = this.dc;
    if (!dc.on) {
      this.orderCache.clear();
      return;
    }
    const stats = await this.dispatchStats().catch(() => [] as DispatchStat[]);
    const hours = await this.dispatchHours().catch(() => [] as DispatchHourStat[]);
    const fo: FailoverSettings = { ...FAILOVER_DEFAULTS, ...this.s.failover };
    const inputs: OrderInput[] = [];
    for (const t of this.saved.tasks) {
      if (t.status !== "waiting" && t.status !== "queued" && t.status !== "deferred-quota") continue;
      if (this.active?.id === t.id || this.codexRuns.has(t.id)) continue;
      const rooms = this.failoverRooms(t);
      const r = scoreExecutors({ ...this.failoverTask(t), cls: taskClassOf(t) }, stats, rooms, fo, { explore: dc.exploration }, hours);
      const pick = r.picks.find((p) => p.executor === t.runBy);
      // An executor outside the scorer's list (Claude's own agent, Claude Code by hand) counts at the prior's middling rate.
      const pickReason: DispatchText = pick?.reason ?? { he: `${EXECUTOR_NAMES[t.runBy]}: נבחר ביד`, en: `${EXECUTOR_NAMES[t.runBy]}: picked by hand` };
      const room = rooms[t.runBy] ?? { open: true };
      inputs.push({ id: t.id, category: categoryOf(t), ...(t.priority ? { priority: t.priority } : {}), ...(t.addedAt ? { addedAt: t.addedAt } : {}), score: pick?.score ?? 0.5, room: { open: room.open, ...(room.left !== undefined ? { left: room.left } : {}) }, pickReason });
    }
    this.orderCache = new Map(orderQueue(inputs, this.now()).map((e) => [e.id, e]));
  }

  /** Logs that a task starts out of today's order (once per task per half hour). */
  private logOrder(id: string): void {
    const e = this.orderCache.get(id);
    const t = this.saved.tasks.find((x) => x.id === id);
    const now = this.now();
    if (!e || !t || now - (this.orderLogged.get(id) ?? 0) < 30 * 60_000) return;
    this.orderLogged.set(id, now);
    if (this.orderLogged.size > 500) this.orderLogged.clear();
    void this.d.dispatchLog?.append({ at: now, what: "order", id, executor: t.runBy, score: e.value, reason: e.reason.en, excluded: [] });
  }

  /**
   * The executor for a new "auto" task while the dispatcher is on (D4): the scorer's top pick. The hard rules hold
   * (inside {@link scoreExecutors}: Claude never picked by itself, security-sensitive or private tasks only to
   * Antigravity, out of quota excluded). A routing-table pick outside the scorer's list (Claude's own agent) and a tie
   * with the routing table's pick keep the routing table. Each decision writes a log row.
   *
   * @param spec - The task (executor "auto").
   * @param routed - The routing table's pick ({@link routeFor}).
   * @returns The executor.
   */
  private async autoPick(spec: InboxTaskSpec, routed: Exclude<InboxTaskSpec["executor"], "auto">): Promise<Exclude<InboxTaskSpec["executor"], "auto">> {
    if (routed === "claude" || routed === "opus") return routed;
    const view: InboxTaskView = { ...spec, runBy: routed, branch: branchFor(spec, routed), status: "waiting" };
    const fo: FailoverSettings = { ...FAILOVER_DEFAULTS, ...this.s.failover };
    const stats = await this.dispatchStats().catch(() => [] as DispatchStat[]);
    const hours = await this.dispatchHours().catch(() => [] as DispatchHourStat[]);
    const rooms = this.failoverRooms(view);
    const score = (cls: ReturnType<typeof taskClassOf>) => scoreExecutors({ ...this.failoverTask(view), cls }, stats, rooms, fo, { explore: this.dc.exploration }, hours);
    // The small CPU model (D3), only when the setting names one: it can classify, break a near-tie among the scorer's
    // allowed top two and write the reason. Off (default): the plain scorer, exactly as before.
    const asker = this.dc.model ? await this.dispatchAsker(this.dc.model) : undefined;
    const dec = await asker?.decide({ title: spec.title, ...(spec.goal ? { goal: spec.goal } : {}) }, taskClassOf(view), score);
    const r = dec?.ranking ?? score(taskClassOf(view));
    const top = r.picks[0];
    const kept = r.picks.find((p) => p.executor === routed);
    const byModel = dec?.executor ? r.picks.find((p) => p.executor === dec.executor) : undefined;
    const chosen = byModel ?? (!top || (kept && kept.score >= top.score) ? kept ?? { executor: routed, score: 0, reason: { he: "", en: "no executor may take it now; the routing table's pick waits" } } : top);
    const to = chosen.executor as Exclude<InboxTaskSpec["executor"], "auto">;
    // The model's reason only describes the executor it was shown as the scorer's pick or its own tie-break choice.
    const fits = !!byModel || chosen === top;
    const at = this.now();
    const write = (why: DispatchText | undefined): void =>
      void this.d.dispatchLog?.append({ at, what: "assign", id: spec.id, executor: to, score: chosen.score, reason: why?.en ?? chosen.reason.en, ...(why ? { reasonHe: why.he } : {}), excluded: r.excluded });
    // A clear win's reason comes after the decision (the task does not wait for it): its row is written then, with the
    // decision's time, or with the scorer's own reason when the model failed or ran out of time.
    if (dec?.later) void dec.later.then((w) => write(fits ? w : undefined));
    else write(fits ? dec?.reason : undefined);
    return to;
  }

  /** The small model's asker for a model file (D3), or undefined when there is no engine for it. It pauses while the PC is busy. */
  private async dispatchAsker(model: string): Promise<DispatchAsk | undefined> {
    const m = this.d.dispatchModel;
    if (!m) return undefined;
    const ask = await m.ask(model, this.dc.threads).catch(() => undefined);
    return ask ? new DispatchAsk({ ask, paused: () => this.busyNow(), now: () => Date.now(), reasonLater: true }) : undefined;
  }

  /**
   * Measures a small CPU model as the dispatcher's helper (POST /api/task-inbox/dispatch/measure): 10 fixed sample
   * tasks through it. Refused while the PC is busy, since it would take the game's processor.
   *
   * @param model - A GGUF file name in the models folder.
   * @returns Time per pick (p50/p95), peak memory, how many answers parsed.
   */
  async dispatchMeasure(model: string): Promise<DispatchMeasure> {
    const m = this.d.dispatchModel;
    if (!m) throw new Error("The dispatcher's model needs the engine on this computer.");
    // One at a time: each measure loads a model and runs 10 questions on the processor.
    if (this.measuring) throw new Error("A measure is already running; wait for it to finish.");
    this.measuring = true;
    try {
      if (await this.busyNow()) throw new Error("The PC is busy (a game or a heavy program); measure when it is free.");
      const threads = this.dc.threads;
      const ask = await m.ask(model, threads);
      if (!ask) throw new Error("Install the engine first (Models → Chat), and put the model file in the models folder.");
      return await measureDispatch(ask, { model, threads, peakRssMb: m.peakRssMb });
    } finally {
      this.measuring = false;
    }
  }

  /** The newest decision-log rows, newest first (GET /api/task-inbox/dispatch/log; none without a log). */
  async dispatchLogRows(limit?: number): Promise<DispatchLogRow[]> {
    return this.d.dispatchLog ? this.d.dispatchLog.newest(limit) : [];
  }

  /** A copy of a task with its place in the user's line (never stored). */
  private withPlace<T extends InboxTaskView>(t: T, places?: Map<string, { rank: number; reason: DispatchText }>): T {
    // A task kept for Claude's own agent never runs here: the page says so, whatever its note was before.
    if (t.runBy === "opus" && t.status === "queued") t = { ...t, note: OPUS_WAIT_NOTE };
    const ex: QueueExecutor | undefined = t.runBy === "antigravity" || t.runBy === "local" ? t.runBy : undefined;
    const queued = ex && this.lines.has(t.id) ? this.ordered(ex).indexOf(t.id) + 1 : 0;
    // Its place in its executor's line and why (category, urgent, tapped), on waiting rows only.
    const line = (places ?? this.linePlaces([t.runBy])).get(t.id);
    // The dispatcher's own reason (D4: its score, "GhostCLI: 9/10 succeeded") when it ranked the task; the place is the line's.
    const d = this.dc.on ? this.orderCache.get(t.id) : undefined;
    const o = line && d ? { rank: line.rank, reason: d.reason } : line;
    return { ...t, category: categoryOf(t), ...(queued ? { queued } : {}), ...(o ? { order: o } : {}) };
  }

  /**
   * Every waiting task's place: `rank` in the whole inbox ({@link lineOrder} over all waiting tasks, so the Task inbox
   * lists them by category), and a reason with its place in its own executor's line, e.g. "#3 in GhostCLI's line:
   * category 0a autonomy". The Task inbox rows and the lead chat's task list show it.
   *
   * @param only - Only these executors' tasks (absent: all).
   */
  private linePlaces(only?: readonly string[], fromKesherd?: KesherdLine): Map<string, { rank: number; reason: DispatchText }> {
    const waiting = this.waitingTasks(only);
    const inputs = waiting.map((t) => this.lineInput(t));
    const runBy = new Map(waiting.map((t) => [t.id, t.runBy as string]));
    const seen = new Map<string, number>();
    const out = new Map<string, { rank: number; reason: DispatchText }>();
    // kesherd's order only while the line is still the one it was asked about.
    const byId = new Map(inputs.map((x) => [x.id, x]));
    const line = fromKesherd && fromKesherd.asked === JSON.stringify(inputs) ? fromKesherd.ids.map((id) => byId.get(id)!) : lineOrder(inputs);
    line.forEach((x, i) => {
      const ex = runBy.get(x.id) ?? "";
      const place = (seen.get(ex) ?? 0) + 1;
      seen.set(ex, place);
      const name = ex in EXECUTOR_NAMES ? EXECUTOR_NAMES[ex as keyof typeof EXECUTOR_NAMES] : ex;
      out.set(x.id, { rank: i + 1, reason: lineReason(x, place, name) });
    });
    return out;
  }

  /** The tasks that have a place in a line: waiting, queued or out of quota, and not the running one. */
  private waitingTasks(only?: readonly string[]): InboxTaskView[] {
    return this.saved.tasks.filter((t) => (t.status === "waiting" || t.status === "queued" || t.status === "deferred-quota") && this.active?.id !== t.id && (!only || only.includes(t.runBy)));
  }

  /** The whole line in kesherd's order, when it is on and answers; else undefined. */
  private async kesherdLine(): Promise<KesherdLine | undefined> {
    let asked = "";
    const pending = this.d.lineOrder?.(() => {
      const inputs = this.waitingTasks().map((t) => this.lineInput(t));
      asked = JSON.stringify(inputs);
      return inputs;
    });
    // Off: no extra wait, the list is as it always was.
    if (!pending) return undefined;
    const ids = await pending.catch(() => undefined);
    return ids && { asked, ids };
  }

  /** The tasks as they are now, oldest first, without their diffs; each waiting one with its place in its line. */
  async list(): Promise<InboxTaskView[]> {
    await this.current();
    const places = this.linePlaces(undefined, await this.kesherdLine());
    return this.saved.tasks.map(({ diff: _d, ...t }) => this.withPlace(t, places));
  }

  /** Writes the queue file (one write at a time, write then rename). */
  private save(): Promise<void> {
    const stamp = this.now();
    for (const t of this.saved.tasks) {
      // A run that ended, on whatever path, ends the row of restart cuts.
      if (t.endedAt) delete t.restartCuts;
      const sig = changeSigOf(t);
      if (this.changeSig.get(t.id) !== sig) {
        this.changeSig.set(t.id, sig);
        t.updatedAt = stamp;
      }
    }
    for (const cb of this.listeners) cb();
    this.noteRunEnds();
    this.noteClosedAsks();
    const over = [...this.myClaims].some((item) => !this.startingClaims.has(item) && !this.saved.tasks.some((t) => itemOf(t) === item && this.holdsItem(t)));
    if (over) void this.settleClaims();
    // A burst of saves while a write is out shares one next write, which takes the queue as it is when it starts: the
    // file (up to 300 tasks with their diffs and reports, several MB) is serialized once per write, not once per call
    // (06.12: dozens of saves a minute held the server's loop up). Every caller still settles only after a write that
    // started after its call.
    if (this.nextSave) return this.nextSave;
    const next = this.saving.then(async () => {
      this.nextSave = undefined;
      // Under the file's lock and over its text as it is now: another writer's change is taken, not written over.
      const merged = await this.store.write(this.saved);
      if (merged) this.tookOver(merged.taken);
    }).catch(() => undefined);
    this.nextSave = next;
    this.saving = next;
    return next;
  }

  /**
   * The queue with another writer's saves in it, before anything is shown or decided; a stat when none came. The runner
   * keeps no queue of its own beside the file: {@link saved} is the file as last read, checked here by every entry.
   */
  private async current(): Promise<void> {
    await this.load();
    if (this.store.changed()) await this.reread();
  }

  /** The Claude Code and Codex checks running behind a page view. */
  private claudeRecheck: Promise<void> | undefined;
  private codexRecheck: Promise<void> | undefined;

  /** Takes another writer's changes of the queue file now, before a decision about what to start. */
  private reread(): Promise<void> {
    const next = this.saving.then(async () => {
      const merged = await this.store.refresh(this.saved);
      if (merged) this.tookOver(merged.taken);
    }).catch(() => undefined);
    this.saving = next;
    return next;
  }

  /**
   * The one way a start is decided: under the queue file's lock, another writer's changes are taken, and only a task
   * that is still there, still this executor's, still startable and not run since is marked by `take`, and written
   * before anyone else can read the queue. So two writers never start one task.
   *
   * @param t - The task.
   * @param runBy - The executor that is about to run it.
   * @param startedAt - The task's `startedAt` when this start was decided on: another value means it ran meanwhile.
   * @param take - Sets "running" (and what goes with it) on the task; false (with nothing changed) refuses the start.
   * @returns False when it must not start: changed meanwhile, or the file could not be written (the task is as before,
   *   and the answer comes after a pause so a pump does not spin on it).
   */
  private claim(t: InboxTaskView, runBy: InboxTaskView["runBy"], startedAt: number | undefined, take: () => unknown): Promise<boolean> {
    return this.withSharedClaim(t, () => this.claimHere(t, runBy, startedAt, take));
  }

  /**
   * Runs a start only while this runner holds the task's item in the shared list; without a list, just the start.
   *
   * @returns False when another holds the item (the task leaves the queue with a note), when the claim could not be
   *   written (the task is as before; answered after a pause), or when `start` refused.
   */
  private async withSharedClaim(t: InboxTaskView, start: () => Promise<boolean>): Promise<boolean> {
    const item = itemOf(t);
    // A part turns the list on by itself: its claim makes `claims/` on the inbox branch.
    if (!(await this.claims.enabled()) && !(partIdOf(item) && (await this.claims.branchThere()))) return start();
    this.startingClaims.add(item);
    try {
      const got = await this.claims.claim(item, { branch: t.branch, task: t.id }).catch((e: unknown) => void console.warn(`[task-inbox] ${t.id} not started, the claim could not be written: ${(e as Error).message.slice(0, 200)}`));
      if (!got) {
        await new Promise<void>((done) => setTimeout(done, this.d.claimRetryMs ?? 15_000));
        return false;
      }
      if (!got.ok) {
        t.unqueued = true;
        t.note = takenText(got, "לכן לא התחילה", "so it was not started");
        this.lines.remove(t.id);
        await this.save();
        return false;
      }
      this.myClaims.add(item);
      return await start();
    } finally {
      this.startingClaims.delete(item);
    }
  }

  /** The tasks that keep an item taken: running, asking, or on self-work's board. */
  private holdsItem(t: InboxTaskView): boolean {
    if (t.status === "running" || t.status === "needs-approval" || t.status === "waiting-batch") return true;
    return t.runBy === "local" && t.status === "queued" && (t.boardState === "open" || t.boardState === "claimed");
  }

  /** Ends this runner's claims whose run is over, and renews the ones still running. */
  private settleClaims(): Promise<void> {
    this.settling = this.settling
      .then(async () => {
        if (!(await this.claims.enabled())) return;
        for (const e of await this.claims.held()) {
          if (this.startingClaims.has(e.item)) continue;
          const same = this.saved.tasks.filter((t) => itemOf(t) === e.item && (!e.task || t.id === e.task));
          if (same.some((t) => this.holdsItem(t))) {
            if (e.until - this.now() < CLAIM_LEASE_MS / 2) await this.claims.claim(e.item, { ...(e.task ? { task: e.task } : {}) });
            continue;
          }
          const last = same.sort((a, b) => (b.startedAt ?? 0) - (a.startedAt ?? 0))[0];
          await this.claims.finish(e.item, last?.built ? "merged" : last?.status === "done" || last?.pushed ? "built" : "open", { ...(last?.branch ? { branch: last.branch } : {}) });
          this.myClaims.delete(e.item);
        }
      })
      .catch((e: unknown) => console.warn(`[task-inbox] claim list: ${(e as Error).message.slice(0, 200)}`));
    return this.settling;
  }

  private async claimHere(t: InboxTaskView, runBy: InboxTaskView["runBy"], startedAt: number | undefined, take: () => unknown): Promise<boolean> {
    let before: InboxTaskView | undefined;
    let failed = false;
    await this.underLock(() => {
      if (!this.saved.tasks.includes(t) || t.runBy !== runBy || !RUNNABLE.has(t.status) || t.startedAt !== startedAt || t.unqueued) return;
      before = structuredClone(t);
      if (take() === false) before = undefined;
    }).catch((e: unknown) => {
      failed = true;
      if (before) {
        for (const k of Object.keys(t)) delete (t as unknown as Record<string, unknown>)[k];
        Object.assign(t, before);
      }
      console.warn(`[task-inbox] ${t.id} not started, the queue file could not be written: ${(e as Error).message.slice(0, 200)}`);
    });
    if (failed) await new Promise<void>((done) => setTimeout(done, this.d.claimRetryMs ?? 15_000));
    else if (!before) console.info(`[task-inbox] ${t.id} changed before its start; it was not started.`);
    return !failed && before !== undefined;
  }

  /**
   * Takes another writer's changes and lets `decide` change the queue, both under the file's lock, then writes it.
   *
   * @param decide - Runs on the newest queue; no other writer can decide on the same one.
   * @throws Error when the file could not be written (what `decide` changed is then still in memory: undo it).
   */
  private underLock(decide: () => void): Promise<void> {
    const next = this.saving.then(async () => {
      await this.store.write(this.saved, (merged) => {
        if (merged) this.tookOver(merged.taken);
        decide();
      });
    });
    this.saving = next.catch(() => undefined);
    return next;
  }

  /** Notes another writer's tasks as they came, so they are not stamped or counted as a change made here. */
  private tookOver(ids: readonly string[]): void {
    for (const t of this.saved.tasks) {
      if (!ids.includes(t.id)) continue;
      this.changeSig.set(t.id, changeSigOf(t));
      if (isEnded(t.status) && t.startedAt !== undefined) this.runSeen.set(t.id, t.startedAt);
      if (t.queuedByUser) this.byHand.add(t.id);
    }
    this.forgetGone();
    this.noteClosedAsks();
    for (const cb of this.listeners) cb();
  }

  /**
   * After another writer's changes: a task that is gone, may not start any more or changed executor leaves its line, and
   * nothing is kept about a removed one.
   */
  private forgetGone(): void {
    const by = new Map(this.saved.tasks.map((t) => [t.id, t]));
    for (const ex of QUEUE_EXECUTORS) {
      for (const id of this.lines.ids(ex)) {
        const t = by.get(id);
        if (!t || t.runBy !== ex || t.unqueued || !RUNNABLE.has(t.status)) this.lines.remove(id);
      }
    }
    for (const kept of [this.changeSig, this.runSeen, this.orderCache, this.byHand]) {
      for (const id of kept.keys()) if (!by.has(id)) kept.delete(id);
    }
  }

  /** The write that has not started yet (later saves join it), or undefined. */
  private nextSave: Promise<void> | undefined;

  /**
   * Tells which asks ended since the last save (every path that ends an ask saves, or ends a message ask), so their
   * phone notifications are cleared and their buttons say "Already answered".
   */
  private noteClosedAsks(): void {
    const open = new Set([...this.saved.tasks.flatMap((t) => (t.runAsk ? [t.runAsk.requestId] : [])), ...this.messageAsks.keys()]);
    const closed = [...this.openAskIds].filter((id) => !open.has(id));
    this.openAskIds = open;
    if (closed.length) this.d.asksClosed?.(closed);
  }

  /**
   * The phone notification's ask for a task's open run ask (see {@link InboxAskNote}).
   *
   * @param t - The task (its `runAsk` must be set).
   * @returns The ask, or undefined when the task has none.
   */
  private askNote(t: InboxTaskView): InboxAskNote | undefined {
    return t.runAsk ? { requestId: t.runAsk.requestId, question: t.title, until: t.runAsk.until } : undefined;
  }

  /**
   * Adds a row to the run-results store for every run that ended since the last save (D1). Every end path saves, so this
   * one place sees them all; a run is known by its task and start time, so a later save never adds it twice, and a quota
   * stop before a new start (same start time) is not a new run.
   */
  private noteRunEnds(): void {
    const store = this.d.runs;
    if (!store) return;
    for (const t of this.saved.tasks) {
      if (t.startedAt === undefined || this.runSeen.get(t.id) === t.startedAt) continue;
      stampFailure(t, t.endedAt ?? this.now());
      const row = runRowOf(t, this.now(), this.d.me);
      if (!row) continue;
      this.runSeen.set(t.id, t.startedAt);
      void store.append(row);
    }
  }

  /**
   * The "Why tasks fail" panel's data: failures of the last `days` days by side, by code and per executor, for
   * GET /api/task-inbox/failures.
   *
   * @param days - The window in days (7 or 30).
   */
  async failures(days: number): Promise<FailureSummary> {
    await this.current();
    return summarizeFailures(this.saved.tasks, days, this.now());
  }

  /** The run-results summary per (executor, model, task class), for GET /api/task-inbox/dispatch/stats (none without a store). */
  async dispatchStats(): Promise<DispatchStat[]> {
    return this.d.runs ? this.d.runs.summary() : [];
  }

  /**
   * How each executor did in the current 3-hour band of the local day, for the scorer's hour signal (D2; none
   * without a run store).
   */
  async dispatchHours(): Promise<DispatchHourStat[]> {
    return this.d.runs ? summarizeHourBand(await this.d.runs.rows()) : [];
  }

  /**
   * The dispatcher's preview for one task (D2; the same scoring D4 uses for "auto" tasks and the order): the executors it may go to,
   * best first, with a reason each, and those a hard rule leaves out.
   *
   * @param id - The task's id.
   */
  async dispatchPreview(id: string): Promise<DispatchRanking> {
    await this.current();
    const t = this.find(id);
    const fo: FailoverSettings = { ...FAILOVER_DEFAULTS, ...this.s.failover };
    return scoreExecutors({ ...this.failoverTask(t), cls: taskClassOf(t) }, await this.dispatchStats(), this.failoverRooms(t), fo, { explore: this.dc.exploration });
  }

  /** Today's Antigravity count, reset at midnight. */
  private today(): { date: string; used: number } {
    const date = new Date(this.now()).toISOString().slice(0, 10);
    if (this.saved.today.date !== date) this.saved.today = { date, used: 0 };
    return this.saved.today;
  }

  private find(id: string): InboxTaskView {
    const t = this.saved.tasks.find((x) => x.id === id);
    if (!t) throw fail("No such task.", 404);
    return t;
  }

  /** A git wrapper that rejects on failure (for session-worktrees.ts). */
  private gitStrict: Git = async (cwd, args) => {
    const r = await this.d.git(cwd, args);
    if (r.code !== 0) throw new Error(r.out.slice(0, 400));
    return r.out;
  };

  private poolInst?: WorktreePool;

  /** The reused work folders of the task runs (worktree-pool.ts), one set per executor. */
  private get pool(): WorktreePool {
    return (this.poolInst ??= new WorktreePool(this.gitStrict));
  }

  /**
   * A task run's work folder: a reused one of its executor's pool when one is free (worktree-pool.ts), else a new one
   * per task as before (createSessionWorktree, which also handles a branch left by an earlier run).
   *
   * @param repo - The project.
   * @param t - The task (its executor is the pool's lane).
   * @param name - The per-task folder name of the old path.
   * @param branch - The run's branch.
   * @param base - What the branch starts from.
   */
  private async taskWorktree(repo: string, t: InboxTaskView, name: string, branch: string, base: string): Promise<Awaited<ReturnType<typeof createSessionWorktree>>> {
    // Forgotten first: while the folder is made, every folder of the task counts as running.
    this.runFolders.delete(t.id);
    await this.retireEarlierTries(repo, t, base).catch((e: unknown) => console.warn(`[inbox] ${t.id}: could not remove the earlier tries' folders: ${(e as Error).message.slice(0, 200)}`));
    const wt = await this.gitTurn(() => this.makeTaskWorktree(repo, t, name, branch, base));
    this.runFolders.set(t.id, wt.path);
    return wt;
  }

  /** The work folder of each task's latest run since the app started: the one folder of the task that may be in use. */
  private runFolders = new Map<string, string>();

  /**
   * A new try replaces the earlier ones: their work folders go (task-tries.ts `retireTries`, which saves unsaved work
   * to a branch first). Not while a game runs.
   *
   * @param base - What the new try starts from.
   */
  private async retireEarlierTries(repo: string, t: InboxTaskView, base: string): Promise<void> {
    if (this.d.gameActive?.() === true) return;
    const log = (level: "info" | "warning", why: string) => void this.d.usage?.append({ level, executor: "inbox", event: "cleanup", why });
    const done = await retireTries(repo, this.gitStrict, { id: t.id, otherIds: this.saved.tasks.map((x) => x.id), continuesFrom: base, isHeld: (p) => this.pool.isBusy(p), onError: (p, e) => this.logRemovalFailure(p, e) });
    for (const r of done) {
      const saved = r.savedTo ? ` Its unsaved work is on branch ${r.savedTo}.` : "";
      if (r.removed) log("info", `Removed ${basename(r.path)}, an earlier try of ${t.id}.${saved}`);
      else log("warning", `Kept ${basename(r.path)}, an earlier try of ${t.id}: ${r.kept}. Only its build output and packages were removed.${saved}`);
    }
    const kept = done.filter((r) => !r.removed);
    if (kept.length) this.d.notify(bi("תיקיית ניסיון קודם נשארה", "An earlier try's folder stays"), `${t.id}: ${kept.map((r) => basename(r.path)).join(", ")}. KesherAI removed only its build output, because it could not save or remove the rest. / נמחקו רק תוצרי הבנייה, כי לא ניתן היה לשמור או להסיר את השאר.`, { path: `#/task-inbox/${t.id}`, category: "bigTasks" });
  }

  /** Whether a task is working in this folder right now: a pool slot in use, or the running try's own folder. */
  private runsIn(path: string): boolean {
    if (this.pool.isBusy(path)) return true;
    const name = `-${basename(path)}-`;
    return this.saved.tasks.some((t) => {
      if ((t.status !== "running" && t.status !== "needs-approval") || !name.includes(`-${t.id}-`)) return false;
      const own = this.runFolders.get(t.id);
      return !own || resolve(own).toLowerCase() === resolve(path).toLowerCase();
    });
  }

  /** A run that ended (done, stopped, failed, waiting) leaves no build output in any of its task's folders. */
  private async dropEndedOutputs(): Promise<void> {
    if (!this.runFolders.size || this.d.gameActive?.() === true) return;
    for (const id of [...this.runFolders.keys()]) {
      const t = this.saved.tasks.find((x) => x.id === id);
      if (t?.status === "running" || t?.status === "needs-approval") continue;
      const folders = await tryFolders(this.repo(), this.gitStrict, id, this.saved.tasks.map((x) => x.id)).catch(() => undefined);
      if (!folders) continue;
      for (const f of folders) if (!this.runsIn(f.path)) await dropOutputs(f.path, this.gitStrict, (p, e) => this.logRemovalFailure(p, e));
      this.runFolders.delete(id);
    }
  }

  private gitTail: Promise<unknown> = Promise.resolve();

  /**
   * Runs one change to the shared repository (a fetch, a new work folder) after the one before it: parallel runs would
   * otherwise meet on git's ref and config locks.
   */
  private gitTurn<T>(job: () => Promise<T>): Promise<T> {
    const next = this.gitTail.then(job, job);
    this.gitTail = next.catch(() => undefined);
    return next;
  }

  private async makeTaskWorktree(repo: string, t: InboxTaskView, name: string, branch: string, base: string): Promise<Awaited<ReturnType<typeof createSessionWorktree>>> {
    const record = (wt: { path: string; branch: string }) => folderRegistry()?.created(wt.path, { kind: "task-folder", creator: t.runBy ?? "inbox", task: t.id, branch: wt.branch });
    const pooled = await this.pool.take(repo, t.runBy, t.id, { branch, base }).catch(() => undefined);
    if (pooled) {
      await record(pooled);
      return pooled;
    }
    const t0 = Date.now();
    const wt = await createSessionWorktree(repo, name, this.gitStrict, { branch, base, copyIncluded: false });
    console.info(worktreePerfLine("add", Date.now() - t0, t.runBy));
    await record(wt);
    return wt;
  }

  /**
   * Once a day while no task runs: `git gc --auto` for the project (every inbox and checkpoint git run turns automatic
   * gc off, so loose objects would otherwise pile up). It packs only when git's own limits are passed, in the
   * foreground (not detached) and through the inbox's git line, at below-normal priority like every git child.
   *
   * @returns true when it ran (false: a task is running; tried again at the next loop tick).
   */
  async gcIdleOnce(): Promise<boolean> {
    const busy = !!this.active || !!this.claudeStop || this.codexStops.size > 0 || !!this.opencodeStop || !!this.geminiCodeStop || this.ghostcliStops.size > 0 || this.pool.busyCount > 0;
    if (busy) return false;
    const t0 = Date.now();
    const r = await this.d.git(this.repo(), ["-c", "gc.auto=6700", "-c", "gc.autoDetach=false", "gc", "--auto", "--quiet"], 30 * 60_000);
    console.info(`[perf] git op=gc-auto ms=${Date.now() - t0}${r.code ? ` code=${r.code}` : ""}`);
    return true;
  }

  /**
   * The queue and its state for the page.
   *
   * @param here - The request comes from this computer itself (Run works only then).
   * @param tzOffsetMinutes - The viewer's timezone offset (minutes west of UTC), for the relay report's hour bands.
   */
  async state(here: boolean, tzOffsetMinutes?: number): Promise<InboxState> {
    await this.current();
    const busy = await this.d.busy({ view: true }).catch(() => ({ free: true, reasons: [] }) as InboxBusy);
    const quota = this.saved.quota && this.saved.quota.until > this.now() ? this.saved.quota : undefined;
    this.expireAsks();
    if (this.dc.on) await this.refreshOrder().catch(() => undefined);
    else this.orderCache.clear();
    return {
      settings: this.s,
      detectedCheck: detectProjectChecks(this.s.repo).join(" && "),
      today: { ...this.today() },
      // Newest first; the diff is only on the task page.
      // The diff and a research report's full text stay out (the page never shows them; each poll stays small).
      tasks: [...this.saved.tasks].reverse().map(({ diff: _d, researchReport: _r, ...t }) => this.withPlace(t)),
      busy,
      ...(this.saved.lastFetch ? { lastFetch: this.saved.lastFetch } : {}),
      ...(this.saved.lastError ? { lastError: this.saved.lastError } : {}),
      ...(quota ? { quota } : {}),
      ...(this.limitsView().length ? { limits: this.limitsView() } : {}),
      runHere: here,
      ...(this.saved.stepRules?.length ? { stepRules: this.saved.stepRules } : {}),
      ...(this.s.repo ? { project: basename(this.s.repo) } : {}),
      models: pickableModels(this.saved.models),
      opencode: await this.opencodeState(),
      ...(this.d.coder?.free?.ghostcli ? { ghostcli: await this.ghostcliState() } : {}),
      ...(this.d.coder?.free?.gemini ? { geminiCode: this.geminiCodeState() } : {}),
      geminiChat: this.geminiChatState(),
      ...(this.saved.agQuota ? { agQuota: this.saved.agQuota } : {}),
      ...(this.saved.agQuotaWhy ? { agQuotaWhy: this.saved.agQuotaWhy } : {}),
      ...(this.saved.relayLog?.length ? { relay: { ...relayReport(this.saved.relayLog, tzOffsetMinutes, nextUtcMidnight(this.now()) - 86_400_000), ...(this.saved.relayHealth ? { health: this.saved.relayHealth } : {}) } } : {}),
      ...(this.d.claude ? { claude: await this.claudeState() } : {}),
      ...(this.d.codex ? { codex: await this.codexState(tzOffsetMinutes) } : {}),
      ...(await this.freeStates()),
      loop: this.loopNow(),
      ...this.windowState(),
      ...(driveStopped() ? { cleanupPaused: true } : {}),
      ...(this.saved.cleanup ? { cleanup: this.saved.cleanup } : {}),
      ...(this.batchRunner() && (this.s.batchApi || this.saved.batch?.open.length || this.saved.batch?.batchTokens) ? { batch: this.batchRunner()!.view() } : {}),
    };
  }

  /** The Batch API runner (batch-runner.ts), when the PC has batch adapters. */
  private batchRunner(): BatchRunner | undefined {
    if (!this.d.batchProvider) return undefined;
    this.batchRun ??= new BatchRunner({
      // Sending follows the inbox's kill switch and pause too; collecting what was already paid for always goes on.
      enabled: () => this.s.batchApi === true && this.s.enabled && !this.s.paused && !this.projectGone(),
      provider: (n) => this.d.batchProvider?.(n),
      tasks: () => this.saved.tasks,
      // The one object (cleaned at load): a copy made during a send would lose what is written into the old one.
      saved: () => (this.saved.batch ??= cleanBatchSaved(undefined)),
      question: (t) => researchQuestion(t),
      leaks: (text) => scanDiff(text.split("\n").map((l) => `+${l}`).join("\n"), this.d.me).length > 0,
      finish: async (t, text, model) => {
        Object.assign(t, { status: "done" as InboxStatus, endedAt: this.now(), modelUsed: model, researchReport: text.slice(0, 60_000), summary: text.slice(0, 2000) });
        delete t.note;
        await this.saveToLibrary(t, text);
        this.d.notify(fromEn("✓ מחקר באצווה הסתיים", "✓ Batch research done"), `${t.id}: ${t.title}`);
      },
      save: () => this.save(),
      hold: (decide) => this.underLock(decide),
      notify: (title, body) => this.d.notify(title, body),
      now: () => this.now(),
    });
    return this.batchRun;
  }

  /**
   * One Batch API pass now (send at night when the setting is on, collect what is ready); the timer calls it too.
   *
   * @returns Whether anything changed (false without batch adapters).
   */
  async batchTick(): Promise<boolean> {
    await this.current();
    return (await this.batchRunner()?.tick()) ?? false;
  }

  /** Polls the Batch API every few minutes (sends at night when the setting is on, collects whenever batches are open). */
  private startBatch(): void {
    if (this.batchTimer || !this.batchRunner()) return;
    this.batchTimer = setInterval(() => void this.batchTick().catch(() => undefined), BATCH_POLL_MS);
    this.batchTimer.unref?.();
  }

  /** The models the OpenCode Go connection listed when last asked (for "is a free model open" without waiting). */
  private ocListed: string[] = [];

  /** The models the OpenCode Go connection lists now (asked for at most 5 s; empty when it could not be asked). */
  private async opencodeListed(c: NonNullable<TaskInboxDeps["coder"]>, lastIsFine = false): Promise<string[]> {
    this.ocListed = await this.connModels(OPENCODE_PROVIDER, c, lastIsFine);
    return this.ocListed;
  }

  /** OpenCode Go's state for the settings card (its models are asked from the connection, never more than 5 s). */
  private async opencodeState(): Promise<OpencodeState> {
    const c = this.d.coder;
    const day = this.ocToday();
    const ready = !!c?.ready();
    const models = ready ? await this.opencodeListed(c!, true) : [];
    const until = this.opencodeFamilyUntil();
    const cooldowns = this.opencodeCooldowns();
    return { ready, used: day.used, ...(until ? { until } : {}), ...(Object.keys(cooldowns).length ? { cooldowns } : {}), models: models.slice(0, 100) };
  }

  /** The connected free services for the settings card (`free`, left out when none is connected). */
  private async freeStates(): Promise<{ free?: FreeProviderState[] }> {
    const out: FreeProviderState[] = [];
    for (const f of FREE_PROVIDERS) {
      const conn = this.d.coder?.free?.[f.id];
      if (!conn?.ready()) continue;
      // Asked before: the page gets today's count as it is, and the service is asked again behind it.
      const asked = this.usageAt.has(f.id);
      const synced = this.syncFreeUsage(f.id, conn);
      if (asked) void synced.catch(() => undefined);
      else await synced;
      const d = this.freeDay(f.id);
      const limit = d.limit ?? f.dailyLimit;
      out.push({ id: f.id, name: f.name, used: d.used, ...(limit !== undefined ? { limit } : {}), ...(d.until ? { until: d.until } : {}), trainsOnData: f.trainsOnData });
    }
    return out.length ? { free: out } : {};
  }

  /** Resolves when no run is going on (its result written). */
  async idle(): Promise<void> {
    await this.active?.done;
    await this.geminiRun;
    await this.opencodeRun;
    await this.ghostcliRun;
    await this.geminiCodeRun;
    // A run's end starts the next pump, which may start the same task's next try: wait for both.
    while (this.claudeRun || this.claudePumps.size) {
      await Promise.allSettled(this.claudePumps);
      await this.claudeRun;
    }
    await this.codexPumping;
    while (this.codexRuns.size) {
      await Promise.all(this.codexRuns.values());
      await this.codexPumping;
    }
  }

  /**
   * The task running now, for the "Continue what was running" record written on shutdown (after the start it is
   * marked failed, and runs again only on the user's Run).
   *
   * @returns Its id and title, or undefined when none runs.
   */
  runningTask(): { id: string; title: string } | undefined {
    // `active` is Antigravity's slot; a Codex, GhostCLI or OpenCode run is only its task's status. An update waits for those too.
    const t = (this.active && this.saved.tasks.find((x) => x.id === this.active!.id)) ?? this.saved.tasks.find((x) => x.status === "running" && !this.byHand.has(x.id));
    return t ? { id: t.id, title: t.title } : undefined;
  }

  /** One task with its diff. */
  async task(id: string): Promise<InboxTaskView> {
    await this.current();
    const t = this.find(id);
    const alternate = codingAlternate(t);
    if (alternate === "claude" && this.d.claude && this.cs.enabled) return { ...t, codingFallback: alternate };
    if (alternate === "codex" && this.d.codex && this.cx.enabled && codexMayTake(t, this.cx.takeHeavy).ok) return { ...t, codingFallback: alternate };
    return t;
  }

  /** Starts fetching every few minutes while the inbox is on (Settings); call again after a settings change. */
  start(): void {
    this.codexHalted = false;
    void this.load();
    if (this.timer) clearInterval(this.timer);
    this.timer = undefined;
    if (this.loopTimer) clearInterval(this.loopTimer);
    this.loopTimer = undefined;
    this.startBatch();
    if (this.spaceTimer) clearInterval(this.spaceTimer);
    this.spaceTimer = undefined;
    const s = this.s;
    if (!s.repo) return;
    // The cleanup has no switch: it runs whenever a project is set, also while the inbox is paused or off.
    this.spaceTimer = setInterval(() => void this.spaceTick().catch(() => undefined), SPACE_TICK_MS);
    this.spaceTimer.unref?.();
    // Once after each start (an update restarts the app): clear finished worktrees, after the queue has loaded.
    if (!this.sweptAtStart) {
      this.sweptAtStart = true;
      setTimeout(() => void this.sweepWorktreesOnce().catch(() => undefined), 60_000).unref?.();
    }
    if (!s.enabled || s.paused) return;
    this.timer = setInterval(() => void this.sync().catch(() => undefined), Math.max(1, s.fetchMinutes) * 60_000);
    this.timer.unref?.();
    // The work loop looks every 5 minutes even when fetching is slower (Settings › Task inbox › Look for new tasks).
    if (s.loop !== false) {
      this.loopTimer = setInterval(() => void this.loopTick().catch(() => undefined), LOOP_TICK_MS);
      this.loopTimer.unref?.();
    }
    void this.sync().catch(() => undefined);
    if (!this.requeuedAtStart) {
      this.requeuedAtStart = true;
      void this.requeueBranchOnce().catch(() => undefined);
    }
  }

  private sweptAtStart = false;
  private requeuedAtStart = false;

  /** Tasks {@link requeueBranchFailures} put back when the queue loaded; queued once the inbox has started. */
  private branchRequeue: string[] = [];

  /** Queues the tasks whose start failed on a left-over branch (once; a task that cannot be queued now stays waiting). */
  private async requeueBranchOnce(): Promise<void> {
    await this.current();
    const ids = this.branchRequeue.splice(0);
    for (const id of ids) await this.queueAdd(id, "KesherAI (one-time repair)").catch(() => undefined);
    await this.requeueKeyRefused().catch(() => undefined);
  }

  /**
   * Puts today's GhostCLI tasks that failed because the service refused the key (401, "Missing Authorization": the
   * redirect dropped the key, 18.12) back to waiting, in their usual place, once GhostCLI is ready again. Runs at start
   * and after a relay check that answered.
   *
   * @returns How many tasks went back.
   */
  async requeueKeyRefused(): Promise<number> {
    await this.current();
    if (!this.d.coder?.free?.ghostcli?.ready()) return 0;
    const day = new Date(this.now()).toISOString().slice(0, 10);
    const hits = this.saved.tasks.filter((t) => t.runBy === "ghostcli" && t.status === "failed" && !!t.startedAt && !!t.endedAt && new Date(t.endedAt).toISOString().slice(0, 10) === day && KEY_REFUSED.test(`${t.note ?? ""} ${t.summary ?? ""}`));
    for (const t of hits) {
      Object.assign(t, { status: "waiting" as InboxStatus, resultWritten: false, note: "Back in GhostCLI's line: it failed today because the key was refused (401); that is fixed." });
      delete t.endedAt;
    }
    if (!hits.length) return 0;
    await this.save();
    console.info(`[task-inbox] ${hits.length} GhostCLI task(s) that failed with 401 today are waiting again.`);
    void this.pumpGhostcli().catch(() => undefined);
    return hits.length;
  }

  /** Stops fetching (Off is the kill switch: it also stops a run). */
  async stopAll(): Promise<void> {
    this.codexHalted = true;
    if (this.timer) clearInterval(this.timer);
    this.timer = undefined;
    if (this.batchTimer) clearInterval(this.batchTimer);
    this.batchTimer = undefined;
    if (this.loopTimer) clearInterval(this.loopTimer);
    this.loopTimer = undefined;
    if (this.spaceTimer) clearInterval(this.spaceTimer);
    this.spaceTimer = undefined;
    this.geminiStop?.abort();
    if (this.claudeStop) {
      this.claudeStop.why = "stop";
      this.claudeStop.ctl.abort();
    }
    for (const r of [this.opencodeStop, ...this.ghostcliStops.values(), this.geminiCodeStop, ...this.codexStops.values()]) {
      if (!r) continue;
      r.why = "stop";
      r.ctl.abort();
    }
    if (this.active) await this.stop(this.active.id).catch(() => undefined);
  }

  /** The inbox branch, checked. */
  private branch(): string {
    const b = this.s.branch || "kesher-inbox";
    if (!validBranchName(b) || b.includes("/") || ["main", "master", "release"].includes(b)) throw fail("The inbox branch name is not allowed.", 400);
    return b;
  }

  /** The project folder the inbox is set to, when it has one (the research reader's default target). */
  repoFolder(): string | undefined {
    return this.s.repo || undefined;
  }

  /** Whether a project is picked and its folder cannot be reached now (its drive is not connected). */
  private projectGone(): boolean {
    const r = this.s.repo;
    return !!r && !existsSync(join(r, ".git"));
  }

  /** The project folder, checked. */
  private repo(): string {
    const r = this.s.repo;
    if (!r || !existsSync(join(r, ".git"))) throw fail("Pick the git project for the inbox in Settings > Task inbox.", 400);
    return r;
  }

  /**
   * Fetches the inbox branch, adds new tasks to the queue (and the board), follows self-work's board items, and
   * writes results that were not written yet. Only reads `tasks/*.md` through git (nothing is checked out from it).
   *
   * @param opts.fresh - Roee's "Refresh now" tap: Antigravity's quota is read again if the last reading (or try) is
   *   older than {@link AG_QUOTA_FRESH_MS}, instead of waiting the usual {@link AG_QUOTA_MS}.
   */
  sync(opts: { fresh?: boolean } = {}): Promise<void> {
    void this.releaseHung().catch(() => undefined);
    void this.probeRelays().catch(() => undefined);
    void this.readAgQuota(opts.fresh ? AG_QUOTA_FRESH_MS : AG_QUOTA_MS).catch(() => undefined);
    return this.exclusive(() => this.doSync());
  }

  /**
   * Runs one sync or loop look in the shared slot (they never overlap). A look stuck for over {@link STALE_SYNC_MS}
   * (a git fetch or a network read that never answers) is let go, so the next timer tick starts a fresh one instead of
   * returning the stuck promise for the rest of the night.
   *
   * @param work - The look.
   */
  private exclusive(work: () => Promise<void>): Promise<void> {
    if (this.syncing && this.now() - this.syncingSince > STALE_SYNC_MS) this.syncing = undefined;
    if (this.syncing) return this.syncing;
    this.syncingSince = this.now();
    const mine: Promise<void> = work().finally(() => {
      if (this.syncing === mine) this.syncing = undefined;
    });
    this.syncing = mine;
    return mine;
  }

  /** Wakes every executor's pump (each one picks the runnable tasks and skips those waiting for a Run tap or a quota). */
  private wakePumps(): void {
    void this.pumpGemini().catch(() => undefined);
    void this.pumpOpencode().catch(() => undefined);
    void this.pumpGhostcli().catch(() => undefined);
    void this.pumpGeminiCode().catch(() => undefined);
    void this.pumpClaude().catch(() => undefined);
    void this.pumpCodex().catch(() => undefined);
    void this.pump().then(() => this.pumpAntigravity()).catch(() => undefined);
  }

  /** The tasks an automatic start was tried for since the app started: one try each, then the Run tap. */
  private readonly triedUnattended = new Set<string>();

  /** One automatic start at a time: two passes must not refuse each other's. */
  private startingUnattended = false;

  /** Whether this task starts without a Run tap: the rule allows it, and it has not run or been tried, or is back for an automatic retry. */
  private startsByItself(t: InboxTaskView): boolean {
    return !!this.d.agyByItself && !t.unqueued && (t.startedAt === undefined || !!t.retryByItself) && !this.triedUnattended.has(t.id) && mayRunUnattended(t, this.failoverTask(t));
  }

  /**
   * Starts the next waiting Antigravity task that needs no Run tap (agy-unattended.ts), when the one slot is free and no
   * other `agy` runs. A queued line goes first ({@link pump}); a task that already ran waits for the user's tap, except for
   * its automatic retries after a failure ({@link retryLater}).
   */
  private async pumpAntigravity(): Promise<void> {
    await this.current();
    const s = this.s;
    if (!this.d.agyByItself || !s.enabled || s.paused || !s.repo || this.d.draining?.()) return;
    if (this.active || runningAgents("agy") > 0 || this.lines.size("antigravity") || this.antigravityOut()) return;
    if (agyRestartWait(this.lastAgyEnd, this.now(), s.agyRestartGapSec) > 0) return;
    const t = this.pickNext((x) => x.status === "waiting" && this.startsByItself(x) && this.cannotRun(x) === undefined);
    if (!t) return;
    if (this.startingUnattended) return;
    this.startingUnattended = true;
    this.triedUnattended.add(t.id);
    try {
      await this.run(t.id, { approvedBy: "auto", byItself: true });
    } catch (e) {
      // Another run got the slot first: it keeps its turn. Any other failure asks for the tap.
      if ((e as { statusCode?: number; code?: number }).code === 409) this.triedUnattended.delete(t.id);
      else {
        t.note = `Did not start by itself: ${(e as Error).message}`.slice(0, 300);
        this.makeAsk(t);
        await this.save();
      }
    } finally {
      this.startingUnattended = false;
    }
  }

  /**
   * Antigravity is out of quota: its tasks that need no Run tap go to GhostCLI when GhostCLI may take them (owner,
   * 26.12). A sensitive or private one, or "only this executor", waits for Antigravity.
   */
  private async antigravityToGhostcli(): Promise<void> {
    if (!this.d.agyByItself || !this.antigravityOut()) return;
    for (const t of this.saved.tasks.filter((x) => x.runBy === "antigravity" && (x.status === "waiting" || x.status === "queued" || x.status === "deferred-quota"))) {
      const task = this.failoverTask(t);
      if (t.unqueued || t.onlyThis || pinnedModel(t) || this.active?.id === t.id || !mayRunUnattended(t, task) || failoverBlock(task, "ghostcli", this.failoverRooms(t).ghostcli)) continue;
      await this.moveForQuota(t, "ghostcli", undefined, "Antigravity is out of quota");
    }
  }

  /** The work list's open items for the whole-category estimate (read in the background, at most every 10 minutes). */
  readonly workItems = workItemsCache(() => this.workList());

  /**
   * Claude's work list (`docs/WORK_LIST.md` on `main` of the inbox's project), for "Tasks on all your devices"
   * (work-list-sync.ts). Fetches only `main` into its remote-tracking ref and reads the file through git (nothing is
   * checked out).
   *
   * @returns The file's text, or undefined when there is no project, the fetch failed or the file is missing or over {@link DOC_MAX_BYTES}.
   */
  async workList(): Promise<string | undefined> {
    return (await this.docFiles(["WORK_LIST.md"]))["WORK_LIST.md"];
  }

  /**
   * Some of the project's docs from `main` (one fetch, then each read through git): the lead chat's context pack takes
   * `HANDOFF.md` and `WORK_LIST.md`. Only the names asked for under `docs/` are read, never a path from outside.
   *
   * @param names - File names under `docs/` (letters, digits, `_`, `-`, `.md`).
   * @returns The text of each file that exists and is under {@link DOC_MAX_BYTES}.
   */
  async docFiles(names: readonly string[]): Promise<Record<string, string>> {
    await this.current();
    let repo: string;
    try {
      repo = this.repo();
    } catch {
      return {};
    }
    // Asked again within a minute (the lead chat, the work list sync, the chat queue): the same answer, no git process.
    const key = names.join("|");
    const hit = this.docCache.get(key);
    if (hit && this.now() - hit.at < 60_000) return hit.v;
    const ref = "refs/remotes/origin/main";
    const fetched = await fetchRepairing(this.d.git, repo, ["fetch", "--quiet", "--no-tags", "origin", `+refs/heads/main:${ref}`], repairLog);
    // Offline: the last fetched copy still counts (it is what the PC knew).
    if (fetched.code !== 0 && (await this.d.git(repo, ["rev-parse", "--verify", "--quiet", ref])).code !== 0) return {};
    // A file in docs/ or one folder below it (research/INDEX.md); never a path that climbs out. One git process for all.
    const wanted = names.filter((name) => /^(?:[\w-]{1,40}\/)?[\w-]{1,40}\.md$/.test(name));
    const read = await this.blobReader()(repo, wanted.map((n) => `${ref}:docs/${n}`), DOC_MAX_BYTES);
    const out: Record<string, string> = {};
    for (const name of wanted) {
      const got = read.get(`${ref}:docs/${name}`);
      if (got?.text !== undefined) out[name] = got.text;
      // Never silent: WORK_LIST.md passed the old 512 KB limit on 10.12 and read as "no work list" for two weeks.
      else if (got) console.warn(`[inbox] docs/${name} is ${Math.round(got.size / 1024)} KB, over the ${DOC_MAX_BYTES / 1024} KB limit: not read.`);
    }
    // Only a complete answer is kept: a file that is not there yet is looked for again at the next ask.
    if (Object.keys(out).length === wanted.length) this.docCache.set(key, { at: this.now(), v: out });
    return out;
  }

  private docCache = new Map<string, { at: number; v: Record<string, string> }>();

  private installing: Promise<void> = Promise.resolve();

  /**
   * Installs a task folder's packages from its lockfile (checks need them). Skipped when this exact lockfile was
   * already installed there (a stamp in node_modules; a re-run of a task reuses its folder), and only one install runs
   * at a time, at low priority, so two tasks never load the disk together (0.6.572: `pnpm install` on every start).
   *
   * @param dir - The task's worktree.
   */
  private installDeps(dir: string): Promise<void> {
    const run = async (): Promise<void> => {
      const lock = join(dir, "pnpm-lock.yaml");
      if (!existsSync(lock)) return;
      const stamp = join(dir, "node_modules", ".kesher-lock");
      const hash = createHash("sha256").update(await readFile(lock)).digest("hex");
      if ((await readFile(stamp, "utf8").catch(() => "")) === hash) return;
      const r = await this.d.run(dir, ["pnpm", "install", "--frozen-lockfile", "--prefer-offline", "--ignore-scripts"], 10 * 60_000).catch(() => undefined);
      if (r?.code === 0) await writeFile(stamp, hash).catch(() => undefined);
    };
    const next = this.installing.then(run, run);
    this.installing = next.catch(() => undefined);
    return next;
  }

  /** The git file reader: the one-process reader when the app gave one, else one pair of commands per file. */
  private blobReader(): BlobReader {
    return this.d.blobs ?? pairReader(this.d.git);
  }

  private async doSync(): Promise<void> {
    await this.current();
    const s = this.s;
    if (!s.enabled) return;
    const repo = this.repo();
    const br = this.branch();
    const fetched = await fetchRepairing(this.d.git, repo, ["fetch", "--quiet", "--no-tags", "origin", `+refs/heads/${br}:refs/remotes/origin/${br}`], repairLog);
    // The lead's "running now" list (claude-status.ts reads origin/claude-status): fetched with the inbox, quietly;
    // a missing branch or a failure here never touches the inbox's state.
    await this.d.git(repo, ["fetch", "--quiet", "--no-tags", "--no-auto-maintenance", "origin", "+refs/heads/claude-status:refs/remotes/origin/claude-status"]).catch(() => undefined);
    this.saved.lastFetch = this.now();
    if (fetched.code !== 0) {
      // No inbox branch yet is not an error: nothing was sent.
      // Git itself missing comes first: its message would otherwise read as "no inbox branch yet".
      this.saved.lastError = fetched.out === INBOX_GIT_MISSING ? INBOX_GIT_MISSING : /couldn't find remote ref|not found/i.test(fetched.out) ? undefined : `git fetch: ${fetched.out.slice(0, 200)}`;
      if (!this.saved.lastError) delete this.saved.lastError;
    } else {
      delete this.saved.lastError;
      await this.settleClaims();
      const ls = await this.d.git(repo, ["ls-tree", "--name-only", `refs/remotes/origin/${br}`, "tasks/"]);
      // Every file is listed (ls-tree is cheap); only NEW ones are read, at most 200 per fetch. Capping the listing itself
      // (it was 200, alphabetical) hid every task past the 200th name once the branch grew (27.11: r-* tasks never came).
      // Tasks older than two weeks (by the date in their id) are never read again: the PC keeps only its last 300
      // tasks, and a pruned one must not come back as new and run twice.
      const known = new Set(this.saved.tasks.map((t) => t.id));
      const all = ls.code === 0 ? ls.out.split(/\r?\n/).map((l) => l.trim()).filter((l) => /^tasks\/[a-z0-9-]+\.md$/.test(l)) : [];
      const fresh = freshTaskId(all.map((l) => l.slice(6, -3)), this.now());
      // A task with a result file on the branch, or in the closed-ids ledger, is over: never added again (30.11: ~120
      // skipped tasks, dropped by the 300 cap, came back as new). Only a successful listing counts; a failed one adds no task.
      const rs = await this.d.git(repo, ["ls-tree", "--name-only", `refs/remotes/origin/${br}`, "results/"]);
      const resulted = new Set(rs.code === 0 ? rs.out.split(/\r?\n/).map((l) => /^results\/([a-z0-9-]+)\.md$/.exec(l.trim())?.[1]).filter((x): x is string => !!x) : []);
      this.saved.closedIds = rememberClosed(this.saved.closedIds, this.saved.tasks.filter((t) => isClosedStatus(t.status)).map((t) => t.id));
      const ledger = new Set(this.saved.closedIds);
      // Ids on the branch (tasks and results) are taken too, also when the PC dropped them from its list.
      this.saved.idSeq = raiseSeq(this.saved.idSeq, idDay(this.now()), [...all.map((l) => l.slice(6, -3)), ...resulted]);
      if (rs.code === 0) await this.repairReadded(repo, br, resulted);
      if (rs.code === 0 && ls.code === 0 && !this.restoredOnStart) await this.restoreDropped(repo, br, all.map((l) => l.slice(6, -3)), resulted).catch((e) => repairLog(`inbox restore: ${String(e).slice(0, 120)}`));
      const names = (ls.code === 0 && rs.code !== 0 ? [] : all).filter((l) => !known.has(l.slice(6, -3)) && !resulted.has(l.slice(6, -3)) && !ledger.has(l.slice(6, -3)) && fresh(l.slice(6, -3))).slice(0, 200);
      // One git process reads every new task file (it was two processes per file).
      const spec = (name: string) => `refs/remotes/origin/${br}:${name}`;
      const files = await this.blobReader()(repo, names.filter((n) => validTaskId(n.slice(6, -3))).map(spec), 32 * 1024);
      for (const name of names) {
        const id = name.slice(6, -3);
        if (!validTaskId(id)) continue;
        const f = files.get(spec(name));
        if (!f) continue;
        if (f.text === undefined) {
          this.declined(id, "The task file is bigger than 32 KB.");
          continue;
        }
        const parsed = parseTaskFile(f.text, id, s);
        if ("error" in parsed) this.declined(id, parsed.error);
        else await this.enqueue(parsed.spec);
      }
    }
    // The pumps wake even when a step above throws (a failing step used to end the look and every task kept waiting).
    try {
      await this.closeReplaced();
      await this.followBoard();
      await this.syncStanding().catch(() => undefined);
      await this.publishDoneResearch().catch(() => undefined);
      await this.settleEnded().catch(() => undefined);
      await this.syncGeminiReports().catch(() => undefined);
      await this.loopWork().catch(() => undefined);
      await this.designFromMain().catch(() => undefined);
      for (const t of this.saved.tasks) if (isEnded(t.status) && !t.resultWritten && t.from !== "hub") await this.writeResult(t).catch(() => undefined);
      await this.quotaFailover().catch(() => undefined);
      await this.save();
    } finally {
      this.wakePumps();
    }
  }

  /** Keeps the list to its cap: closed tasks go first (their ids stay in the ledger), open ones never. */
  private trimTasks(): void {
    const { dropped } = capTasks(this.saved.tasks);
    // A task whose result is not written stays, over the cap: it never leaves without a record (a hub task's is the hub's).
    const gone = new Set(dropped.filter((t) => t.resultWritten || t.from === "hub").map((t) => t.id));
    if (!gone.size) return;
    this.saved.closedIds = rememberClosed(this.saved.closedIds, gone);
    this.saved.tasks = this.saved.tasks.filter((t) => !gone.has(t.id));
  }

  /** Set once the start-up restore of dropped tasks has run (it runs once per start). */
  private restoredOnStart = false;

  /**
   * Restore (22.12; once per start, idempotent): a task the 300 cap dropped (id in the closed-ids ledger, not in the list)
   * whose task file is on the branch, younger than 30 days by its id, and whose result says failed or partial (or that has
   * no result at all) comes back on the board as failed or partial, with the result's note. Done, skipped and declined
   * tasks stay closed. At most {@link RESTORE_PER_LOOK} a look; its id leaves the ledger.
   *
   * @param repo - The project.
   * @param br - The inbox branch.
   * @param taskIds - The ids that have a task file there.
   * @param resulted - The ids that have a result file there.
   */
  private async restoreDropped(repo: string, br: string, taskIds: readonly string[], resulted: ReadonlySet<string>): Promise<void> {
    const known = new Set(this.saved.tasks.map((t) => t.id));
    const ledger = new Set(this.saved.closedIds ?? []);
    const now = this.now();
    const workList = await this.workList().catch(() => undefined);
    const cands = taskIds.filter((id) => ledger.has(id) && !known.has(id) && validTaskId(id) && restorableAge(id, now)).sort();
    const ref = (dir: string, id: string) => `refs/remotes/origin/${br}:${dir}/${id}.md`;
    const results = await this.blobReader()(repo, cands.filter((id) => resulted.has(id)).map((id) => ref("results", id)), 64 * 1024);
    const wanted: Array<{ id: string; status: "failed" | "partial"; note?: string }> = [];
    for (const id of cands) {
      const res = resulted.has(id) ? results.get(ref("results", id)) : undefined;
      if (resulted.has(id) && res?.text === undefined) continue;
      const r = res?.text !== undefined ? parseResultFile(res.text) : undefined;
      if (res?.text !== undefined && !(r?.status === "failed" || r?.status === "partial")) continue;
      wanted.push({ id, status: r?.status === "partial" ? "partial" : "failed", ...(r?.note ? { note: r.note } : {}) });
      if (wanted.length >= RESTORE_PER_LOOK) break;
    }
    this.restoredOnStart = true;
    if (!wanted.length) return;
    const files = await this.blobReader()(repo, wanted.map((w) => ref("tasks", w.id)), 32 * 1024);
    const back = new Set<string>();
    for (const w of wanted) {
      const f = files.get(ref("tasks", w.id));
      if (f?.text === undefined || this.saved.tasks.some((t) => t.id === w.id)) continue;
      const parsed = parseTaskFile(f.text, w.id, this.s);
      if ("error" in parsed) continue;
      const spec = parsed.spec;
      // Already built (a done line in WORK_LIST or the ledger of built tasks): it stays off the board.
      if (alreadyBuilt({ id: w.id, title: spec.title }, workList, this.saved.builtIds)) {
        back.add(w.id);
        repairLog(`inbox restore: ${w.id} already built, left off the board`);
        continue;
      }
      const runBy = this.routeFor(spec);
      this.saved.tasks.push({
        ...spec,
        sensitivity: this.sensitivityOf(spec),
        category: categoryOf(spec),
        addedAt: now,
        // Not "now": a task that ended long ago must not read as today's (requeueKeyRefused started such ones again).
        endedAt: idTime(w.id) ?? now,
        runBy,
        branch: branchFor(spec, runBy),
        status: w.status,
        note: w.note ?? "Restored: the task list had dropped it; no result was found.",
        // Without a result on the branch the next look writes one.
        resultWritten: resulted.has(w.id),
      });
      back.add(w.id);
      repairLog(`inbox restore: ${w.id} back on the board as ${w.status}`);
    }
    if (!back.size) return;
    this.saved.closedIds = (this.saved.closedIds ?? []).filter((id) => !back.has(id));
    this.trimTasks();
  }

  /**
   * Repair (30.11; runs on every look, but only a task that never started and has a result can match): a task that came back as new (waiting or queued, never started) although its result file is
   * on the branch goes back to the status and the note of that result.
   *
   * @param repo - The project.
   * @param br - The inbox branch.
   * @param resulted - The ids that have a result file there.
   */
  private async repairReadded(repo: string, br: string, resulted: ReadonlySet<string>): Promise<void> {
    for (const t of this.saved.tasks) {
      if (!(t.status === "waiting" || t.status === "queued") || t.startedAt !== undefined || !resulted.has(t.id)) continue;
      const body = await this.d.git(repo, ["show", `refs/remotes/origin/${br}:results/${t.id}.md`]);
      const r = body.code === 0 ? parseResultFile(body.out) : undefined;
      if (!r) continue;
      t.status = r.status;
      t.endedAt = this.now();
      t.resultWritten = true;
      if (r.note) t.note = r.note;
      else delete t.note;
      this.lines.remove(t.id);
      delete t.runAsk;
      if (t.boardId) await this.d.board?.change("roee", [{ op: "block", id: t.boardId, result: "Already closed in the task inbox." }]).catch(() => undefined);
    }
  }

  /**
   * Skips the tasks a newer task `replaces` (its frontmatter list), with a note naming the new one. Only a task that has
   * not started (waiting, queued, deferred) is closed; a running or ended one is left alone. Safe to repeat.
   */
  private async closeReplaced(): Promise<void> {
    for (const n of this.saved.tasks) {
      for (const oldId of n.replaces ?? []) {
        const old = this.saved.tasks.find((x) => x.id === oldId);
        if (!old || old.id === n.id || !(old.status === "waiting" || old.status === "queued" || old.status === "deferred-quota")) continue;
        await this.skip(old.id, `Replaced by ${n.id}.`).catch(() => undefined);
      }
    }
  }

  /** A task file that could not be read: shown as declined, with why. */
  private declined(id: string, note: string): void {
    if (this.saved.tasks.some((t) => t.id === id)) return;
    this.saved.tasks.push({ id, title: id, executor: "auto", risk: "high", from: "claude", base: "", allowedPaths: [], forbiddenPaths: [], check: "", maxMinutes: 0, maxFiles: 0, goal: "", status: "declined", runBy: "opus", branch: "", note, resultWritten: false });
  }

  /** Adds a checked task to the queue and the board. */
  private async enqueue(spec: InboxTaskSpec, boardId?: string, held = false, quiet = false): Promise<InboxTaskView> {
    // The routing table; with the dispatcher on, an "auto" task goes to the scorer's top pick instead (D4).
    const routed = this.routeFor(spec);
    // The dispatcher's scorer may only move a clean task: a sensitive one stays where routeFor put it (Claude or local).
    const sensitivity = this.sensitivityOf(spec);
    const runBy = spec.executor === "auto" && this.dc.on && sensitivity.level === "clean" ? await this.autoPick(spec, routed) : routed;
    // Antigravity was the table's pick, but nothing assigns it by itself: the row says where it went instead and why.
    const noAg = runBy === routed && this.antigravityRedirect(spec, routeTask(spec)) ? (runBy === "ghostcli" ? NO_AUTO_AG_GHOSTCLI : runBy === "claude" ? NO_AUTO_AG_CLAUDE : undefined) : undefined;
    const t: InboxTaskView = {
      ...spec,
      sensitivity,
      category: categoryOf(spec),
      addedAt: this.now(),
      runBy,
      branch: branchFor(spec, runBy),
      status: runBy === "antigravity" || runBy === "gemini" || runBy === "opencode" || runBy === "ghostcli" || runBy === "gemini-code" || runBy === "claude" || runBy === "codex" ? "waiting" : "queued",
      ...(runBy === "claude" ? { note: this.claudeNote() } : runBy === "codex" ? { note: CODEX_NOTE } : runBy === "opus" ? { note: OPUS_WAIT_NOTE } : runBy === "local" ? { note: "Self-work takes it from the task board." } : runBy === "gemini" ? { note: "Runs by itself with the free Gemini key." } : runBy === "opencode" ? { note: opencodeNote(spec, this.oc, spec.executor === "auto") } : runBy === "gemini-code" ? { note: GEMINI_CODE_NOTE } : runBy === "ghostcli" ? { note: spec.kind === "research" ? "GhostCLI writes this research by itself (no sensitive content)." : "Runs on GhostCLI (its models, no sensitive content)." } : {}),
    };
    if (noAg) t.note = noAg;
    // Another writer may have added this id while this one was being made: one id is one task.
    const had = () => this.saved.tasks.find((x) => x.id === t.id);
    if (held) {
      const there = had();
      if (there) return there;
      t.held = true;
      t.status = "held";
      t.note = HELD_NOTE;
      this.saved.tasks.push(t);
      this.trimTasks();
      return t;
    }
    if (boardId) t.boardId = boardId;
    else await this.addToBoard(t, spec, runBy);
    const there = had();
    if (there) return there;
    this.saved.tasks.push(t);
    this.trimTasks();
    this.tellNew(t, quiet);
    return t;
  }

  /** The task board's item for a new (or released) task. */
  private async addToBoard(t: InboxTaskView, spec: InboxTaskSpec, runBy: InboxTaskView["runBy"]): Promise<void> {
    if (this.d.board) {
      const b = await this.d.board.change("claude", [{ op: "add", title: `[Inbox ${spec.id}] ${spec.title}`, details: [`From the task inbox (tasks/${spec.id}.md on ${this.s.branch}).`, `Executor: ${runBy}${runBy === "antigravity" ? " (waits for Run on the PC)" : runBy === "gemini" ? " (automatic, free Gemini)" : runBy === "gemini-code" ? " (automatic, free Gemini key)" : runBy === "opencode" ? ` (automatic, OpenCode Go · ${opencodeModelName(opencodeModelFor({ ...spec, size: taskSize(spec) }, this.oc))})` : runBy === "claude" ? ` (Claude Code on the PC${this.cs.askRun ? ", waits for Run" : ", automatic"})` : runBy === "codex" ? " (Codex on the PC, automatic, ChatGPT plan)" : ""}.`, ...(runBy === "gemini" ? [] : [`Branch: ${t.branch}`])].join("\n"), size: boardSizeFor(spec, runBy) }]).catch(() => undefined);
      const added = b?.tasks.at(-1);
      if (added) {
        t.boardId = added.id;
        if (runBy === "local") await this.d.board.change("roee", [{ op: "edit", id: added.id, forKesher: true }]).catch(() => undefined);
        // "local ok": the cooldown hand-off may give it to the local model while Claude is cooling down.
        else if (spec.localOk && runBy === "opus") await this.d.board.change("roee", [{ op: "edit", id: added.id, localOk: true }]).catch(() => undefined);
      }
    }
  }

  /** The ask or the notice of a task that just became runnable, and its executor's pump. */
  private tellNew(t: InboxTaskView, quiet = false): void {
    const spec = t;
    const runBy = t.runBy;
    // An Antigravity task: the PC asks right away (on the PC and the phone); it starts only on the user's tap.
    // (A task the work loop makes is offered later, one ask at a time: see offerWaiting.)
    if (!this.feeding && !quiet) {
      // Several tasks at once (a research report) are told as one digest push (inbox-burst.ts); the asks stay in the app.
      const asked = runBy === "antigravity" && this.makeAsk(t, undefined, false, true);
      if (!asked && !(runBy === "claude" && this.cs.askRun && this.makeAsk(t))) this.burst.add({ id: spec.id, title: spec.title, kind: "auto", single: () => this.d.notify(fromEn("📥 משימה חדשה בתיבה", "📥 A new task in the inbox"), `${spec.id}: ${spec.title}`) });
    }
    if (runBy === "claude" && !this.cs.askRun) void this.pumpClaude().catch(() => undefined);
    if (runBy === "codex") void this.pumpCodex().catch(() => undefined);
  }

  /**
   * Releases a held task: it takes its executor's usual waiting state (and runs as any new task would).
   *
   * @param id - The task.
   */
  async release(id: string): Promise<InboxTaskView> {
    await this.current();
    const t = this.find(id);
    if (t.status !== "held") throw fail("The task is not held.", 409);
    delete t.held;
    t.status = t.runBy === "local" || t.runBy === "opus" ? "queued" : "waiting";
    if (t.runBy === "claude") t.note = this.claudeNote();
    else delete t.note;
    await this.addToBoard(t, t, t.runBy);
    this.tellNew(t);
    await this.save();
    void this.pumpGemini().catch(() => undefined);
    void this.pumpOpencode().catch(() => undefined);
    void this.pumpGhostcli().catch(() => undefined);
    void this.pumpGeminiCode().catch(() => undefined);
    void this.pumpAntigravity().catch(() => undefined);
    this.mirror([[`tasks/${t.id}.md`, taskFileText(t)]], `inbox: task ${t.id}`, "the task");
    return t;
  }

  /** Local-model tasks end when self-work marks their board item done or blocked. */
  private async followBoard(): Promise<void> {
    if (!this.d.board) return;
    const board = await this.d.board.read().catch(() => undefined);
    if (!board) return;
    for (const t of this.saved.tasks) {
      if (t.runBy !== "local" || t.status !== "queued" || !t.boardId) continue;
      const item = board.tasks.find((x) => x.id === t.boardId);
      if (item && (item.status === "open" || item.status === "claimed")) {
        // Shown on the hub: open = waits for the local agent, claimed = it is working on it.
        if (t.boardState !== item.status) t.boardState = item.status;
        continue;
      }
      if (!item || (item.status !== "done" && item.status !== "blocked")) continue;
      t.status = item.status === "done" ? "done" : "failed";
      t.summary = (item.result ?? "").slice(0, 2000);
      t.endedAt = this.now();
      t.resultWritten = false;
      // A local task ended: the next one of its line is asked about or started (queue pump).
      if (this.lines.size("local")) this.pendingDone.local = t.title;
    }
  }

  /**
   * A task from the Kesher Cloud hub that targets Antigravity: prepared in the queue (linked to its board item, whose
   * result goes back to the hub), and it waits for Run on the PC like every Antigravity task. The phone may see it,
   * never start it.
   *
   * @param t - The hub's task (its spec is data).
   * @param boardId - The board item hub-client.ts made for it.
   */
  async fromHub(t: { taskId: string; title: string; spec: string }, boardId: string | undefined): Promise<void> {
    await this.current();
    const id = `h-${slugOf(t.taskId).slice(0, 40)}`;
    if (!validTaskId(id) || this.saved.tasks.some((x) => x.id === id)) return;
    const s = this.s;
    await this.enqueue({ id, title: t.title.slice(0, 200), executor: "antigravity", risk: "medium", from: "hub", base: "origin/main", allowedPaths: [...s.allowedPaths], forbiddenPaths: [...s.forbiddenPaths], check: "", maxMinutes: s.maxMinutes, maxFiles: 15, goal: t.spec.slice(0, 6000) }, boardId);
    await this.save();
  }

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
  async fromDrive(t: { id: string; title: string; goal: string; executor: string }): Promise<boolean> {
    await this.current();
    if (!validTaskId(t.id) || this.saved.tasks.some((x) => x.id === t.id)) return false;
    const s = this.s;
    const executor: InboxTaskSpec["executor"] = t.executor === "claude" || t.executor === "opus" ? "opus" : "antigravity";
    const spec: InboxTaskSpec = { id: t.id, title: t.title.trim().slice(0, 200) || "Task", executor, risk: "medium", from: "device", base: "origin/main", allowedPaths: [...s.allowedPaths], forbiddenPaths: [...s.forbiddenPaths], check: "", maxMinutes: s.maxMinutes, maxFiles: 15, goal: t.goal.trim().slice(0, 6000) || t.title.trim().slice(0, 200) };
    const parsed = parseTaskFile(taskFileText(spec), spec.id, s);
    if ("error" in parsed) return false;
    await this.enqueue(parsed.spec);
    await this.save();
    return true;
  }

  /**
   * A task the user writes in the app ("+ Task", also from the phone): added to the queue and written to the inbox
   * branch so Claude sees it too.
   *
   * @param input - Title, goal and the rest; paths and limits default to Settings. `extraPaths`: more folders the task
   *   may change, only `integrations/<engine>/<folder>/**` (an engine plugin's AI-converted copy, engine-support.ts). `maxFiles`: 1–60 (default 15).
   *   `paths`: the task's own allowed paths (the Claude connector's `kesher_add_code`), instead of Settings' list; each must be a plain relative path
   *   inside Settings' allowed paths, or the task is refused.
   */
  async add(input: { title: string; goal: string; executor?: string; risk?: string; check?: string; acceptance?: string; extraPaths?: string[]; paths?: string[]; maxFiles?: number; size?: string; kind?: string; source?: string; priority?: string; category?: string; held?: boolean; quiet?: boolean }): Promise<InboxTaskView> {
    await this.current();
    const s = this.s;
    const title = String(input.title ?? "").trim().slice(0, 200);
    const goal = String(input.goal ?? "").trim().slice(0, 6000);
    if (!title || !goal) throw fail("A task needs a title and a goal.", 400);
    // A research task ("research only", no code) is marked so: free Gemini and Antigravity take it (25.11: four research
    // tasks went to the Claude queue as code tasks).
    const research = input.kind === "research" || (input.kind === undefined && /^research\b|^מחקר/i.test(input.title.trim()) && /research only|no code|רק מחקר/i.test(input.goal));
    // A design task (its output is a design-doc board or a mockup) is marked so for the task inbox's design tab.
    const design = !research && (input.kind === "design" || (input.kind === undefined && isDesignTask({ title, goal, allowedPaths: input.extraPaths ?? [] })));
    // One open design task per screen (the connector's kesher_add_design, the lead chat and "+ Task" all come here).
    if (design) {
      const same = await this.openDesignFor(title, goal);
      if (same && "task" in same) return same.task;
      if (same) throw fail(`A design proposal for this screen waits for review (${same.proposal}, Designs tab), so no new design task was made.`, 409);
    }
    if (!research && !design) await this.refuseTakenPart(title);
    const id = await this.newTaskId();
    const wanted = input.executor === "claude-code" ? "claude" : input.executor;
    const executor = ["auto", "antigravity", "local", "opus", "opencode", "ghostcli", "gemini-code", "claude", "codex", "gemini"].includes(String(wanted)) ? (wanted as InboxTaskSpec["executor"]) : "auto";
    const size = ["S", "M", "L"].includes(String(input.size)) ? (input.size as InboxTaskSpec["size"]) : undefined;
    const risk = ["low", "medium", "high"].includes(String(input.risk)) ? (input.risk as InboxTaskSpec["risk"]) : "medium";
    const own = (input.paths ?? []).slice(0, 20);
    if (own.some((p) => !validCodePath(p) || !matchesAny(p.replace(/\*+/g, "x"), s.allowedPaths))) throw fail("A path of the task is not a plain relative path inside the allowed paths.", 400);
    const spec: InboxTaskSpec = { id, title, executor, risk, from: "roee", base: "origin/main", allowedPaths: design ? [`${DESIGN_TASK_PATH}**`] : own.length ? own : [...s.allowedPaths, ...(input.extraPaths ?? []).filter((x) => /^integrations\/[a-z]+\/[\w.-]+\/\*\*$/.test(x) && !x.includes("..")).slice(0, 2)], forbiddenPaths: [...s.forbiddenPaths], check: String(input.check ?? "").trim().slice(0, 300), maxMinutes: s.maxMinutes, maxFiles: Math.min(60, Math.max(1, Math.round(Number(input.maxFiles) || 15))), goal, category: isTaskCategory(input.category) ? input.category : classifyCategory({ title, goal, ...(input.source ? { source: input.source } : {}) }), ...(size ? { size } : {}), ...priorityOf(String(input.priority ?? "")), ...(research ? { kind: "research" as const } : design ? { kind: "design" as const } : {}), ...(input.acceptance?.trim() ? { acceptance: input.acceptance.trim().slice(0, 3000) } : {}), ...(input.source && /^[\w./-]{1,200}$/.test(input.source) && !input.source.includes("..") ? { source: input.source } : {}) };
    // The same checks as a file from git (the text is data either way).
    const parsed = parseTaskFile(taskFileText(spec), spec.id, s);
    if ("error" in parsed) throw fail(parsed.error, 400);
    // `quiet`: made by the work feeder, not by a person: no "new task" note (the board shows it).
    const t = await this.enqueue(parsed.spec, undefined, input.held === true, input.quiet === true);
    await this.save();
    // A held task is only saved here: no pump, no branch file, no board item until it is released.
    if (input.held) return t;
    void this.pumpGemini().catch(() => undefined);
    void this.pumpOpencode().catch(() => undefined);
    void this.pumpGhostcli().catch(() => undefined);
    void this.pumpGeminiCode().catch(() => undefined);
    void this.pumpCodex().catch(() => undefined);
    void this.pumpAntigravity().catch(() => undefined);
    // The branch copy is a mirror: the task is saved above. Its write waits behind a running commit (pull and push, up
    // to a minute), so the caller does not (06.12: the connector's add timed out on the hub while a push ran).
    this.mirror([[`tasks/${spec.id}.md`, taskFileText(parsed.spec)]], `inbox: task ${spec.id}`, "the task");
    return t;
  }

  /**
   * Refuses a new task for a part that is held, built or merged: by this computer's own tasks, else by the shared list as
   * last fetched (no network; a start reads it again).
   *
   * @throws 409 with the branch that has the part, in Hebrew and English.
   */
  private async refuseTakenPart(title: string): Promise<void> {
    const part = partIdOf(title);
    if (!part) return;
    let taken: Taken | undefined;
    for (const t of this.saved.tasks) {
      const item = itemOf(t);
      if (!sameWork(item, part) || t.status === "skipped" || t.status === "declined") continue;
      const state: ClaimState | undefined = t.built ? "merged" : t.status === "done" || t.pushed ? "built" : this.holdsItem(t) ? "held" : undefined;
      if (state) taken = { item, state, by: t.id, ...(t.branch ? { branch: t.branch } : {}) };
    }
    if (!taken && this.repoFolder() && !this.projectGone()) {
      const entries = await this.claims.entries().catch(() => []);
      // An own task's record is judged by that task above; one whose task is gone still counts.
      const other = entries.find((e) => sameWork(e.item, part) && claimBlocks(e, this.claims.holder, "new", this.now()));
      if (other) taken = { item: other.item, state: other.state, by: other.holder, ...(other.branch ? { branch: other.branch } : {}) };
    }
    if (taken) throw fail(takenText(taken, "לכן לא נוצרה משימה", "so no task was made"), 409);
  }

  /** The Designs tab's proposals (set by the server once they exist; useDesignProposals). */
  private designProposals: () => Promise<ReadonlyArray<{ id: string; screen: string; state: string }>> = async () => [];

  /**
   * Lets the duplicate guard see the Designs tab's proposals: a screen whose proposal waits for review gets no new
   * design task (design-auto.ts findOpenDesignProposal).
   *
   * @param list - Reads the proposals (a failed read counts as none).
   */
  useDesignProposals(list: () => Promise<ReadonlyArray<{ id: string; screen: string; state: string }>>): void {
    this.designProposals = list;
  }

  /**
   * The duplicate guard of every design task add (Roee, 06.12): a design task for a screen that already has an open one
   * (not started yet) adds its change to that task's goal, once, and returns it instead; a screen whose proposal waits
   * for review is named. Running tasks are not joined (their run already read the goal).
   *
   * @param title - The new task's title (`עיצוב: <screen>`).
   * @param goal - The new task's goal (designTaskGoal).
   * @param sha - The commit of the change, when it came from one.
   * @returns The open task (marked `existing`), the waiting proposal's id, or undefined to make the task.
   */
  private async openDesignFor(title: string, goal: string, sha?: string): Promise<{ task: InboxTaskView } | { proposal: string } | undefined> {
    const key = designTaskKey({ title, goal });
    const same = findOpenDesignTask(this.saved.tasks, key);
    if (same) {
      const merged = mergeDesignGoal(same.goal, goal, sha);
      if (merged !== same.goal) {
        same.goal = merged;
        this.refreshSensitivity(same);
        await this.save();
        this.mirror([[`tasks/${same.id}.md`, taskFileText(same)]], `inbox: ${same.id} also takes a new change of its screen`, "the task");
      }
      return { task: { ...same, existing: true } };
    }
    const proposal = findOpenDesignProposal(await this.designProposals().catch(() => []), key);
    return proposal ? { proposal: proposal.id } : undefined;
  }

  /**
   * Folds the duplicate design tasks made before the guard (once per start; idempotent): per screen the oldest open
   * task stays with the others' changes in its goal, and every later one that never ran and no Gemini agent holds is
   * skipped with a note naming it. Running and ended tasks are never touched.
   *
   * @returns The folded ids, `<id>→<kept id>`.
   */
  private async foldDuplicateDesigns(): Promise<string[]> {
    const { folds, goals } = planDesignDedupe(this.saved.tasks);
    if (!folds.length) return [];
    for (const [id, goal] of goals) {
      const t = this.saved.tasks.find((x) => x.id === id);
      if (t) {
        t.goal = goal;
        this.refreshSensitivity(t);
      }
    }
    for (const f of folds) {
      const t = this.saved.tasks.find((x) => x.id === f.id);
      if (!t) continue;
      t.status = "skipped";
      t.endedAt = this.now();
      t.note = `A duplicate of ${f.into} (the same screen): its change was added to that task.`;
      this.lines.remove(t.id);
      delete t.runAsk;
      t.resultWritten = false;
      if (t.boardId) await this.d.board?.change("roee", [{ op: "block", id: t.boardId, result: `A duplicate of ${f.into} in the task inbox.` }]).catch(() => undefined);
    }
    const ids = folds.map((f) => `${f.id}→${f.into}`);
    console.info(`[task-inbox] folded duplicate design tasks: ${ids.join(", ")}`);
    await this.save().catch(() => undefined);
    return ids;
  }

  /** Every branch write the adds started without waiting, chained (tests and closing wait for it). */
  private mirrorWrites: Promise<void> = Promise.resolve();

  /**
   * Writes new task files to the inbox branch without making the caller wait: the tasks are already saved locally, and
   * the branch write can sit behind a running commit (pull and push, up to a minute). Used by every add path (a task,
   * a report's tasks, design tasks) so none holds a route or the server's work up (06.12 loop blockers).
   *
   * @param files - The branch files to write (`tasks/<id>.md` and their text).
   * @param message - The commit message.
   * @param what - What the files are, for `lastError` ("the task", "the tasks", "the design tasks").
   */
  private mirror(files: Array<[string, string]>, message: string, what: string): void {
    const s = this.s;
    if (!s.enabled || !s.repo || !files.length) return;
    const write = this.commitToInbox(files, message).catch((e) => {
      this.saved.lastError = `Could not write ${what} to ${s.branch}: ${(e as Error).message.slice(0, 160)}`;
    });
    this.mirrorWrites = Promise.all([this.mirrorWrites, write]).then(() => undefined);
  }

  /** Settles when the branch writes that adds started are done (or failed; failures are in `lastError`). */
  mirrorSettled(): Promise<void> {
    return this.mirrorWrites;
  }

  /**
   * Records a research that already happened outside the inbox (the Gemini research reader, gemini-reader.ts) as a done
   * "research" item, so Claude sees it through `kesher_tasks` without reading files. It is never queued, routed, put on
   * the board or written to the inbox branch (nothing runs, nothing leaves this computer).
   *
   * @param input - The title, a short summary (the card's report) and the saved file's path (`source`).
   * @returns The new done task.
   */
  async recordResearch(input: { title: string; summary: string; source?: string }): Promise<InboxTaskView> {
    await this.current();
    const id = await this.newTaskId();
    const summary = String(input.summary ?? "").trim().slice(0, 2000);
    const t: InboxTaskView = {
      id, title: String(input.title ?? "").trim().slice(0, 200) || id, executor: "gemini", kind: "research", size: "S", risk: "low", from: "self-work", base: "origin/main",
      allowedPaths: [], forbiddenPaths: [], check: "", maxMinutes: 0, maxFiles: 1, goal: "Gemini scheduled research (read by KesherAI's research reader).",
      ...(input.source && /^[\w./-]{1,200}$/.test(input.source) && !input.source.includes("..") ? { source: input.source } : {}),
      status: "done", runBy: "gemini", branch: "", addedAt: this.now(), startedAt: this.now(), endedAt: this.now(), summary, researchReport: summary,
      note: "Read from Gemini's scheduled research; nothing ran here.", resultWritten: true,
    };
    this.saved.tasks.push(t);
    this.trimTasks();
    await this.save();
    return t;
  }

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
  async addResearchTasks(items: ReadonlyArray<{ title: string; goal: string; check: string; size: "S" | "M" | "L"; kind: "code" | "research"; executor: "local" | "antigravity" | "auto" }>, source?: string, category?: TaskCategory): Promise<InboxTaskView[]> {
    await this.current();
    const s = this.s;
    const out: InboxTaskView[] = [];
    const files: Array<[string, string]> = [];
    const src = source && /^[\w./-]{1,200}$/.test(source) && !source.includes("..") ? { source } : {};
    // Idempotent: a task the report already made (kept in `researchMade`, which outlives the capped task list), or one that
    // matches an inbox task of any status by its title key, is not added again; a match on an open task gets a note.
    const made = (this.saved.researchMade ??= []);
    const madeSet = new Set(made);
    const fresh: typeof items[number][] = [];
    for (const it of items) {
      const key = titleKey(it.title);
      if (!key) continue;
      const mark = `${source ?? ""}#${key}`;
      if (madeSet.has(mark)) continue;
      const same = this.saved.tasks.find((t) => !(t.kind === "research" && t.executor === "gemini") && titleKey(t.title) === key);
      if (same) {
        madeSet.add(mark); made.push(mark);
        if (!["done", "skipped", "declined", "failed"].includes(same.status)) {
          const more = `Also in ${source ?? "another report"}.`;
          if (!(same.note ?? "").includes(more)) same.note = `${same.note ? `${same.note} ` : ""}${more}`.slice(0, 500);
        }
        continue;
      }
      if (fresh.some((f) => titleKey(f.title) === key)) continue;
      fresh.push(it);
    }
    this.feeding = true;
    try {
      for (const it of fresh.slice(0, 8)) {
        made.push(`${source ?? ""}#${titleKey(it.title)}`);
        const spec: InboxTaskSpec = {
          id: await this.newTaskId(), title: it.title.trim().slice(0, 200), executor: it.executor, risk: it.size === "S" ? "low" : "medium", from: "self-work", base: "origin/main",
          allowedPaths: [...s.allowedPaths], forbiddenPaths: [...s.forbiddenPaths], check: "", maxMinutes: s.maxMinutes, maxFiles: it.size === "S" ? 3 : it.size === "M" ? 15 : 30,
          goal: it.goal.trim().slice(0, 6000), size: it.size, ...(it.kind === "research" ? { kind: "research" as const } : {}), ...(it.check.trim() ? { acceptance: it.check.trim().slice(0, 3000) } : {}), ...src,
          // The report's topic category (research-refill.ts / task-category.ts): its tasks go in the same place in the order.
          ...(category && isTaskCategory(category) ? { category } : {}),
        };
        const parsed = parseTaskFile(taskFileText(spec), spec.id, s);
        if ("error" in parsed) { console.warn(`[inbox] research task refused: ${parsed.error}`); continue; }
        out.push(await this.enqueue(parsed.spec));
        files.push([`tasks/${spec.id}.md`, taskFileText(parsed.spec)]);
      }
    } finally {
      this.feeding = false;
    }
    if (made.length > 3000) this.saved.researchMade = made.slice(-3000);
    if (!out.length) { await this.save(); return out; }
    await this.save();
    this.d.notify(fromEn("📥 משימות חדשות מהמחקר", "📥 New tasks from research"), `${fromEn(out.length === 1 ? "משימה אחת" : `${out.length} משימות`, `${out.length} task${out.length === 1 ? "" : "s"}`)}: ${out.map((t) => t.title).join("; ")}`.slice(0, 300));
    void this.pumpGemini().catch(() => undefined);
    void this.pumpGhostcli().catch(() => undefined);
    this.mirror(files, `inbox: ${out.length} task${out.length === 1 ? "" : "s"} from research`, "the tasks");
    return out;
  }

  /**
   * A new task id, unique and rising within the day (inbox-ids.ts): above the saved counter and every id still known
   * (the list and the closed-ids ledger). Raises the counter; while another writer may write the queue file, the counter
   * is written under its lock at once. The caller saves the state with the new task.
   *
   * @returns The id (`r-YYYYMMDD-NN`).
   */
  private async newTaskId(): Promise<string> {
    let id = "";
    const take = () => {
      const known = [...this.saved.tasks.map((t) => t.id), ...(this.saved.closedIds ?? [])];
      const next = nextTaskId(this.saved.idSeq, this.now(), known);
      this.saved.idSeq = next.seq;
      id = next.id;
    };
    if (!this.d.sharedQueue || this.d.sharedQueue()) {
      // The task is made only after a few waits: its number is written first, so another writer cannot take it too.
      await this.underLock(take).catch((e: unknown) => console.warn(`[task-inbox] a new task's number could not be written first: ${(e as Error).message.slice(0, 200)}`));
    }
    if (!id) take();
    return id;
  }

  /**
   * Removes the done research items {@link recordResearch} made for these saved files (the Gemini reader's one-time
   * clean-ups). Only its own items: executor "gemini", kind "research", and a matching source (or, without one, the file
   * its summary names).
   *
   * @param sources - The saved files' paths, as given to recordResearch.
   * @returns How many items were removed.
   */
  async dropResearch(sources: readonly string[]): Promise<number> {
    await this.current();
    const gone = new Set(sources);
    const before = this.saved.tasks.length;
    // An item without a source (files in KesherAI's data folder) names its file in the summary: "<title>: saved to <file>; …".
    const fileOf = (t: InboxTaskView): string | undefined => t.source ?? /: saved to ([^;\s]+);/.exec(t.summary ?? "")?.[1];
    this.saved.tasks = this.saved.tasks.filter((t) => {
      const f = t.executor === "gemini" && t.kind === "research" ? fileOf(t) : undefined;
      return !(f !== undefined && gone.has(f));
    });
    const n = before - this.saved.tasks.length;
    if (n) await this.save();
    return n;
  }

  /**
   * Writes files to the inbox branch in its own worktree (`.kesher/worktrees/inbox`) at once, and queues their commit
   * as KesherAI (commit-batch.ts: one add, commit, pull and push for every write of a few minutes). One writer per file
   * (Claude writes tasks/, KesherAI results/), so a rebase never conflicts. A write whose files already read the same
   * queues nothing.
   */
  private async commitToInbox(files: Array<[string, string]>, message: string): Promise<void> {
    // Checked per write, so a bad file fails its own caller and nothing is written.
    for (const [path, text] of files) {
      if (!/^(tasks|results)\/[a-z0-9-]+\.md$/.test(path)) throw new Error("Bad inbox path.");
      const reasons = scanDiff(text.split("\n").map((l) => `+${l}`).join("\n"), this.d.me);
      if (reasons.length) throw new Error(`The file would show ${reasons.map((r) => r.kind).join(", ")}; not written.`);
    }
    const changed = await this.commits.exclusive(async () => {
      const wt = await this.inboxWorktree();
      let n = 0;
      for (const [path, text] of files) {
        if ((await readFile(join(wt, path), "utf8").catch(() => undefined)) === text) continue;
        await mkdir(dirname(join(wt, path)), { recursive: true });
        await writeFile(join(wt, path), text);
        n++;
      }
      return n;
    });
    if (changed) await this.commits.mark(message);
  }

  /** Commits the writes that still wait for others (the app is closing). */
  flushCommits(): Promise<void> {
    return this.commits.flush();
  }

  /** The inbox branch's own worktree, made (from the local or remote branch, or as a new orphan) when missing. */
  private async inboxWorktree(): Promise<string> {
    const repo = this.repo();
    const br = this.branch();
    const wt = worktreeFolder(repo, "inbox");
    if (existsSync(wt)) return wt;
    const remote = (await this.d.git(repo, ["rev-parse", "--verify", "--quiet", `refs/remotes/origin/${br}`])).code === 0;
    await excludeWorktrees(repo, this.gitStrict);
    await mkdir(dirname(wt), { recursive: true });
    await this.d.git(repo, ["worktree", "prune"]);
    const local = (await this.d.git(repo, ["rev-parse", "--verify", "--quiet", `refs/heads/${br}`])).code === 0;
    const made = local ? await this.d.git(repo, ["worktree", "add", wt, br]) : remote ? await this.d.git(repo, ["worktree", "add", "-b", br, wt, `refs/remotes/origin/${br}`]) : await this.d.git(repo, ["worktree", "add", "--orphan", "-b", br, wt]);
    if (made.code !== 0) throw new Error(made.out.slice(0, 300));
    return wt;
  }

  /**
   * The commit for one batch of writes (see {@link commitToInbox}): one `git add` of every changed file under tasks/
   * and results/ (also any left by an app that closed before its commit), one commit, then a pull and a push. Nothing
   * changed and nothing left unpushed: no git work beyond the status look.
   */
  private async commitNow(message: string): Promise<void> {
    const repo = this.repo();
    const br = this.branch();
    const wt = worktreeFolder(repo, "inbox");
    if (!existsSync(wt)) return;
    const status = await this.d.git(wt, ["status", "--porcelain", "--", "tasks", "results"]);
    if (status.code !== 0) throw new Error(status.out.slice(0, 300));
    const remote = (await this.d.git(repo, ["rev-parse", "--verify", "--quiet", `refs/remotes/origin/${br}`])).code === 0;
    if (status.out.trim()) {
      // Only the folders that exist: a missing one fails the whole add (a new branch has no results/ yet).
      await this.d.git(wt, ["add", "-A", "--", ...["tasks", "results"].filter((p) => existsSync(join(wt, p)))]);
      const c = await this.d.git(wt, [...AUTHOR, "commit", "--quiet", "--no-verify", "-m", message]);
      if (c.code !== 0 && !/nothing to commit|no changes added/i.test(c.out)) throw new Error(c.out.slice(0, 300));
    } else if (remote) {
      // Nothing new: push only when an earlier push failed and left commits behind.
      const ahead = await this.d.git(wt, ["rev-list", "--count", `refs/remotes/origin/${br}..HEAD`]);
      if (ahead.code === 0 && ahead.out.trim() === "0") return;
    } else if ((await this.d.git(wt, ["rev-parse", "--verify", "--quiet", "HEAD"])).code !== 0) {
      return;
    }
    if (remote) {
      const pulled = await this.d.git(wt, ["-c", "rebase.autoStash=true", ...AUTHOR, "pull", "--quiet", "--rebase", "origin", br], 60_000);
      if (pulled.code !== 0) await this.d.git(wt, ["rebase", "--abort"]).catch(() => undefined);
    }
    await pushRef(this.d.git, wt, br, br);
  }

  /**
   * Runs the free-Gemini research tasks (route B) by themselves, one at a time: no Run press is needed, because the
   * free Gemini key is the user's own API key and not an agent's account. A task waits with a note when no "gemini"
   * provider is configured. When the key's limit is reached the run stops and the task is deferred to the reset; it
   * gets at most one automatic retry after that, never a loop.
   *
   * @returns Resolves when no task is left to run now.
   */
  pumpGemini(): Promise<void> {
    this.geminiRun ??= this.doGemini().finally(() => {
      this.geminiRun = undefined;
    });
    return this.geminiRun;
  }

  private async doGemini(): Promise<void> {
    await this.current();
    const s = this.s;
    if (!s.enabled || s.paused) return;
    for (;;) {
      const now = this.now();
      const due = (x: InboxTaskView) => x.runBy === "gemini" && (x.status === "waiting" || (x.status === "deferred-quota" && (!x.autoRetried || x.searchRetry === "waiting") && x.retryAt !== undefined && x.retryAt <= now));
      await this.reread();
      if (this.dc.on) await this.refreshOrder().catch(() => undefined);
      const t = this.pickNext(due);
      if (!t) return;
      if (await this.drainNote(t)) return;
      if ((this.saved.geminiUntil ?? 0) > now) {
        // The free key's limit is on: the failover may give the task to an executor with quota.
        await this.quotaFailover().catch(() => undefined);
        return;
      }
      const r = this.d.research;
      if (!r?.ready()) {
        const note = "Waiting for a Gemini connection: add Google Gemini with a free AI Studio key (Settings > Connections).";
        if (t.note !== note) {
          t.note = note;
          await this.save();
        }
        return;
      }
      await this.runGemini(t, (q, signal) => r.run(q, signal));
    }
  }

  /**
   * One research run, to its end (done, failed or deferred by the quota): on the free Gemini key, or on GhostCLI
   * (`gh`: its models in order, each request through the privacy guard; a 429 cools that model and the next one goes on).
   *
   * @param t - The research task.
   * @param ask - Writes the report for the question.
   * @param gh - GhostCLI runs it (its own counters and cooldowns), not Gemini.
   */
  private async runGemini(t: InboxTaskView, ask: (question: string, signal: AbortSignal) => Promise<string>, gh = false): Promise<void> {
    const claimed = await this.claim(t, gh ? "ghostcli" : "gemini", t.startedAt, () => {
      if (t.status === "deferred-quota") {
        // The search retry is its own (a quota stop's one retry stays for a quota stop).
        if (t.searchRetry === "waiting") t.searchRetry = "used";
        else t.autoRetried = true;
      }
      Object.assign(t, { status: "running" as InboxStatus, startedAt: this.now(), resultWritten: false });
      for (const k of ["endedAt", "note", "summary", "retryAt", "researchReport"] as const) delete t[k];
    });
    if (!claimed) return;
    await this.save();
    this.d.notify(gh ? fromEn("👻 המחקר התחיל (GhostCLI)", "👻 Research started (GhostCLI)") : fromEn("✦ המחקר התחיל (Gemini חינמי)", "✦ Research started (free Gemini)"), `${t.id}: ${t.title}`);
    const stop = new AbortController();
    if (gh) this.ghostcliStops.set(t.id, { id: t.id, ctl: stop });
    else this.geminiStop = stop;
    // A research run has no steps or files to watch: only the safety ceiling stops it.
    const timer = setTimeout(() => stop.abort(), limitsFor(t.maxMinutes, this.s).ceilingMs);
    let status: InboxStatus = "done";
    let searchDeferred = false;
    try {
      const question = researchQuestion(t);
      // The time limit holds even if a search or a page read ignores the signal (a run once hung for two hours).
      const report = (await Promise.race([
        ask(question, stop.signal),
        new Promise<never>((_, rej) => stop.signal.addEventListener("abort", () => rej(new Error("Stopped at the safety limit.")), { once: true })),
      ])).trim();
      if (!report) throw new Error("The model wrote no report.");
      // A report still cut off or without its Tasks after the extra passes: done, with a warning (deep-research.ts).
      const warn = new RegExp(`\\s*${REPORT_INCOMPLETE} ?(.*)$`, "s").exec(report);
      const clean = warn ? report.slice(0, warn.index).trim() : report;
      if (warn) t.note = `Done with a warning: report incomplete (${(warn[1] || "cut off").trim().slice(0, 120)}). Run it again or finish it by hand.`;
      // Capped like its results file (task-inbox.ts): a model's runaway answer never bloats the saved inbox.
      t.researchReport = clean.slice(0, 60_000);
      await this.saveToLibrary(t, clean);
      t.summary = clean.slice(0, 2000);
    } catch (e) {
      const msg = (e as Error).message || String(e);
      if (!stop.signal.aborted && msg.includes(NO_SEARCH_START) && (t.searchTries ?? 0) < MAX_SEARCH_TRIES) {
        // The web search found nothing (engines blocking or down), not the model: it waits and tries again, each wait
        // twice the one before (30, 60, 120 minutes), unless another executor takes it meanwhile (the failover below).
        // First, because the reasons may carry an engine's "429", which is not Gemini's quota.
        status = "deferred-quota";
        searchDeferred = true;
        t.searchTries = (t.searchTries ?? 0) + 1;
        t.searchRetry = "waiting";
        t.retryAt = this.now() + searchBackoffMs(t.searchTries);
        this.saved.searchUntil = t.retryAt;
        t.note = `${msg.slice(0, 340)} — not the model's failure; it tries again by itself at ${new Date(t.retryAt).toISOString()} (try ${t.searchTries} of ${MAX_SEARCH_TRIES}), or another executor takes it.`;
      } else if (!stop.signal.aborted && msg.startsWith(NO_SEARCH_START)) {
        // Its search retries are used: it ends here (an engine's "429" in the reasons is not a model's quota).
        status = "failed";
        t.note = `The research failed: ${msg.slice(0, 400)}`;
      } else if (gh && !stop.signal.aborted && (isQuotaError(msg) || /\b(500|502|503|504)\b|UNAVAILABLE|overloaded/i.test(msg))) {
        // Every GhostCLI model was cooling or busy: wait for the first one back (its own cooldowns, never Gemini's).
        const cools = Object.values(this.ghostcliCooldowns());
        if (isQuotaError(msg)) this.noteLimit("ghostcli", msg);
        status = "deferred-quota";
        t.retryAt = cools.length ? Math.min(...cools) : this.now() + 15 * 60_000;
        t.note = `GhostCLI's models are cooling down or busy; it goes again by itself at ${new Date(t.retryAt).toISOString()}.`;
      } else if (isQuotaError(msg)) {
        // A limit, quota or billing offer: stop here and wait for the reset. Never retried in a loop, never paid.
        const q = quotaUntil(msg, this.now());
        this.saved.geminiUntil = q.until;
        this.noteLimit("gemini", msg);
        status = "deferred-quota";
        if (!t.autoRetried) t.retryAt = q.until;
        t.note = `The free Gemini limit was reached; ${t.autoRetried ? "run it again later." : `it tries once more after ${new Date(q.until).toISOString()}.`}`;
      } else if (!stop.signal.aborted && /\b(500|502|503|504)\b|UNAVAILABLE|overloaded|try again later/i.test(msg)) {
        // Google busy (the free tier answers 503 "overloaded" at peak hours): not a failure, wait and try once more.
        status = "deferred-quota";
        if (!t.autoRetried) t.retryAt = this.now() + 15 * 60_000;
        t.note = `Gemini is busy right now (${/\b(5\d\d)\b/.exec(msg)?.[1] ?? "busy"}); ${t.autoRetried ? "run it again later." : "it tries once more in 15 minutes."}`;
      } else {
        status = "failed";
        t.note = stop.signal.aborted ? `${this.stopText(t, "ceiling")} (or stopped by you.)` : `The research failed: ${msg.slice(0, 300)}`;
      }
    } finally {
      clearTimeout(timer);
      if (gh) this.ghostcliStops.delete(t.id);
      else this.geminiStop = undefined;
    }
    // Gemini out of quota or busy: an automatic research task goes on GhostCLI when it may (no sensitive content).
    if (!gh && status === "deferred-quota" && !searchDeferred && t.executor === "auto" && this.ghostcliResearchOk(t)) {
      Object.assign(t, { runBy: "ghostcli" as const, status: "waiting" as InboxStatus, note: "Gemini is out or busy: GhostCLI writes this research (no sensitive content)." });
      delete t.retryAt;
      delete t.autoRetried;
      delete t.endedAt;
      await this.save();
      void this.pumpGhostcli().catch(() => undefined);
      return;
    }
    t.status = status;
    t.endedAt = this.now();
    await this.save();
    if (t.boardId && this.d.board) {
      const line = `${status}${t.note ? ` — ${t.note}` : ""}`.slice(0, 1000);
      await this.d.board.change("kesher", [status === "done" ? { op: "done", id: t.boardId, result: `done: report in results/${t.id}.md` } : status === "deferred-quota" ? { op: "note", text: line, task: t.boardId } : { op: "block", id: t.boardId, result: line }]).catch(() => undefined);
    }
    if (t.from !== "hub") await this.writeResult(t).catch((e) => {
      this.saved.lastError = `Could not write the result: ${(e as Error).message.slice(0, 160)}`;
    });
    await this.save();
    this.d.notify(`${endIcon(status)} ${t.id} ${endWord(t, status)}`, endBody(t, status), { path: `#/task-inbox/${t.id}`, ref: progressRef(t.id), kind: runEndKind(t, status), phone: bigTask(t), category: bigTask(t) ? "bigTasks" : "smallTasks" });
    this.rememberFail(t, status, this.now());
    await this.save();
    await this.retryLater(t);
    // A failed run: when most providers already failed on this task and nothing will run it again, tell Claude
    // (lead-inbox.ts `failed-on-most-providers`), once per task (sendFailedOnMost).
    if (status === "failed" && leadAlertSettings(this.d.settings().leadAlerts).on) sendFailedOnMost(t, this.d.forClaude, this.claudeAsked);
    if (t.status === "deferred-quota") await this.quotaFailover().catch(() => undefined);
  }

  /**
   * Runs the OpenCode Go code tasks by themselves, one at a time: no Run press is needed, because OpenCode Go is the
   * user's own flat-plan API key in KesherAI's own code chat, not an outside agent's account. A task waits with a note
   * while OpenCode Go is off, has no key, is at today's cap or at its plan's limit (after a 429, until the reset).
   *
   * @returns Resolves when no task is left to run now.
   */
  pumpOpencode(): Promise<void> {
    this.opencodeRun ??= this.doOpencode().finally(() => {
      this.opencodeRun = undefined;
    });
    return this.opencodeRun;
  }

  private async doOpencode(): Promise<void> {
    await this.current();
    const s = this.s;
    if (!s.enabled || s.paused || !s.repo) return;
    // A task goes again after a 429 (the next model), but a few tries per pass at most: one that stays waiting (its quota
    // is out, nothing could start) must not be picked again and again (a tight loop that never ended and kept every
    // later tick, and every task behind it, out).
    const tried = new TryCounter(MAX_TRIES_PER_PASS);
    for (;;) {
      // A task its plan's limit cut off goes again by itself once the limit is over (opencodeBlocked holds it until then).
      await this.reread();
      if (this.dc.on) await this.refreshOrder().catch(() => undefined);
      const t = this.pickNext((x) => x.runBy === "opencode" && (x.status === "waiting" || x.status === "deferred-quota") && !tried.spent(x.id));
      if (!t) return;
      tried.add(t.id);
      if (await this.drainNote(t)) return;
      // A heavy task without sensitive content goes to GhostCLI while it answers ("Heavy tasks to GhostCLI"): it becomes
      // a GhostCLI task, counted and limited there, never on OpenCode Go's counters.
      if (await this.toGhostcli(t)) continue;
      const no = this.opencodeBlocked();
      if (no) {
        if (t.note !== no) {
          t.note = no;
          await this.save();
        }
        await this.quotaFailover().catch(() => undefined);
        return;
      }
      await this.runOpencode(t, this.d.coder!);
    }
  }

  /**
   * Hands an OpenCode task to GhostCLI when the setting sends heavy tasks there: an M/L task that passes the relay's
   * content check and privacy scan, while GhostCLI answered its last check and can take a task.
   *
   * @param t - The OpenCode task about to start.
   * @returns True when it was handed over (the GhostCLI loop runs it).
   */
  private async toGhostcli(t: InboxTaskView): Promise<boolean> {
    if (t.model || !this.gcTakesHeavy || taskSize(t) === "S" || !this.saved.relayHealth?.ok || this.ghostcliBlocked()) return false;
    if (!safeForRelay(t).ok || scanDiff(this.promptFor(t, t.branch).split("\n").map((l) => `+${l}`).join("\n"), this.d.me).length) return false;
    t.runBy = "ghostcli";
    if (t.model && !this.offersModel("ghostcli", t.model)) delete t.model;
    t.branch = branchFor(t, "ghostcli");
    t.note = "A heavy task without sensitive content: GhostCLI takes it (Settings > Task inbox > GhostCLI).";
    await this.save();
    void this.pumpGhostcli().catch(() => undefined);
    return true;
  }

  /**
   * Moves one waiting OpenCode Go or Gemini code task to GhostCLI while GhostCLI has a free lane and nothing of its own:
   * the next in the queue's order that passes {@link ghostcliMayPull}, the relay's content rule and the privacy scan.
   * Nothing moves while GhostCLI is off, at its cap, cooling down or did not answer its last check.
   *
   * @returns True when a task was moved (the GhostCLI loop runs it).
   */
  private async pullToGhostcli(): Promise<boolean> {
    if (!this.gc.enabled || !this.saved.relayHealth?.ok || this.ghostcliBlocked()) return false;
    const busy = new Set([this.opencodeStop?.id, this.geminiCodeStop?.id].filter((x): x is string => !!x));
    const skip = new Set<string>();
    for (let i = 0; i < 25; i++) {
      const t = this.pickNext((x) => !skip.has(x.id) && ghostcliMayPull(x, busy));
      if (!t) return false;
      const f = this.failoverTask(t);
      if (!f.relayOk || f.sensitive) {
        skip.add(t.id);
        continue;
      }
      const from = EXECUTOR_NAMES[t.runBy] ?? t.runBy;
      t.runBy = "ghostcli";
      if (t.model && !this.offersModel("ghostcli", t.model)) delete t.model;
      t.branch = branchFor(t, "ghostcli");
      if (t.status === "deferred-quota") {
        t.status = "waiting";
        delete t.retryAt;
      }
      t.note = `GhostCLI had a free lane: it took this task from ${from} (no sensitive content).`;
      await this.save();
      return true;
    }
    return false;
  }

  /**
   * Runs the GhostCLI tasks by themselves, up to `ghostcli.parallel` at once ({@link ghostcliLanes}), beside OpenCode Go's (another service): the same coding
   * agent, its own on/off, daily cap, model order and 429 cooldowns. A task waits with a note while GhostCLI is off, has
   * no key or is at today's cap.
   *
   * @returns Resolves when no task is left to run now.
   */
  pumpGhostcli(): Promise<void> {
    // A loop that already runs (all its lanes busy) is woken to look for the new task.
    if (this.ghostcliRun) this.ghostcliWake?.();
    this.ghostcliRun ??= this.doGhostcli().finally(() => {
      this.ghostcliRun = undefined;
    });
    return this.ghostcliRun;
  }

  /**
   * Runs the waiting Gemini code tasks one at a time (code tasks on the user's free Gemini key, through the same coding
   * agent as OpenCode Go). A task waits with a note while it is off, has no key, is at its cap or the model is cooling
   * down after a 429; then the failover hands it to another executor.
   *
   * @returns Resolves when no task is left to run now.
   */
  pumpGeminiCode(): Promise<void> {
    this.geminiCodeRun ??= this.doGeminiCode().finally(() => {
      this.geminiCodeRun = undefined;
    });
    return this.geminiCodeRun;
  }

  private async doGeminiCode(): Promise<void> {
    await this.current();
    const s = this.s;
    if (!s.enabled || s.paused || !s.repo) return;
    const tried = new TryCounter(MAX_TRIES_PER_PASS);
    for (;;) {
      await this.reread();
      if (this.dc.on) await this.refreshOrder().catch(() => undefined);
      const t = this.pickNext((x) => x.runBy === "gemini-code" && (x.status === "waiting" || x.status === "deferred-quota") && !(x.status === "deferred-quota" && (x.retryAt ?? 0) > this.now()) && !tried.spent(x.id));
      if (!t) return;
      tried.add(t.id);
      if (await this.drainNote(t)) return;
      // Too large for Gemini code (an L code task): Claude takes it instead of waiting here (r-20261203-71).
      if (t.kind !== "research" && taskSize(t) === "L" && (await this.tooLargeToClaude(t, "it takes S and M tasks only"))) continue;
      const no = this.geminiCodeBlocked() ?? (t.kind === "research" ? "Gemini code takes code tasks only." : taskSize(t) === "L" ? "Gemini code takes S and M tasks only." : undefined);
      if (no) {
        if (t.note !== no) {
          t.note = no;
          await this.save();
        }
        await this.quotaFailover().catch(() => undefined);
        return;
      }
      await this.runOpencode(t, this.d.coder!);
    }
  }

  /**
   * Waits until a GhostCLI lane ends, a task is queued (the wake) or 15 seconds pass. The timer is the safety net: a
   * changed "parallel" setting or a task queued while the loop slept is then found within seconds, not when the next lane
   * ends (Roee, 10.12: four queued tasks sat beside one running lane for minutes).
   *
   * @param lanes - The running lanes.
   * @returns True when a lane ended or a task was queued (false: only the timer passed).
   */
  private async ghostcliWait(lanes: Set<Promise<void>>): Promise<boolean> {
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      const event = new Promise<void>((r) => void (this.ghostcliWake = r));
      return await Promise.race([...[...lanes, event].map((p) => p.then(() => true)), new Promise<boolean>((r) => void (timer = setTimeout(() => r(false), 15_000)))]);
    } finally {
      if (timer) clearTimeout(timer);
      this.ghostcliWake = undefined;
    }
  }

  /** How many GhostCLI tasks may start now: the setting, or 1 for an hour after a "too many at once" answer. */
  private ghostcliLaneCount(): number {
    return ghostcliLanes(this.gc.parallel, this.ghostcliSerialUntil, this.now());
  }

  /** The last GhostCLI runs, newest last (support report). */
  ghostcliRuns(): readonly GhostcliRunLog[] {
    return this.ghostcliRunLog;
  }

  private async doGhostcli(): Promise<void> {
    await this.current();
    const s = this.s;
    if (!s.enabled || s.paused || !s.repo) return;
    const tried = new TryCounter(MAX_TRIES_PER_PASS); // a few tries per task per pass (see doOpencode)
    const lanes = new Set<Promise<void>>();
    let blocked = false;
    let pulls = 0;
    const pullBackoff = new PullBackoff();
    for (;;) {
      if (blocked) break;
      // Every lane is busy: wait for one to end, or for a new task to be queued.
      if (lanes.size >= this.ghostcliLaneCount()) {
        await this.ghostcliWait(lanes);
        continue;
      }
      await this.reread();
      if (this.dc.on) await this.refreshOrder().catch(() => undefined);
      const t = this.pickNext((x) => x.runBy === "ghostcli" && !this.ghostcliActive.has(x.id) && (x.status === "waiting" || x.status === "deferred-quota") && !(x.status === "deferred-quota" && (x.retryAt ?? 0) > this.now()) && !tried.spent(x.id));
      if (!t) {
        // Nothing of its own: a free lane takes a safe task waiting on OpenCode Go or Gemini code.
        if (pulls < GHOSTCLI_PULLS_PER_PASS && pullBackoff.ready(this.now())) {
          if (await this.pullToGhostcli()) {
            pullBackoff.reset();
            pulls++;
            continue;
          }
          pullBackoff.empty(this.now());
        }
        if (!lanes.size) return;
        if (await this.ghostcliWait(lanes)) pullBackoff.reset();
        continue;
      }
      tried.add(t.id);
      if (await this.drainNote(t)) break;
      const no = this.ghostcliBlocked() ?? (t.kind === "research" && !this.d.research?.viaModel ? "GhostCLI research is not available here." : undefined);
      if (no) {
        if (t.note !== no) {
          t.note = no;
          await this.save();
        }
        await this.quotaFailover().catch(() => undefined);
        blocked = true;
        continue;
      }
      // The task is taken here, before its lane starts: nothing else can pick it again.
      this.ghostcliActive.add(t.id);
      const lane: Promise<void> = (async () => {
        try {
          if (t.kind === "research") await this.withProgress(t, () => this.runGhostcliResearch(t, this.d.coder!));
          else await this.runOpencode(t, this.d.coder!);
        } catch {
          // a failing lane ends its own task; the others go on
        } finally {
          this.ghostcliActive.delete(t.id);
        }
      })().finally(() => void lanes.delete(lane));
      lanes.add(lane);
    }
    await Promise.all(lanes);
  }

  /**
   * Whether GhostCLI may write a research task now: on, connected, under its cap, and the task's text passes the relay's
   * content check and the privacy scan (nothing private leaves).
   *
   * @param t - The research task.
   */
  private ghostcliResearchOk(t: Pick<InboxTaskSpec, "title" | "goal" | "acceptance" | "outOfScope" | "risk" | "allowedPaths" | "readFirst">): boolean {
    if (this.ghostcliBlocked() || !this.d.research?.viaModel) return false;
    return safeForRelay(t).ok && !scanDiff(researchQuestion(t).split("\n").map((l) => `+${l}`).join("\n"), this.d.me).length;
  }

  /**
   * One GhostCLI research run (Roee, 27.11): research mode exactly like Gemini's (KesherAI searches public pages and the
   * model writes one report; no shell, no repository writes; the report becomes docs/research/<id>.md with its "Tasks"
   * imported like Gemini's), on GhostCLI's models in order. Only a task whose text passes safeForRelay and the privacy
   * scan; every request and every page read goes through the privacy guard.
   *
   * @param t - The research task.
   * @param c - The coder (the GhostCLI connection).
   */
  private async runGhostcliResearch(t: InboxTaskView, c: NonNullable<TaskInboxDeps["coder"]>): Promise<void> {
    const via = this.d.research!.viaModel!;
    const ok = safeForRelay(t).ok && !scanDiff(researchQuestion(t).split("\n").map((l) => `+${l}`).join("\n"), this.d.me).length;
    const order = ok ? await this.ghostcliOrder(c, t.model) : [];
    if (ok && !order.length && pinnedModel(t)) return this.refusePinned(t, "GhostCLI לא מציע אותו", "GhostCLI does not offer it");
    if (!order.length) {
      Object.assign(t, { status: "failed" as InboxStatus, endedAt: this.now(), note: ok ? "GhostCLI has no model to offer now (check its key in Settings > Connections)." : `Not sent to GhostCLI: the task's text looks sensitive${relayRuleMark(t, researchQuestion(t), this.d.me)}.` });
      this.rememberFail(t, "failed", this.now());
      await this.save();
      return;
    }
    this.gcToday().used++;
    await this.runGemini(
      t,
      async (question, signal) => {
        let last: Error | undefined;
        for (const model of order) {
          if ((this.ghostcliCooldowns()[model] ?? 0) > this.now()) continue;
          t.modelUsed = modelLabel(model);
          this.liveTick(t.id);
          try {
            const report = await via(question, model, signal);
            this.noteRelay({ at: this.now(), id: t.id, model, status: "done", ms: this.now() - (t.startedAt ?? this.now()) });
            return report;
          } catch (e) {
            last = e as Error;
            const quota = isQuotaError(last.message);
            this.noteRelay({ at: this.now(), id: t.id, model, status: quota ? "rate-limited" : "failed", ms: this.now() - (t.startedAt ?? this.now()) });
            if (signal.aborted || !(quota || /\b(500|502|503|504)\b|UNAVAILABLE|overloaded/i.test(last.message))) throw last;
            this.blockGhostcliModel(model, quota ? retryAfterMs((e as { rateHeaders?: Record<string, string> }).rateHeaders ?? {}, last.message, this.now()) : 15 * 60_000);
          }
        }
        throw last ?? new Error("429 every GhostCLI model is cooling down.");
      },
      true,
    );
  }

  /** The folder whose drive the work folders are on (the nearest one that exists). */
  private workDir(): string {
    let dir = getWorktreesRoot() ?? this.repo();
    while (!existsSync(dir) && dirname(dir) !== dir) dir = dirname(dir);
    return dir;
  }

  private async workFree(): Promise<number | undefined> {
    return this.s.repo ? this.d.freeBytes?.(this.workDir()).catch(() => undefined) : undefined;
  }

  private spaceCleanedAt = 0;
  private waitingForSpace = false;
  private freedLast: { at: number; bytes: number } | undefined;
  private freedTotal = 0;
  /** What the last cleanup freed, as measured on the drive. */
  private sweepFreed = 0;

  /** How many task work folders are on the disk now. */
  private async workFolderCount(): Promise<number> {
    let n = 0;
    for (const root of worktreesDirs(this.repo())) n += (await readdir(root, { withFileTypes: true }).catch(() => [])).filter((e) => e.isDirectory()).length;
    return n;
  }

  /**
   * Cleans the work folders now to make room (a drive runs low, or a step failed with "No space left"), also while
   * tasks run: only their own folders are left alone. At most once in {@link SPACE_CLEAN_GAP_MS} unless `force`.
   *
   * @param force - Clean even when a cleanup just ran.
   */
  async cleanForSpace(force = false): Promise<void> {
    await this.current();
    if (!this.s.repo || (!force && this.now() - this.spaceCleanedAt < SPACE_CLEAN_GAP_MS)) return;
    this.spaceCleanedAt = this.now();
    await this.sweepWorktreesOnce().catch(() => undefined);
  }

  /** The free space of the work folders' drive and what the cleanups freed since the app started (PC Health). */
  async spaceStatus(): Promise<{ freeBytes?: number; freedBytes: number; lastBytes?: number; lastAt?: string; waiting: boolean; cleanupPaused?: boolean }> {
    await this.current();
    const free = await this.workFree();
    return { ...(free !== undefined ? { freeBytes: free } : {}), freedBytes: this.freedTotal, ...(this.freedLast ? { lastBytes: this.freedLast.bytes, lastAt: new Date(this.freedLast.at).toISOString() } : {}), waiting: this.waitingForSpace, ...(driveStopped() ? { cleanupPaused: true } : {}) };
  }

  /**
   * Keeps a task waiting while the project's drive is not connected; the space timer wakes the pumps again, so it
   * starts by itself once the drive is back.
   *
   * @param t - The task about to start.
   * @returns True when it must wait.
   */
  private async driveHold(t: InboxTaskView): Promise<boolean> {
    if (!this.projectGone()) return false;
    this.waitingForSpace = true;
    if (t.note !== DRIVE_NOTE) {
      t.note = DRIVE_NOTE;
      await this.save();
    }
    return true;
  }

  /**
   * Checks the room before a task starts: low on the work folders' drive cleans first; still too low (or the system
   * drive's guard is on) the task keeps waiting with a note, and starts by itself once there is room. The same while the project's
   * drive is not connected.
   *
   * @param t - The task about to start.
   * @returns True when it must wait.
   */
  private async spaceHold(t: InboxTaskView): Promise<boolean> {
    if (await this.driveHold(t)) return true;
    let free = await this.workFree();
    const guard = this.d.lowSpace?.() === true;
    if (guard || (free !== undefined && free < TASK_CLEAN_BELOW)) {
      await this.cleanForSpace();
      free = await this.workFree();
    }
    const short = free !== undefined && free < TASK_MIN_FREE;
    if (!guard && !short) return false;
    this.waitingForSpace = true;
    const note = guard ? LOW_SPACE_NOTE : taskSpaceNote(free!, { freed: this.sweepFreed, folders: await this.workFolderCount(), game: this.d.gameActive?.() === true });
    if (t.note !== note) {
      t.note = note;
      await this.save();
    }
    return true;
  }

  /**
   * Every {@link SPACE_TICK_MS}: cleans when the work drive runs low or the periodic sweep is due (also with the work
   * loop off), and starts the waiting tasks once there is room again.
   */
  async spaceTick(): Promise<void> {
    const free = await this.workFree();
    if ((free !== undefined && free < TASK_CLEAN_BELOW) || this.now() - this.sweptAt >= SWEEP_EVERY_MS) await this.cleanForSpace();
    await this.dropEndedOutputs().catch(() => undefined);
    this.tellCleanupPause();
    if (!this.waitingForSpace || !this.s.enabled || this.s.paused || this.d.lowSpace?.() === true) return;
    const now = await this.workFree();
    if (now !== undefined && now < TASK_MIN_FREE) return;
    this.waitingForSpace = false;
    this.wakePumps();
  }

  private cleanupPauseTold = false;

  /** The cleanup paused itself after drive errors (remove-folder.ts): says so once per pause; it resumes by itself. */
  private tellCleanupPause(): void {
    const paused = !!driveStopped();
    if (paused && !this.cleanupPauseTold) this.d.notify(bi("הניקוי בהשהיה: תקלה בכונן", "Cleanup paused: drive error"), oneLanguage(CLEANUP_PAUSED_NOTE), { path: "#/task-inbox", phone: true, category: "bigTasks" });
    this.cleanupPauseTold = paused;
  }

  /**
   * A task that failed because the drive was full: cleans and puts it back in line (at most twice), where it waits
   * until there is room.
   *
   * @param t - The task that just failed.
   * @returns Whether it went back.
   */
  private async retryNoSpace(t: InboxTaskView): Promise<boolean> {
    const text = [t.note, ...(t.checks ?? []).filter((c) => !c.ok).map((c) => c.note)].join(" ");
    const tries = this.spaceTries.get(t.id) ?? 0;
    if (t.status !== "failed" || tries >= 2 || !NO_SPACE.test(text)) return false;
    this.spaceTries.set(t.id, tries + 1);
    await this.cleanForSpace(true);
    this.waitingForSpace = true;
    t.status = t.runBy === "local" || t.runBy === "opus" ? "queued" : "waiting";
    t.note = "The drive was full: the task is back in line and starts once there is room. / הדיסק היה מלא: המשימה חזרה לתור ותתחיל כשיהיה מקום.";
    delete t.endedAt;
    t.resultWritten = false;
    await this.save();
    if (t.runBy === "antigravity") this.makeAsk(t);
    return true;
  }

  private spaceTries = new Map<string, number>();

  /**
   * While an update waits for a free moment, or the drive is almost full (the agents are paused), a task that would
   * start now waits with a note instead.
   *
   * @param t - The task that was about to start.
   * @returns True when it must not start (the update waits).
   */
  private async drainNote(t: InboxTaskView): Promise<boolean> {
    if (await this.spaceHold(t)) return true;
    const draining = this.d.draining?.() === true;
    // Autonomous work hours: a task the user started by hand is always allowed (see windowClosed). Only tasks for the
    // local model (this PC's own compute) wait for the night; cloud executors run at any hour (Roee 11.12). It goes by
    // who runs the task now (`runBy`), so a task written for the local model and handed to a cloud executor still runs.
    const shut = !draining && !this.byHand.has(t.id) && this.windowClosed(t.runBy);
    if (!draining && !shut) return false;
    const note = draining ? DRAIN_NOTE : WINDOW_NOTE;
    if (t.note !== note) {
      t.note = note;
      await this.save();
    }
    return true;
  }

  /**
   * One coding-agent task for OpenCode Go or GhostCLI (two services, one harness): its own worktree and branch (`ocgo/*`
   * or `gcli/*`), the code chat, then the same checks, commit and push as Antigravity's. Each service keeps its own
   * models, counters, cooldowns and stop.
   */
  private async runOpencode(t: InboxTaskView, c: NonNullable<TaskInboxDeps["coder"]>): Promise<void> {
    try {
      // Gemini code shares this harness but has no live note.
      await (t.runBy === "gemini-code" ? this.runOpencodeInner(t, c) : this.withProgress(t, () => this.runOpencodeInner(t, c)));
    } catch (e) {
      // A throw before the run's own `finally` (work folder, installs, a save) must not leave the task "running" with its
      // stop entry set: that showed the executor as busy and the queue never started the next task.
      this.clearStopOf(t.id);
      if (t.status === "running") {
        Object.assign(t, { status: "failed" as InboxStatus, endedAt: this.now(), note: `The run could not go on: ${((e as Error).message || String(e)).slice(0, 200)}` });
        await this.save().catch(() => undefined);
        await this.retryNoSpace(t).catch(() => undefined);
      }
      throw e;
    }
  }

  /** The progress tickers running now, Antigravity's too (with several, each updates less often). */
  private readonly tickers = new Set<ProgressTicker>();
  /** A GhostCLI, OpenCode Go, Codex or Claude Code run's ticker, by task id. */
  private readonly live = new Map<string, { runBy: InboxTaskView["runBy"]; ticker: ProgressTicker }>();

  /**
   * A run with a live progress note on the phone (inbox-progress.ts). The end note has the same id and replaces it;
   * a run that ends with no end note on the phone has its progress note cleared.
   *
   * @param t - The task.
   * @param run - The run.
   */
  private async withProgress(t: InboxTaskView, run: () => Promise<void>): Promise<void> {
    const send = this.d.progress;
    const old = this.live.get(t.id);
    // A second start of the same run is dropped by the run itself: the first one keeps its ticker.
    if (!send || old?.runBy === t.runBy) return run();
    old?.ticker.stop();
    const ticker = new ProgressTicker(() => ({ t, past: this.saved.tasks }), send, () => this.now(), this.tickers);
    const mine = { runBy: t.runBy, ticker };
    this.live.set(t.id, mine);
    ticker.start();
    try {
      await run();
    } finally {
      ticker.stop();
      if (this.live.get(t.id) === mine) {
        this.live.delete(t.id);
        this.d.progressEnd?.(progressRef(t.id));
      }
    }
  }

  /** Sends a task's progress note now when it is due (a new step, or the run has just started). */
  private liveTick(id: string): void {
    this.live.get(id)?.ticker.tick();
  }

  /**
   * Forgets the stop entry of a task that is no longer running, whichever executor held it.
   *
   * @param id - The task's id.
   */
  private clearStopOf(id: string): void {
    this.ghostcliStops.delete(id);
    if (this.geminiCodeStop?.id === id) this.geminiCodeStop = undefined;
    if (this.opencodeStop?.id === id) this.opencodeStop = undefined;
  }

  private async runOpencodeInner(t: InboxTaskView, c: NonNullable<TaskInboxDeps["coder"]>): Promise<void> {
    // A second start of a task that already works in a pooled folder: the first run goes on, nothing new is made.
    if (this.pool.holds(t.id)) return void console.info(`[task-inbox] ${t.id} is already running; the second start was dropped.`);
    const decided = { runBy: t.runBy, startedAt: t.startedAt };
    if (t.cutOff) await this.salvageCut(this.repo(), t).catch((e: unknown) => console.warn(`[inbox] ${t.id}: could not save the cut-off run's work: ${(e as Error).message.slice(0, 200)}`));
    const gh = t.runBy === "ghostcli";
    const gem = t.runBy === "gemini-code";
    const lane = gh ? "GhostCLI" : gem ? "Gemini code" : "OpenCode Go";
    const icon = gh ? "👻" : gem ? "✧" : "◈";
    const cooldowns = (): Record<string, number> => (gh ? this.ghostcliCooldowns() : gem ? this.geminiCodeCooldowns() : this.opencodeCooldowns());
    const prompt = this.promptFor(t, t.branch);
    // The same checks as a run asked by the kesherd task engine (inbox-agent-send.ts): a service that may train gets a
    // low-risk task with a clean prompt and its setting on; GhostCLI only a task without sensitive content.
    const { clean, safeTrain, trainOk, relayOk } = sendChecks(gh ? "ghostcli" : gem ? "gemini-code" : "opencode", { ...t, size: taskSize(t) }, prompt, gem ? this.gcode.freeTrainingOk : this.oc.freeTrainingOk, this.d.me);
    let freeFirst: string[];
    let order: string[];
    let paidLeft = false;
    let model: string;
    if (gh) {
      order = relayOk ? await this.ghostcliOrder(c, t.model) : [];
      if (!order.length) {
        // GhostCLI cannot take it: its prompt holds sensitive content, or no GhostCLI key or model is there.
        if (!relayOk) {
          // Security tasks go to Claude (Roee): the block reason stays in the note, the new route is named there.
          await this.moveToClaude(t, `not sent to GhostCLI: the task's text looks sensitive (the privacy scan found something)${relayRuleMark(t, prompt, this.d.me)}`, { tag: "privacy" });
          return;
        }
        if (pinnedModel(t)) return this.refusePinned(t, "GhostCLI לא מציע אותו", "GhostCLI does not offer it");
        t.note = "GhostCLI has no model to offer now (check its key in Settings > Connections).";
        t.status = "failed";
        t.endedAt = this.now();
        this.rememberFail(t, "failed", this.now());
        await this.save();
        return;
      }
      freeFirst = order;
      const first = opencodeFreeModel(order, cooldowns(), this.now());
      if (!first) {
        // Every GhostCLI model cools down after a 429: the task waits for the first one back (nothing was started).
        const back = Math.min(...order.map((m) => cooldowns()[m] ?? Infinity));
        Object.assign(t, { status: "deferred-quota" as InboxStatus, retryAt: back, note: pinnedModel(t) ? pinnedReason(t.model!, `מחכים לו עד ${new Date(back).toISOString()}`, `it waits for it until ${new Date(back).toISOString()}`) : `Every GhostCLI model is cooling down after "too many requests"; it goes again by itself at ${new Date(back).toISOString()}.` });
        await this.save();
        // Another executor with quota takes it now instead of waiting for the cooldown.
        await this.quotaFailover().catch(() => undefined);
        return;
      }
      model = first;
      // Started tasks count toward GhostCLI's own daily cap (never OpenCode Go's).
      this.gcToday().used++;
    } else if (gem) {
      const gm = this.geminiCodeModel();
      if (pinnedModel(t) && t.model !== gm) return this.refusePinned(t, "Gemini code לא מריץ אותו", "Gemini code does not run it");
      if (!trainOk && clean && this.gcode.freeTrainingOk !== false && safeForTrainingProvider({ ...t, size: taskSize(t) }, [...GEMINI_CODE_SIZES, "L"]).ok && (await this.tooLargeToClaude(t, safeTrain.why ?? "size L"))) {
        // Only its size keeps it off Gemini code: Claude takes it instead of a failure (r-20261203-71).
        return;
      }
      if (!trainOk) {
        // Its prompt holds something private, the task is not safe for a service that may train, or the setting is off.
        t.note = !clean ? `Not sent to Gemini code: the task's text looks sensitive (the privacy scan found something)${relayRuleMark(t, prompt, this.d.me)}.` : this.gcode.freeTrainingOk === false ? "Not sent to Gemini code: sending to a service that may train is off (Settings > Task inbox)." : `Not sent to Gemini code: ${safeTrain.why ?? "not safe for a service that may train"}.`;
        t.status = "failed";
        t.endedAt = this.now();
        this.rememberFail(t, "failed", this.now());
        await this.save();
        return;
      }
      order = freeFirst = [gm];
      const first = opencodeFreeModel(order, cooldowns(), this.now());
      if (!first) {
        // The model cools down after a 429: the task waits for it (nothing was started) or goes to another executor.
        const back = cooldowns()[gm] ?? nextUtcMidnight(this.now());
        Object.assign(t, { status: "deferred-quota" as InboxStatus, retryAt: back, note: `Gemini's free limit is reached; it goes again by itself at ${new Date(back).toISOString()}.` });
        await this.save();
        await this.quotaFailover().catch(() => undefined);
        return;
      }
      model = first;
      this.geminiCodeToday().used++;
    } else if (pinnedModel(t)) {
      // The set model and nothing else: no free model first, no fallback after it.
      model = t.model!;
      if (!this.offersModel("opencode", model)) return this.refusePinned(t, "OpenCode Go לא מציע אותו", "OpenCode Go does not offer it");
      order = [model];
      freeFirst = isFreeOpencodeModel(model) || freeProviderOf(model) ? [model] : [];
      paidLeft = this.ocToday().used < this.oc.dailyCap;
      const back = this.opencodeCooldowns()[model] ?? 0;
      if (back > this.now()) {
        const at = new Date(back).toISOString();
        Object.assign(t, { status: "deferred-quota" as InboxStatus, retryAt: back, note: pinnedReason(model, `מחכים לו עד ${at}`, `it waits for it until ${at}`) });
        await this.save();
        return;
      }
    } else {
      const listed = await this.opencodeListed(c);
      // The free services (Z.ai, OpenRouter, ...) take S tasks only (a coding agent burns many requests); right after Beam
      // Free; larger ones too once the paid day is used up (better than waiting for midnight).
      const services = taskSize(t) === "S" || this.ocToday().used >= this.oc.dailyCap ? await this.freeServiceModels(c, listed, trainOk) : [];
      // Free services first, Beam Free last of the free ones: on 23.11 it ended 3 of 3 real tasks without changing a file.
      freeFirst = [...services, ...opencodeFreeFirst(this.oc, listed)];
      paidLeft = this.ocToday().used < this.oc.dailyCap;
      // The plan's free models go first (they do not count toward the daily cap); paid ones only while the cap allows.
      order = [...freeFirst, ...(paidLeft ? opencodeModelOrder(this.oc) : [])];
      const wanted = opencodeModelFor({ ...t, size: taskSize(t) }, this.oc);
      // A free model first; else the task's own pick, unless it is cooling down after a 429: then the next free one.
      model = opencodeFreeModel(freeFirst, this.opencodeCooldowns(), this.now()) ?? opencodeFreeModel(order, this.opencodeCooldowns(), this.now(), wanted) ?? wanted;
    }
    if (!gh && !gem && !paidLeft && !opencodeFreeModel(freeFirst, this.opencodeCooldowns(), this.now())) {
      // The daily cap is reached and no free model can take it: the task waits for tomorrow (nothing was started).
      const back = Math.min(...freeFirst.map((m) => this.opencodeCooldowns()[m] ?? Infinity));
      const when = Number.isFinite(back) ? ` A free model opens again at ${new Date(back).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" })}.` : " It runs again after midnight.";
      Object.assign(t, { status: "deferred-quota" as InboxStatus, note: `Today's limit of ${this.oc.dailyCap} OpenCode Go tasks is reached, and no free model is open.${when}` });
      await this.save();
      await this.quotaFailover().catch(() => undefined);
      return;
    }
    if (![model, ...order].some((m) => inboxModelAllowed(m, trainOk, relayOk))) {
      // No model the inbox may use unattended: it fails here, before a fetch and a work folder (the first attempt would refuse it).
      Object.assign(t, { status: "failed" as InboxStatus, endedAt: this.now(), note: `The task inbox may not use ${model}.` });
      this.rememberFail(t, "failed", this.now());
      await this.save();
      return;
    }
    const repo = this.repo();
    await this.gitTurn(() => fetchRepairing(this.d.git, repo, ["fetch", "--quiet", "--no-tags", "origin"], repairLog));
    const taskBase = await taskBaseRef(this.d.git, repo, t.base);
    // A partial attempt's pushed branch is where this one continues from (its work is kept, not redone).
    const resume = await this.resumeRef(repo, t);
    const base = resume ?? taskBase;
    // The executor is chosen before the run: a file it will likely read that would stop it on GhostCLI sends the task
    // straight to Claude, as such a stop does (never to another service that may train; the user's lock stays).
    if (gh && trainingRiskOf(model) && !t.onlyThis) {
      const stop = await this.wouldStop(repo, base, t).catch((e: unknown) => void console.warn(`[inbox] ${t.id}: could not check the files before the run: ${(e as Error).message.slice(0, 200)}`));
      if (stop) {
        if (t.runBy === decided.runBy && t.startedAt === decided.startedAt && !this.pool.holds(t.id)) await this.moveToClaude(t, `${stop.path} holds ${stop.what}, so it stays with Claude`);
        return;
      }
    }
    const attempt = t.startedAt ? Number(/-r(\d+)$/.exec(t.branch.replace(/-partial$/, ""))?.[1] ?? 1) + 1 : 1;
    const named = (n: number): string => `${branchFor(t, t.runBy)}${n > 1 ? `-r${n}` : ""}`;
    // A run that failed before saving its branch name left that branch behind (2026-11-23: "a branch named
    // ocgo/…-r2 already exists" failed 12 tasks in a row): createSessionWorktree reuses it (its own commits continue)
    // or moves it to the base when it has none; it never deletes a branch.
    const branch = named(attempt);
    // Claimed before the work folder: a second writer must not make (or give back) the same one.
    const claimed = await this.claim(t, decided.runBy, decided.startedAt, () => {
      t.status = "running";
      t.note = "Starting…";
    });
    if (!claimed) return;
    let wt: Awaited<ReturnType<typeof createSessionWorktree>>;
    try {
      if (!validBranchName(branch)) throw new Error("Bad branch name.");
      wt = await this.taskWorktree(repo, t, `${gh ? "gcli" : "ocgo"}-${t.id}-${attempt}`.slice(0, 60), branch, base);
    } catch (e) {
      Object.assign(t, { status: "failed" as InboxStatus, endedAt: this.now(), note: `Could not make the work folder: ${(e as Error).message.slice(0, 200)}` });
      await this.save();
      await this.retryNoSpace(t);
      return;
    }
    // The diff and the path check are against the task's own base, also when the work continues from a partial branch.
    const baseSha = await runBaseCommit(this.gitStrict, repo, base, taskBase).catch(() => wt.base);
    t.baseSha = baseSha;
    Object.assign(t, { status: "running" as InboxStatus, branch: wt.branch, startedAt: this.now(), steps: 0, checks: [], files: [], pushed: false, resultWritten: false, modelUsed: modelLabel(model), ...(trainingRiskOf(model) ? { mayTrain: true } : {}) });
    for (const k of ["endedAt", "note", "summary", "headSha", "diff", "modelFallback", "mayTrain", "retryAt", "plan", "decisions", "watchLog", "review"] as const) delete t[k];
    if (resume) t.note = `Continuing from the partial branch ${resume.replace(/^refs\/(heads|remotes\/origin)\//, "")}.`;
    await this.save();
    this.d.notify(fromHe(`${icon} ${lane} התחיל משימה`, `${icon} ${lane} started a task`), `${t.title} · ${opencodeModelName(model)}`, { path: `#/task-inbox/${t.id}`, category: "smallTasks", ref: progressRef(t.id) });
    await this.installDeps(wt.path);
    this.liveTick(t.id);
    const run: { id: string; ctl: AbortController; why?: "stop" | StopReason } = { id: t.id, ctl: new AbortController() };
    if (gh) this.ghostcliStops.set(t.id, run);
    else if (gem) this.geminiCodeStop = run;
    else this.opencodeStop = run;
    // No wall-clock kill: the guard stops a run that makes no progress, repeats itself or spends its request budget; the
    // safety ceiling is the longest of the task's minutes, the setting and 120 (agent-watch.ts).
    let send: ((text: string) => Promise<void>) | undefined;
    const { guard, end } = this.startGuard(t, wt.path, {
      stop: (r) => {
        run.why ??= r;
        run.ctl.abort();
      },
      inject: () => send,
      canTrain: trainOk,
      signal: run.ctl.signal,
    });
    let seq = 0;
    let attemptAt = this.now();
    let text = "";
    let error = "";
    // The last answer of a run that changed nothing.
    let answered = "";
    const tried: string[] = [];
    const runStart = this.now();
    const lanesAtStart = this.ghostcliLaneCount();
    // The worktree is ready and no model has worked in it yet (file times are real time, not the injected clock).
    const since = Date.now();
    // A GhostCLI answer of "too many at once": the lanes drop to 1 for an hour and this task goes again.
    let concurrent = false;
    let transient = false;
    // The coder's last sign: the model had said nothing for minutes.
    let silent = false;
    // Every free model failed or is cooling and no paid one may run (cap reached): the task waits instead of failing.
    let exhausted = false;
    try {
      const stopped = new Promise<never>((_, rej) => run.ctl.signal.addEventListener("abort", () => rej(new Error("stopped")), { once: true }));
      for (;;) {
        let attemptSteps = 0;
        guard.watch.newAttempt();
        attemptAt = this.now();
        try {
          // Only the plan's own models and the free ones may run unattended (never a paid OpenRouter id; the training-prone
          // services only when allowed): refused here, before anything is sent.
          // A GhostCLI task passed the relay's content checks (relayOk); an OpenCode task never reaches the relay.
          if (!inboxModelAllowed(model, trainOk, relayOk)) throw new Error(`The task inbox may not use ${model}.`);
          // Every attempt counts toward the service's day, failed ones too (OpenRouter's docs); each tool call is another request.
          const attemptFree = freeProviderOf(model);
          if (attemptFree) this.freeDay(attemptFree.id).used++;
          const r = await Promise.race([
            c.run({
              worktree: wt.path,
              title: `${icon} ${lane} · ${t.title}`.slice(0, 120),
              prompt,
              model,
              ...(this.runThinking(t.runBy) ? { thinking: this.runThinking(t.runBy)! } : {}),
              signal: run.ctl.signal,
              since,
              paths: { allowed: t.allowedPaths, forbidden: t.forbiddenPaths },
              run: { executor: t.runBy, taskId: t.id, branch: wt.branch },
              attach: (fn) => {
                send = fn;
              },
              pulse: (state) => {
                silent = state === "silent";
                if (state === "busy") guard.watch.alive();
              },
              onStep: (n, step) => {
                t.steps = n;
                // The card's "what it does": the last 12 steps in short (task-steps.ts).
                if (step) t.stepLog = [...(t.stepLog ?? []), stepNote(step.tool, step.args, this.now(), step.error || false)].slice(-12);
                if (attemptFree) this.freeDay(attemptFree.id).used += Math.max(0, n - attemptSteps);
                // Each new step goes to the guard: the real one when the coder says it, else a step that is never a repeat.
                for (let i = attemptSteps; i < n; i++) guard.step(i === n - 1 && step ? step : { tool: "step", args: ++seq });
                attemptSteps = n;
                this.liveTick(t.id);
                void this.save();
              },
            }),
            stopped,
          ]);
          // A free model that ended without changing anything (23.11: Beam Free answered nothing and touched no file)
          // did not do the work: the task goes on to a paid model like after any free-model failure.
          if ((isFreeOpencodeModel(model) || relayProviderOf(model)) && !run.why && !(await this.d.git(wt.path, ["status", "--porcelain"])).out.trim() && !(await this.d.git(wt.path, ["diff", "--name-only", baseSha])).out.trim()) {
            // The model's own words stay out of the error (it is read for limit and server words): they go on the card.
            answered = r.text.trim().slice(0, 300);
            throw new Error(`${opencodeModelName(model)} changed no files (${answered ? "it answered, without changing anything" : "it answered nothing"}).${attemptSteps ? "" : " No tool was called: the service may be ignoring the tools."}`);
          }
          text = r.text;
          error = "";
          break;
        } catch (e) {
          error = (e as Error).message || String(e);
          const quota = isQuotaError(error);
          if (gh && !run.why && !quota && !isConcurrencyError(error) && isProviderTransientError(error)) {
            // A 502/503/504/52x, "did not complete the request" (11.12) or an HTML error page: GhostCLI's server is down
            // for now. The task waits and retries; the trial report counts it as the server's, not the model's.
            transient = true;
            this.noteRelay({ at: this.now(), id: t.id, model, status: "failed", ms: this.now() - attemptAt, why: "server" });
            error = cleanProviderError(error);
            break;
          }
          if (gh && !run.why && isConcurrencyError(error)) {
            concurrent = true;
            this.ghostcliSerialUntil = this.now() + 60 * 60_000;
            // Lanes refused together count once: only a run that started after the last refusal adds to the row.
            const busy = this.ghostcliBusy;
            if (runStart >= busy.at) busy.refusals++;
            busy.at = this.now();
            busy.until = this.now() + ghostcliBusyWait(busy.refusals);
            break;
          }
          // The relay's trial report: a failed attempt, or a "too many requests" answer (is "unlimited" real?).
          if (relayProviderOf(model)) {
            // KesherAI's own refusals (a path, a command, a folder) are not GhostCLI's failures (Roee, 14.12).
            const stopWhy = run.why ?? (isPrivacySkip(error) ? "privacy" : classifyStepError(error).fail.side === "ours" ? "guard" : undefined);
            this.noteRelay({ at: this.now(), id: t.id, model, status: quota ? "rate-limited" : "failed", ms: this.now() - attemptAt, ...(stopWhy && !quota ? { why: stopWhy } : {}) });
            // Its server failed (25.11: a 502 Bad Gateway 10 minutes into a run): no more tasks to it until the next
            // availability check answers again.
            if (/\b(5\d\d|bad gateway|timeout|timed out|did not complete|unavailable|ECONNRESET)\b/i.test(error) && this.saved.relayHealth) this.saved.relayHealth = { ...this.saved.relayHealth, ok: false, note: `${opencodeModelName(model)}: ${error.slice(0, 120)}` };
          }
          const fp = freeProviderOf(model);
          // A negative balance blocks OpenRouter's free models (402): that service is out until the next UTC midnight.
          const pay = !!fp && /\b402\b|payment required|insufficient (credits|balance)|negative balance/i.test(error);
          // A file the task read holds a secret (privacy-guard.ts): no service that may train gets it. The next model
          // that does not train takes the task; the model itself is fine (no cooldown).
          const privacy = isPrivacySkip(error);
          // A free model that fails in any way (the offer ended, it is overloaded) hands the task to the paid order.
          if (!privacy && (run.why || (!quota && !isFreeOpencodeModel(model) && !relayProviderOf(model)))) break;
          // A model the user picked is not swapped for another one because of how its run went (22.12: a task set to
          // Opus "ran on Fable"), and a run that hit the step cap would only hit it again on the next model.
          if (!privacy && !quota && (pinnedModel(t) || (gh && /step cap/.test(error)))) break;
          // A 429 blocks only this model (until its reset, else 5 hours; a failing free model 1 hour); the task goes
          // on to the next model that is not cooling down: at most one paid retry after the free ones.
          if (privacy) {
            tried.push(model);
            const next = gh ? undefined : opencodeFreeModel(order.filter((m) => !trainingRiskOf(m)), this.opencodeCooldowns(), this.now(), undefined, tried);
            if (!next) break;
            const prev = model;
            model = next;
            delete t.mayTrain;
            Object.assign(t, { modelUsed: modelLabel(model), modelFallback: `${opencodeModelName(prev)} → ${opencodeModelName(model)}` });
            await this.save();
            continue;
          }
          // Sent without a key: no model can take it, and the task waits (below).
          if (gh && KEY_MISSING.test(error)) break;
          const wait = pay ? nextUtcMidnight(this.now()) - this.now() : quota ? retryAfterMs((e as { rateHeaders?: Record<string, string> }).rateHeaders ?? {}, error, this.now()) : 60 * 60_000;
          // A free service that answers 402 or 429 cools down as a whole (Z.ai allows one request at a time).
          if (fp && (pay || quota)) this.stopFreeService(fp.id, this.now() + (wait && wait > 0 ? wait : OPENCODE_LIMIT_MS), order);
          // GhostCLI: only a real limit answer (429 / quota) cools the model for every lane. Any other error is this
          // task's (it changed no files, a tool failed): the task tries its next model, but the other lanes keep this one
          // (11.12: one task's error blocked Fable/Opus for an hour for all lanes and read as "too many requests").
          if (gh) {
            if (quota) this.blockGhostcliModel(model, wait);
            else if (!isConcurrencyError(error) && !isProviderTransientError(error) && !run.why && !isTaskOwnError(error)) {
              // An unknown GhostCLI error (13.12: Portuguese "muitas solicitações simultâneas" was not matched): back off
              // softly — drop to 1 lane for 15 min instead of continuing at full parallelism, so the usage report counts it
              // and the next run does not draw the same answer again.
              this.ghostcliSerialUntil = Math.max(this.ghostcliSerialUntil, this.now() + 15 * 60_000);
            }
          } else if (gem) this.blockGeminiCodeModel(model, wait);
          else this.blockOpencodeModel(model, wait);
          tried.push(model);
          const paidTried = tried.filter((m) => !isFreeOpencodeModel(m) && !relayProviderOf(m)).length;
          const next = paidTried < 2 ? opencodeFreeModel(order, cooldowns(), this.now(), undefined, tried) : undefined;
          if (!next) {
            exhausted = paidTried < 2 && isFreeOpencodeModel(model);
            break;
          }
          const prev = model;
          model = next;
          t.modelUsed = modelLabel(model);
          if (trainingRiskOf(model)) t.mayTrain = true;
          else delete t.mayTrain;
          t.modelFallback = `${opencodeModelName(prev)} → ${opencodeModelName(model)}`;
          await this.save();
        }
      }
    } finally {
      end();
      if (gh) this.ghostcliStops.delete(t.id);
      else if (gem) this.geminiCodeStop = undefined;
      else this.opencodeStop = undefined;
    }
    // No answer at all from GhostCLI's server: its drop, not the task's failure. The work is kept and it goes again.
    if (gh && run.why === "stall" && silent) {
      delete run.why;
      this.stuckRuns.delete(t.id);
      transient = true;
      error = "no answer from the model server";
    }
    // Only paid models count toward the daily cap (a task that ended on a free one cost nothing).
    if (!gh && !isFreeOpencodeModel(model)) this.ocToday().used++;
    this.paidRuns.set(t.id, !gh && !isFreeOpencodeModel(model));
    t.summary = text.trim().slice(-2000) || undefined;
    if (answered && error) t.watchLog = [...(t.watchLog ?? []), { at: this.now(), text: `The model's answer: ${answered}` }].slice(-30);
    const keyless = gh && !run.why && KEY_MISSING.test(error);
    const limited = !run.why && !!error && (isQuotaError(error) || exhausted);
    if (limited) this.log(t, "quota", "warning", { requests: t.steps ?? 0 }, error.slice(0, 160));
    // Every model of the provider is out (or its single model, Gemini code): remember the reset so nothing starts there early.
    if (limited && (exhausted || gem)) this.noteLimit(gh ? "ghostcli" : gem ? "gemini-code" : "opencode", error);
    // The earliest cooldown (a free model back, 1 hour for a failed one), else the paid cap's reset at the next UTC midnight.
    // A set model waits for its own cooldown, not for another model's.
    const cools = pinnedModel(t) ? [cooldowns()[model]].filter((x): x is number => !!x) : Object.values(cooldowns());
    const until = limited ? (exhausted || gh || gem ? (cools.length ? Math.min(...cools) : nextUtcMidnight(this.now())) : this.ocToday().modelUntil?.[model]) : undefined;
    const why = transient ? `${lane}'s server did not complete the request (${cleanProviderError(error)}); the work so far is kept.` : exhausted && limited && !gh && !gem ? `No free model could do it (${opencodeModelName(model)}: ${error.slice(0, 120)}) and today's paid limit is reached: it goes again by itself at ${new Date(until ?? this.now()).toISOString()} or when a free model is open.` : limited ? `${lane} limit reached until ${new Date(until ?? this.now()).toISOString()} (${opencodeModelName(model)}).` : run.why === "stop" ? USER_STOP : run.why ? this.stopText(t, run.why) : error ? `${lane} failed: ${cleanProviderError(error)}` : "";
    const pinWhy = pinnedModel(t) && why && !run.why ? ` ${pinnedReason(t.model!, "מחכים לו או מפסיקים", "it waits for it or stops")}` : "";
    // A cut answer (transient) is kept like a limit stop: the files go to the -partial branch, no hand-off, and the next
    // run continues from them (11.12, checkpoints: a drop loses only the stage in progress).
    await this.finish(t, wt.path, baseSha, repo, !error && !run.why, why + pinWhy, limited || transient || concurrent || keyless ? "deferred-quota" : undefined);
    if (gh) {
      // It answered (the task ended, or failed for its own reason): the next refusal starts the waits again.
      if (!concurrent && !transient && !limited && !keyless && !run.why) Object.assign(this.ghostcliBusy, { refusals: 0, until: 0 });
      this.ghostcliRunLog.push({ id: t.id, startedAt: runStart, endedAt: this.now(), model, outcome: concurrent ? "retry" : t.status, errorClass: ghostcliErrorClass(error, run.why === "stop"), lanes: lanesAtStart });
      this.ghostcliRunLog.splice(0, Math.max(0, this.ghostcliRunLog.length - 100));
    }
    if (transient) {
      await this.serverDropped(t, lane);
      return;
    } else delete t.serverDrops;
    if (keyless) {
      // Not a failure of the task: it waits, and GhostCLI rests so the rest of the line is not sent the same way.
      Object.assign(this.ghostcliBusy, { at: this.now(), until: this.now() + KEY_MISSING_REST_MS });
      Object.assign(t, { status: "waiting" as InboxStatus, note: "GhostCLI got no API key: the task waits. Check the key in Settings > Connections." });
      for (const k of ["endedAt", "retryAt"] as const) delete t[k];
      await this.save();
      return;
    }
    if (concurrent) {
      // Not a failure of the task: it waits and goes again while GhostCLI runs one task at a time.
      Object.assign(t, { status: "waiting" as InboxStatus, note: "GhostCLI: יותר מדי בקשות במקביל — משימה אחת בכל פעם לשעה; המשימה תרוץ שוב / too many requests at once: one task at a time for an hour; this task goes again." });
      for (const k of ["endedAt", "retryAt"] as const) delete t[k];
      await this.save();
      return;
    }
    // The privacy guard kept a file it read from GhostCLI (11.12: r-20261205-234 just ended "failed"): the task now
    // touches private data, so it goes to Claude (Roee: such tasks keep their restrictions and Claude takes them, not
    // another provider), with any work kept.
    if (gh && !run.why && isPrivacySkip(error) && t.status === "failed") {
      await this.moveToClaude(t, "a file it read holds a secret, so it stays with Claude");
      return;
    }
    // GhostCLI's put-off task goes again by itself when its first model is back (doGhostcli skips it until then).
    if ((gh || gem) && t.status === "deferred-quota" && until) {
      t.retryAt = until;
      await this.save();
    }
    if (relayProviderOf(model) && !error) {
      this.noteRelay({ at: this.now(), id: t.id, model, status: t.handoff && t.handoff.at >= attemptAt ? "handed-off" : t.status, ms: this.now() - attemptAt, ...(run.why && (t.status === "failed" || t.status === "declined") ? { why: run.why } : {}) });
      await this.save();
    }
  }

  /**
   * Sends the relay a small "reply with ok" every 15 minutes (Roee, 25.11: keep checking it answers): the relay gets tasks
   * only while the last one answered, and the phone is told when it starts or stops answering.
   */
  /** Antigravity's quota for the hub's cards: the summary of the last reading, when it is under an hour old. */
  agQuotaSummary(): { left: number; resetAt?: number } | undefined {
    const q = this.saved.agQuota;
    return q && this.now() - q.at < 60 * 60_000 ? antigravityQuotaSummary(q) : undefined;
  }

  private agReading = false;

  /** Whether the last reading of Antigravity's quota (under 15 minutes old) shows any model with quota left. */
  private agQuotaLeft(): boolean {
    const q = this.saved.agQuota;
    if (!q) return false;
    // An old reading (its reset time passed, over 6 hours, or a run succeeded since) says nothing: it never stops a start.
    if (antigravityReadingStale(q, this.now(), lastAntigravityOkAt(this.saved.tasks))) return true;
    return this.now() - q.at < 15 * 60_000 && q.models.some((m) => m.left > 0);
  }
  private agTriedAt = -Infinity;
  private probeTriedAt = -Infinity;

  /**
   * Reads Antigravity's quota from its local language server (every {@link AG_QUOTA_MS}), read-only. All models used
   * up → the inbox's quota stop is set to the real reset (not a guess from an error text); quota back → the stop is
   * lifted, so put-off Antigravity tasks can run again.
   *
   * @param minAge - How old (ms) the last reading or try must be before a new one.
   */
  private async readAgQuota(minAge = AG_QUOTA_MS): Promise<void> {
    if (!this.d.agQuota || this.agReading) return;
    const last = this.saved.agQuota;
    if (last && this.now() - last.at < minAge) return;
    // Also after a failed reading (no language server): do not spawn powershell/netstat on every sync.
    if (this.now() - this.agTriedAt < minAge) return;
    this.agTriedAt = this.now();
    this.agReading = true;
    try {
      let why = "";
      const q = await this.d.agQuota((w) => (why = w));
      if (!q) {
        if (why !== this.saved.agQuotaWhy) {
          this.saved.agQuotaWhy = why || undefined;
          await this.save();
        }
        return;
      }
      delete this.saved.agQuotaWhy;
      // A model family with quota left is open again, whatever an earlier error text made the inbox guess (26.11: the
      // line stayed paused for "every model's quota" while Antigravity showed 70-100% left). Gemini models share one
      // quota: any of them with quota opens the Flash family.
      const open = new Set(q.models.filter((m) => m.left > 0).map((m) => familyOf(m.name) ?? (/gemini/i.test(m.name) ? "flash" : undefined)).filter(Boolean));
      if (this.saved.familyUntil) for (const f of open) delete this.saved.familyUntil[f as ModelFamily];
      if (this.saved.familySure) for (const f of open) delete this.saved.familySure[f as ModelFamily];
      const was = last ? antigravityQuotaSummary(last).left : undefined;
      this.saved.agQuota = q;
      const s = antigravityQuotaSummary(q);
      if (s.left <= 0 && s.resetAt && s.resetAt > this.now()) this.saved.quota = { until: s.resetAt, estimated: false, ...(this.saved.quota?.taskId ? { taskId: this.saved.quota.taskId } : {}) };
      else if (s.left > 0 && this.saved.quota && this.saved.quota.until > this.now()) delete this.saved.quota;
      await this.save();
      if (was !== undefined && was <= 0 && s.left > 0) this.d.notify(fromEn("✦ Antigravity חזר", "✦ Antigravity is back"), fromEn(`המכסה התחדשה (נשארו ${Math.round(s.left * 100)}%).`, `Its quota renewed (${Math.round(s.left * 100)}% left).`), { path: "#/task-inbox", category: "quotas" });
    } finally {
      this.agReading = false;
    }
  }

  private async probeRelays(): Promise<void> {
    const c = this.d.coder;
    if (!c || !this.gc.enabled || this.probing) return;
    const last = this.saved.relayHealth;
    // A refused key (401, 18.12) is probed too, so a fixed key or a passing outage brings the relay back by itself.
    const refused = RELAY_PROVIDERS.some((r) => c.free?.[r.id]?.refused?.());
    // Only when it is not known to answer, or after several failed runs in a row (Roee, 27.11).
    if (!refused && !relayNeedsProbe(this.saved.relayLog ?? [], last)) return;
    if (last && !last.ok && this.now() - last.at < RELAY_PROBE_MS) return;
    if (this.now() - this.probeTriedAt < RELAY_PROBE_MS) return;
    this.probeTriedAt = this.now();
    this.probing = true;
    try {
      for (const r of RELAY_PROVIDERS) {
        const conn = c.free?.[r.id];
        if (!conn?.probe || !(conn.ready() || conn.refused?.())) continue;
        // Each candidate in turn, best first (25.11: Opus and Sonnet came back empty while GLM 5.3 answered).
        const candidates = r.pick(await conn.models().catch(() => [] as string[]));
        if (!candidates.length) continue;
        const t0 = this.now();
        const answered: string[] = [];
        let note = "";
        for (const model of candidates) {
          try {
            const text = (await conn.probe(model, AbortSignal.timeout(90_000))).trim();
            if (text) {
              answered.push(model);
              if (!note) note = `${opencodeModelName(model)}: ${text.slice(0, 60)}`;
            } else if (!answered.length) note = `${opencodeModelName(model)}: an empty answer`;
          } catch (e) {
            if (!answered.length) note = `${opencodeModelName(model)}: ${((e as Error).message || String(e)).slice(0, 120)}`;
          }
        }
        const ok = answered.length > 0;
        const model = answered[0] ?? candidates[0]!;
        const was = this.saved.relayHealth?.ok;
        this.saved.relayHealth = { at: this.now(), ok, ms: this.now() - t0, model, note, answered };
        // Before the log gets the entry: the one-time migration reads the log, so it must not see this one twice.
        this.noteHour(this.now(), true, ok);
        this.saved.relayLog = [...(this.saved.relayLog ?? []), { at: this.now(), id: "probe", model, status: (ok ? "probe-ok" : "probe-failed") as RelayRun["status"], ms: this.now() - t0 }].slice(-200);
        await this.save();
        // A model that answered is not cooling down any more (25.11: after a 502 the models stayed out for an hour
        // although the next check answered).
        const until = this.gcToday().modelUntil;
        if (answered.length && until) for (const m of answered) delete until[m];
        // It answers again: load it right away (Roee, 25.11: "when they are available, load them up").
        if (ok && !was) {
          void this.pumpGhostcli();
          void this.pumpOpencode();
        }
        // The key works again (a good keyed answer cleared the refusal): today's 401 failures wait again.
        if (ok && r.id === "ghostcli") void this.requeueKeyRefused().catch(() => undefined);
        // GhostCLI: the check runs and is logged (the GhostCLI card shows it) but never notifies; Roee gets only its
        // tasks' start and end (29.11).
        if (r.id !== "ghostcli" && was !== ok && (was !== undefined || ok)) this.d.notify(ok ? fromHe(`✓ ${r.name} עונה`, `✓ ${r.name} answers`) : fromHe(`✕ ${r.name} לא עונה`, `✕ ${r.name} does not answer`), ok ? fromEn(`${opencodeModelName(model)} ענה תוך ${Math.round((this.now() - t0) / 1000)} שניות; משימות כבדות חוזרות אליו.`, `${opencodeModelName(model)} answered in ${Math.round((this.now() - t0) / 1000)} s; heavy tasks go to it again.`) : fromEn(`${oneLanguage(String(note))}. לא יישלחו אליו משימות עד שיענה שוב (נבדק כל 15 דקות).`, `${oneLanguage(String(note))}. No tasks go to it until it answers again (checked every 15 minutes until it answers).`), { path: "#/settings/task-inbox" });
      }
    } finally {
      this.probing = false;
    }
  }

  private probing = false;

  /** Adds one relay attempt to the trial report (the last 200 are kept). */
  private noteRelay(r: RelayRun): void {
    this.noteHour(r.at, false, r.status === "done" || r.status === "partial");
    this.saved.relayLog = [...(this.saved.relayLog ?? []), r].slice(-200);
    // A finished run shows it answers: that is the health reading now (no separate check message needed).
    if (r.status === "done" || r.status === "partial") this.saved.relayHealth = { ...this.saved.relayHealth, at: r.at, ok: true, ms: r.ms, model: r.model, note: "a task finished", answered: [r.model] };
  }

  /** The note on a Claude Code task that waits. */
  private claudeNote(): string {
    return this.cs.askRun ? "Claude Code runs it on this PC after your Run (uses the same limits as your Claude app)." : "Claude Code runs it on this PC by itself (uses the same limits as your Claude app).";
  }

  /** The last install/login check and quota reading of Claude Code (refreshed by {@link refreshClaude}). */
  private claudeCache: { check?: Awaited<ReturnType<NonNullable<TaskInboxDeps["claude"]>["check"]>>; checkedAt?: number; quota?: ClaudeQuota; cost?: ClaudeCostMeasure } = {};

  /**
   * Reads Claude Code's quota file, and checks the install and login again when the last check is older than 10
   * minutes (or `force`), so the sync checks of {@link claudeBlocked} see fresh values.
   */
  /** Puts the quota reading and the Claude runs seen now into the history the cost per agent-hour is measured from. */
  async recordClaudeQuota(): Promise<void> {
    const c = this.d.claude;
    if (!c?.observe) return;
    const q = await c.quota().catch(() => undefined);
    this.claudeCache.cost = c.observe(q, this.saved.tasks, this.now());
  }

  private async refreshClaude(force = false, view = false): Promise<void> {
    const c = this.d.claude;
    if (!c) return;
    const at = this.claudeCache.checkedAt;
    if (force || !at || this.now() - at > PROGRAM_CHECK_MS) {
      const check = async () => {
        this.claudeCache.check = await c.check().catch(() => ({ installed: false }));
        this.claudeCache.checkedAt = this.now();
      };
      if (view && at && !force) this.claudeRecheck ??= check().finally(() => (this.claudeRecheck = undefined));
      else await check();
    }
    const q = await c.quota().catch(() => undefined);
    if (q) this.claudeCache.quota = q;
    else delete this.claudeCache.quota;
    if (c.observe) this.claudeCache.cost = c.observe(q, this.saved.tasks, this.now());
  }

  /**
   * Why a Claude Code task cannot start now, from the last check and reading (undefined: it can): off, not installed,
   * not signed in or signed in with an API key, a usage limit the CLI reported, the quota thresholds, or another Claude
   * Code task running. There is no daily cap (removed 11.12): the subscription guards hold it back.
   *
   * @param o - `ignoreRun`: another running Claude Code task is not counted (the hand-off asks whether Claude Code could take a task at all).
   */
  private claudeBlocked(o: { ignoreRun?: boolean } = {}): { msg: string; code: number; until?: number } | undefined {
    const cs = this.cs;
    if (!this.d.claude) return { msg: "Claude Code is not available in this KesherAI.", code: 409 };
    if (!this.s.enabled) return { msg: "The inbox is off (Settings > Task inbox).", code: 409 };
    if (this.s.paused) return { msg: "The inbox is paused.", code: 409 };
    if (!cs.enabled) return { msg: "Claude Code is off (Settings › Task inbox › Claude Code).", code: 409 };
    const c = this.claudeCache.check;
    if (c && !c.installed) return { msg: "Claude Code is not installed on this PC (Settings › Connections › Claude Code).", code: 409 };
    if (c?.account === "api-key") return { msg: "Claude Code is signed in with an API key. KesherAI runs it only with your Claude subscription: run claude, then /login with your Claude account.", code: 409 };
    if (c?.loggedIn === false) return { msg: "Claude Code is not signed in: run claude once and sign in with your Claude account.", code: 409 };
    const day = this.claudeToday();
    if (day.until && day.until > this.now()) return { msg: `Claude's usage limit was reached; it can run again at ${new Date(day.until).toISOString()}.`, code: 429, until: day.until };
    const b = claudeQuotaBlock(this.claudeCache.quota, cs, this.now());
    if (b) return { msg: `Claude's ${b.window === "five_hour" ? "5-hour" : "weekly"} usage is at ${Math.round(b.used)}% (KesherAI stops at ${b.window === "five_hour" ? cs.fiveHourMax : cs.weekMax}%): no new task until ${new Date(b.until).toISOString()}.`, code: 429, until: b.until };
    if (this.claudeRun && !o.ignoreRun) return { msg: "Claude Code is running another task; one at a time.", code: 409 };
    return undefined;
  }

  /**
   * Checks Claude Code's install and login now (Settings › Connections › "Check again").
   *
   * @returns Its state (undefined when this KesherAI has no Claude Code support).
   */
  async claudeCheckNow(): Promise<ClaudeState | undefined> {
    if (!this.d.claude) return undefined;
    await this.current();
    await this.refreshClaude(true);
    return this.claudeState();
  }

  /** Claude Code's state for Settings › Connections and the inbox card. */
  private async claudeState(): Promise<ClaudeState> {
    // The install check starts the program, which takes seconds on a busy PC: a view shows the old answer meanwhile.
    await this.refreshClaude(false, true);
    const c = this.claudeCache.check ?? { installed: false };
    const no = this.claudeBlocked();
    // "Another task is running" is not a block to show on the card.
    const blocked = no && !this.claudeRun ? { why: no.msg, ...(no.until ? { until: no.until } : {}) } : undefined;
    return { ...c, used: this.claudeToday().used, ...(this.claudeToday().tokens ? { tokensToday: this.claudeToday().tokens } : {}), ...(this.claudeToday().cacheRead ? { cacheReadToday: this.claudeToday().cacheRead } : {}), ...(this.claudeCache.quota ? { quota: this.claudeCache.quota } : {}), ...(this.claudeCache.cost ? { cost: this.claudeCache.cost } : {}), ...(blocked ? { blocked } : {}), ...(this.claudeCache.checkedAt ? { checkedAt: this.claudeCache.checkedAt } : {}) };
  }

  /**
   * Starts a Claude Code task after the user's Run (the press on this PC or the "Run" answer to its ask; checked by
   * {@link run}). Returns at once; the run goes on in the background.
   *
   * @param t - The task.
   * @returns The task, marked as starting.
   */
  private async startClaude(t: InboxTaskView): Promise<InboxTaskView> {
    if (t.status === "running" && this.claudeStop?.id === t.id) return t;
    if (await this.spaceHold(t)) throw fail(t.note ?? LOW_SPACE_NOTE, 507);
    await this.refreshClaude(true);
    const no = RUNNABLE.has(t.status) ? this.claudeBlocked() : { msg: "This task cannot be run now.", code: 409 };
    if (no) {
      if (leadAlertSettings(this.d.settings().leadAlerts).on) sendTooBigForClaude(t, no, this.d.forClaude, this.claudeAsked);
      throw fail(no.msg, no.code);
    }
    delete t.runAsk;
    this.claudeRun = this.withProgress(t, () => this.runClaudeTask(t)).catch(async (e: unknown) => {
      this.claudeStop = undefined;
      if (t.status !== "running") return;
      Object.assign(t, { status: "failed" as InboxStatus, endedAt: this.now(), note: `Claude Code could not run: ${((e as Error).message || String(e)).slice(0, 200)}` });
      await this.save();
    }).finally(() => {
      this.claudeRun = undefined;
      // Run tap off: the next waiting task starts by itself; either way idle Claude may pull an unstarted task.
      void this.pumpClaude().catch(() => undefined);
    });
    return t;
  }

  /**
   * With "Run tap per task" off: runs the waiting Claude Code tasks by themselves, one at a time, while nothing blocks
   * (the task keeps the reason as its note). With it on, each task waits for the user's Run. Either way, when Claude
   * Code has nothing of its own it pulls the next unstarted task from the other queues ({@link pullForClaude}).
   *
   * @returns Resolves when no task is left to start now.
   */
  pumpClaude(): Promise<void> {
    const pump = this.pumpClaudeOnce().finally(() => this.claudePumps.delete(pump));
    this.claudePumps.add(pump);
    return pump;
  }

  /** The pumps going on now ({@link idle} waits for them). */
  private readonly claudePumps = new Set<Promise<unknown>>();

  private async pumpClaudeOnce(): Promise<void> {
    await this.load();
    await this.reread();
    const s = this.s;
    if (!this.d.claude || !s.enabled || s.paused || !s.repo || this.claudeRun) return;
    // The quota guard holds Claude Code: its unstarted tasks go to Claude's own agent instead of waiting (r-20261203-71).
    if (await this.handHeldToClaude()) return;
    // A task the user queued for Claude Code (Queue tap, or the connector's queue action) is its own start: it begins
    // by itself when Claude Code is free, in line order, even with "Run tap per task" on (Roee 18.12).
    const queued = this.cs.askRun ? this.pickNext((x) => x.runBy === "claude" && !!x.queuedByUser && (x.status === "waiting" || x.status === "deferred-quota")) : undefined;
    if (this.cs.askRun && !queued) {
      // Run tap per task: a pulled task waits for the Run like any other Claude task.
      const p = await this.pullForClaude();
      if (p) this.makeAsk(p);
      return;
    }
    // Quota stops whose time has passed are released first, so they take their category's place in the line.
    if (!this.claudeBlocked()) releaseStaleQuota(this.saved.tasks, this.now(), (x) => x.runBy === "claude");
    if (this.dc.on) await this.refreshOrder().catch(() => undefined);
    if (this.claudeRun) return;
    const t = (queued && this.saved.tasks.includes(queued) && (queued.status === "waiting" || queued.status === "deferred-quota") ? queued : undefined) ?? (this.cs.askRun ? undefined : (await this.pullForClaude()) ?? this.pickNext((x) => x.runBy === "claude" && (x.status === "waiting" || x.status === "deferred-quota")));
    if (!t) return;
    if (await this.drainNote(t)) return;
    await this.refreshClaude();
    const no = this.claudeBlocked();
    if (no) {
      // The quota guard (or a usage limit / today's cap) holds a task routed to Claude: tell the Claude lead once.
      if (leadAlertSettings(this.d.settings().leadAlerts).on) sendTooBigForClaude(t, no, this.d.forClaude, this.claudeAsked);
      if (t.note !== no.msg) {
        t.note = no.msg;
        await this.save();
      }
      return;
    }
    await this.startClaude(t);
  }

  /**
   * "Task too large" to Claude (r-20261203-71): while Claude Code's quota guard holds it (a usage limit the CLI reported,
   * or the 5-hour / weekly threshold: code 429), every Claude Code task that waits or sits deferred and is not locked to
   * "only this executor" moves to Claude's own agent ({@link claudeHandoffTarget}), with the reason as its note (the hub
   * shows it waiting on executor `claude` with that text). The Claude channel still gets its one `task-too-big` item.
   *
   * @returns Whether a task moved.
   */
  private async handHeldToClaude(): Promise<boolean> {
    const held = this.saved.tasks.filter((x) => x.runBy === "claude" && (x.status === "waiting" || x.status === "deferred-quota") && this.claudeStop?.id !== x.id && !this.pool.holds(x.id));
    if (!held.length) return false;
    await this.refreshClaude();
    const no = this.claudeBlocked({ ignoreRun: true });
    let moved = false;
    for (const t of held) {
      if (pinnedModel(t) || claudeHandoffTarget(t, no) !== "opus") continue;
      if (leadAlertSettings(this.d.settings().leadAlerts).on) sendTooBigForClaude(t, no, this.d.forClaude, this.claudeAsked);
      await this.moveToClaude(t, `Claude Code's quota guard holds it (${no!.msg})`, { to: "opus", tag: "quota-guard" });
      moved = true;
    }
    return moved;
  }

  /**
   * Too large for its executor (r-20261203-71): the task goes to Claude instead of failing ({@link claudeHandoffTarget}):
   * Claude Code for code while nothing holds it, else Claude's own agent.
   *
   * @param t - The task (not started).
   * @param why - Why its executor cannot take it, for its note and log.
   * @returns Whether it moved (false: it is locked to "only this executor").
   */
  private async tooLargeToClaude(t: InboxTaskView, why: string): Promise<boolean> {
    await this.refreshClaude();
    const to = claudeHandoffTarget(t, this.claudeBlocked({ ignoreRun: true }));
    if (!to) return false;
    await this.moveToClaude(t, `too large for ${EXECUTOR_NAMES[t.runBy]} (${why})`, { to, tag: "too-large" });
    return true;
  }

  /**
   * Whether Claude Code is idle: on, nothing of its own running or waiting for an approval, every guard open (the night self-check asks).
   */
  async claudeIdle(): Promise<boolean> {
    await this.current();
    if (this.claudeRun) return false;
    // What Claude Code is doing now, not what waits in its line: old waiting tasks must not keep it "busy" for ever.
    const busy = new Set<InboxStatus>(["needs-approval", "running"]);
    if (this.saved.tasks.some((x) => x.runBy === "claude" && busy.has(x.status))) return false;
    await this.refreshClaude();
    return !this.claudeBlocked();
  }

  /**
   * Moves a task to Claude Code and starts it as Claude's next (the night self-check).
   *
   * @param id - The task.
   */
  async startOnClaude(id: string): Promise<void> {
    await this.reassign(id, "claude");
    await this.pumpClaude();
  }

  /**
   * Whether an executor can take this task now (the failover's room: on, under its cap, not out of quota).
   *
   * @param id - The task.
   * @param to - The executor.
   */
  executorOpen(id: string, to: InboxTaskView["runBy"]): boolean {
    const room = (this.failoverRooms(this.find(id)) as Record<string, ExecutorRoom | undefined>)[to];
    // A provider whose last runs all failed is not open either (the night self-check must not move tasks there).
    return room?.open === true && !room.failing;
  }

  /** Task ids the no-progress watchdog stopped (id → minutes), so {@link stopText} words the note. */
  private hung = new Map<string, number>();
  /** How long a hung run gets to end after its abort before its slot is freed by force (ms; a test shortens it). */
  hangGraceMs = 5000;

  /**
   * The no-progress watchdog (`taskInbox.hangMinutes`, default 45, 0 = off): a run that hangs without throwing (a child
   * process or fetch that never returns) keeps its executor busy. A task still `running` with no new step, note or state
   * change for that long is aborted through its own controller (the run ends as failed or partial with the note), and when
   * the run does not end after {@link hangGraceMs} the task is failed and the slot freed by force; the queue is then pumped.
   * Never while the task waits for an approval or for Run (those are not `running`). A game does not hold it: these
   * runs are in the cloud. A local-model task (the board's agent) is judged the same.
   *
   * @returns One short line per task stopped (the night self-check's report mentions them).
   */
  async releaseHung(): Promise<string[]> {
    await this.current();
    const min = this.s.hangMinutes ?? 45;
    if (!min) return [];
    const now = this.now();
    const idle = (t: InboxTaskView | undefined): t is InboxTaskView => !!t && t.status === "running" && now - (t.updatedAt ?? t.startedAt ?? now) >= min * 60_000;
    type Slot = { name: string; id: string; stop: () => Promise<void>; run?: Promise<void>; free: () => void; pump: () => Promise<unknown> };
    const slots: Slot[] = [];
    const ctl = (name: string, r: { id: string; ctl: AbortController; why?: "stop" | "privacy" | StopReason } | undefined, run: Promise<void> | undefined, free: () => void, pump: () => Promise<unknown>) =>
      void (r && slots.push({ name, id: r.id, stop: async () => void ((r.why = "stall"), r.ctl.abort()), run, free, pump }));
    ctl("Claude Code", this.claudeStop, this.claudeRun, () => (this.claudeStop = undefined), () => this.pumpClaude());
    for (const r of this.codexStops.values()) ctl("Codex", r, this.codexRuns.get(r.id), () => (this.codexStops.delete(r.id), this.codexRuns.delete(r.id)), () => this.pumpCodex());
    ctl("OpenCode", this.opencodeStop, this.opencodeRun, () => (this.opencodeStop = undefined), () => this.pumpOpencode());
    ctl("Gemini Code", this.geminiCodeStop, this.geminiCodeRun, () => (this.geminiCodeStop = undefined), () => this.pumpGeminiCode());
    for (const r of this.ghostcliStops.values()) ctl("GhostCLI", r, this.ghostcliRun, () => void this.ghostcliStops.delete(r.id), () => this.pumpGhostcli());
    const a = this.active;
    if (a)
      slots.push({
        name: "Antigravity",
        id: a.id,
        stop: async () => {
          a.why = "stall";
          a.answer?.("deny");
          await a.agent?.cancel().catch(() => undefined);
        },
        run: a.done,
        free: () => {
          if (this.active === a) this.active = undefined;
          a.end?.();
        },
        pump: () => this.pump(undefined, true),
      });
    const out: string[] = [];
    const note = `No progress for ${min} minutes: stopped.`;
    for (const sl of slots) {
      const t = this.saved.tasks.find((x) => x.id === sl.id);
      if (!idle(t) || this.hung.has(t.id)) continue;
      this.hung.set(t.id, min);
      this.log(t, "stop", "warning", { requests: t.steps ?? 0 }, note);
      await sl.stop().catch(() => undefined);
      let grace: ReturnType<typeof setTimeout> | undefined;
      await Promise.race([sl.run?.catch(() => undefined), new Promise<void>((r) => void (grace = setTimeout(r, this.hangGraceMs)))]);
      clearTimeout(grace);
      if (t.status === "running") {
        Object.assign(t, { status: "failed" as InboxStatus, endedAt: this.now(), note });
        delete t.pending;
        sl.free();
        await this.save();
      }
      this.hung.delete(t.id);
      out.push(`${sl.name} run ${t.id} had no progress for ${min} minutes; stopped and the executor released`);
      void sl.pump().catch(() => undefined);
    }
    for (const t of this.saved.tasks) {
      if (t.runBy !== "local" || !idle(t) || slots.some((x) => x.id === t.id)) continue;
      Object.assign(t, { status: "failed" as InboxStatus, endedAt: this.now(), note });
      delete t.pending;
      delete t.boardState;
      await this.save();
      out.push(`Local run ${t.id} had no progress for ${min} minutes; stopped`);
    }
    return out;
  }

  /** Stop entries seen without a running task (task id → when first seen), for {@link releaseStuckBusy}. */
  private orphanStops = new Map<string, number>();

  /**
   * Frees an executor stuck as busy (the night self-check): a stop entry or run slot (Antigravity, Claude, Codex, OpenCode, Gemini Code, GhostCLI)
   * whose task is no longer running or waiting for an approval, and stayed that way for {@link ORPHAN_GRACE_MS} over two
   * looks. A running task, one that waits for an approval and anything while a game runs are never touched.
   *
   * @returns One short line per executor freed.
   */
  async releaseStuckBusy(): Promise<string[]> {
    const hung = await this.releaseHung().catch(() => [] as string[]);
    if (this.d.gameActive?.() === true) return hung;
    const now = this.now();
    const entries: Array<[string, string, () => void]> = [];
    const add = (name: string, r: { id: string } | undefined, free: () => void) => void (r && entries.push([name, r.id, free]));
    const slot = this.active;
    add("Antigravity", slot, () => {
      if (this.active === slot) this.active = undefined;
      slot?.end?.();
    });
    add("Claude Code", this.claudeStop, () => (this.claudeStop = undefined));
    for (const r of this.codexStops.values()) add("Codex", r, () => (this.codexStops.delete(r.id), this.codexRuns.delete(r.id)));
    add("OpenCode", this.opencodeStop, () => (this.opencodeStop = undefined));
    add("Gemini Code", this.geminiCodeStop, () => (this.geminiCodeStop = undefined));
    for (const r of this.ghostcliStops.values()) add("GhostCLI", r, () => void this.ghostcliStops.delete(r.id));
    const seen = new Set<string>();
    const freed: string[] = [];
    for (const [name, id, free] of entries) {
      const t = this.saved.tasks.find((x) => x.id === id);
      const live = !!t && (t.status === "running" || t.status === "needs-approval");
      if (live) continue;
      seen.add(id);
      const since = this.orphanStops.get(id);
      if (since === undefined) {
        this.orphanStops.set(id, now);
        continue;
      }
      if (now - since < ORPHAN_GRACE_MS) continue;
      free();
      this.orphanStops.delete(id);
      freed.push(`${name} was stuck as busy on ${id}${t ? ` (${t.status})` : " (gone from the inbox)"}; released`);
    }
    for (const id of [...this.orphanStops.keys()]) if (!seen.has(id)) this.orphanStops.delete(id);
    return [...hung, ...freed];
  }

  /**
   * Puts a task that vanished from the inbox back as a new one with the same words (the night self-check).
   *
   * @param t - The task as it was last seen.
   */
  async restoreTask(t: InboxTaskView): Promise<void> {
    if (alreadyBuilt(t, await this.workList().catch(() => undefined), this.saved.builtIds)) return void repairLog(`inbox restore: ${t.id} already built, not put back`);
    // The category (and urgency) come back too, so the restored task keeps its place in the line (not "no category").
    await this.add({ title: t.title, goal: t.goal, category: categoryOf(t), ...(t.priority ? { priority: t.priority } : {}), ...(t.executor !== "auto" ? { executor: t.executor } : {}), check: t.check, ...(t.kind ? { kind: t.kind } : {}), ...(t.size ? { size: t.size } : {}), source: "night-self-check" });
  }

  /**
   * Claude pulls unstarted work (WORK_LIST 0a, Roee 11.12): while Claude Code is idle (on, nothing of its own waiting or
   * running, every guard open) and `claude.pullUnstarted` is on, the next code task still queued and not started on
   * another provider, or one whose last GhostCLI run failed, moves to Claude ({@link pickClaudePull}: GhostCLI-failed
   * first, then sensitive, then by category, oldest first). A running task is never touched. The move is logged on the
   * task (its watch log and the usage log) and shows on the board as a move.
   *
   * @returns The task now on Claude, or undefined when nothing was pulled.
   */
  private async pullForClaude(): Promise<InboxTaskView | undefined> {
    if (this.cs.pullUnstarted === false || this.claudeRun) return undefined;
    const busy = new Set<InboxStatus>(["waiting", "deferred-quota", "needs-approval", "running"]);
    // Claude Code's own waiting tasks do not block a pull of a better category (0a before 11/13, r-20261220-10); a run, an
    // approval does. A Queue tap does not (Roee 21.12: always keep the category order), so a pull must still beat the best own category.
    const mine = this.saved.tasks.filter((x) => x.runBy === "claude" && busy.has(x.status));
    if (mine.some((x) => x.status === "running" || x.status === "needs-approval")) return undefined;
    const ownBest = Math.min(Number.MAX_SAFE_INTEGER, ...mine.map((x) => categoryRank(categoryOf(x))));
    await this.refreshClaude();
    if (this.claudeBlocked()) return undefined;
    const running = (x: InboxTaskView): boolean => this.active?.id === x.id || this.pool.holds(x.id) || this.claudeStop?.id === x.id;
    const now = this.now();
    const may = this.saved.tasks.filter((x) => !x.unqueued && claudeMayPull({ t: x, running: running(x), sensitive: false }, now));
    const t = pickClaudePull(may.map((x) => ({ t: x, running: false, sensitive: !!this.failoverTask(x).sensitive })), true, now);
    if (!t || (mine.length && categoryRank(categoryOf(t)) >= ownBest)) return undefined;
    const from = t.runBy;
    const failed = ghostcliFailed(t);
    this.lines.remove(t.id);
    delete t.boardState;
    t.runBy = "claude";
    t.executor = "claude";
    if (t.model && !this.offersModel("claude", t.model)) delete t.model;
    for (const k of ["retryAt", "autoRetried", "retryByItself", "runAsk", "endedAt", "quotaAskAt", "searchRetry"] as const) delete t[k];
    t.status = "waiting";
    if (!(t.headSha && t.branch.endsWith("-partial"))) t.branch = branchFor(t, "claude");
    const via = [...(t.movedFrom?.via ?? []), ...(t.movedFrom ? [t.movedFrom.from] : [])].filter((x) => x !== from).slice(-5);
    t.movedFrom = { from, at: now, reason: "claude-pull", ...(via.length ? { via } : {}) };
    t.resultWritten = false;
    const line = failed ? `Claude Code took it after its GhostCLI run failed` : `Claude Code took it from ${EXECUTOR_NAMES[from]} before it started`;
    t.watchLog = [...(t.watchLog ?? []), { at: now, text: line }].slice(-30);
    t.note = `${line}. ${this.claudeNote()}`;
    this.log(t, "handoff", "info", {}, `claude-pull: moved from ${from} to claude${failed ? " (GhostCLI failed)" : ""}`);
    if (t.boardId) await this.d.board?.change("roee", [{ op: "reopen", id: t.boardId }, { op: "edit", id: t.boardId, size: "big", forKesher: false }]).catch(() => undefined);
    await this.save();
    return t;
  }

  /**
   * One Claude Code task: its own worktree and `claude/*` branch, Claude Code headless in it with every step on the
   * task and the run guard (stall, repeat, budget, rescue through stdin, watchdog), then the same checks, review,
   * commit and push as the others'. A usage-limit message defers it until the reset.
   */
  private async runClaudeTask(t: InboxTaskView): Promise<void> {
    const c = this.d.claude!;
    if (this.pool.holds(t.id)) return void console.info(`[task-inbox] ${t.id} is already running; the second start was dropped.`);
    const decided = t.startedAt;
    const pin = pinnedModel(t);
    if (pin && !isClaudeModelId(pin)) return this.refusePinned(t, "Claude Code לא מריץ אותו", "Claude Code does not run it");
    if (t.cutOff) await this.salvageCut(this.repo(), t).catch((e: unknown) => console.warn(`[inbox] ${t.id}: could not save the cut-off run's work: ${(e as Error).message.slice(0, 200)}`));
    const repo = this.repo();
    // Stop works from here on (also while the worktree is made and the packages are installed).
    const run: { id: string; ctl: AbortController; why?: "stop" | StopReason; cap?: string } = { id: t.id, ctl: new AbortController() };
    this.claudeStop = run;
    const claimed = await this.claim(t, "claude", decided, () => {
      t.status = "running";
      t.note = "Starting…";
    });
    if (!claimed) {
      this.claudeStop = undefined;
      return;
    }
    await this.save();
    await fetchRepairing(this.d.git, repo, ["fetch", "--quiet", "--no-tags", "origin"], repairLog);
    const taskBase = await taskBaseRef(this.d.git, repo, t.base);
    const resume = await this.resumeRef(repo, t);
    const base = resume ?? taskBase;
    const attempt = t.startedAt ? Number(/-r(\d+)$/.exec(t.branch.replace(/-partial$/, ""))?.[1] ?? 1) + 1 : 1;
    const named = (n: number): string => `${branchFor(t, "claude")}${n > 1 ? `-r${n}` : ""}`;
    // A branch left by an earlier failed start is reused or reset by createSessionWorktree (never deleted).
    const branch = named(attempt);
    let wt: Awaited<ReturnType<typeof createSessionWorktree>>;
    try {
      if (!validBranchName(branch)) throw new Error("Bad branch name.");
      wt = await this.taskWorktree(repo, t, `claude-${t.id}-${attempt}`.slice(0, 60), branch, base);
    } catch (e) {
      this.claudeStop = undefined;
      Object.assign(t, { status: "failed" as InboxStatus, endedAt: this.now(), note: `Could not make the work folder: ${(e as Error).message.slice(0, 200)}` });
      await this.save();
      await this.retryNoSpace(t);
      return;
    }
    const baseSha = await runBaseCommit(this.gitStrict, repo, base, taskBase).catch(() => wt.base);
    t.baseSha = baseSha;
    const cs = this.cs;
    // Small tasks (docs, style, one file) run on the small model at low effort; the row shows which one ran.
    const pick = pickClaudeModel(t, cs);
    Object.assign(t, { status: "running" as InboxStatus, branch: wt.branch, startedAt: this.now(), steps: 0, checks: [], files: [], pushed: false, resultWritten: false, modelUsed: `Claude Code${pick.model ? ` · ${pick.model}` : ""}${pick.effort ? ` · ${pick.effort}` : ""}` });
    for (const k of ["endedAt", "note", "summary", "headSha", "diff", "modelFallback", "mayTrain", "retryAt", "plan", "decisions", "watchLog", "review"] as const) delete t[k];
    if (resume) t.note = `Continuing from the partial branch ${resume.replace(/^refs\/(heads|remotes\/origin)\//, "")}.`;
    // A started task counts in today's tally (a failed one too: it used the limits).
    this.claudeToday().used++;
    await this.save();
    this.d.notify(fromHe("✳ Claude Code התחיל משימה", "✳ Claude Code started a task"), t.title, { path: `#/task-inbox/${t.id}`, phone: true, category: "bigTasks", ref: progressRef(t.id) });
    await this.installDeps(wt.path);
    this.liveTick(t.id);
    const prompt = this.promptFor(t, wt.branch);
    const canTrain = this.s.opencode?.freeTrainingOk !== false && safeForTrainingProvider({ ...t, size: taskSize(t) }).ok && scanDiff(prompt.split("\n").map((l) => `+${l}`).join("\n"), this.d.me).length === 0;
    let send: ((text: string) => Promise<void>) | undefined;
    const { guard, end } = this.startGuard(t, wt.path, {
      stop: (r) => {
        run.why ??= r;
        run.ctl.abort();
      },
      inject: () => send,
      canTrain,
      signal: run.ctl.signal,
    });
    let out: ClaudeRunEnd;
    const capWatch = new ClaudeCapWatch(cs, this.s.commands);
    try {
      if (run.ctl.signal.aborted) throw new Error("Stopped before Claude Code started.");
      out = await c.run({
        worktree: wt.path,
        prompt,
        model: pick.model,
        maxTurns: cs.maxTurns,
        ...(pick.effort ? { effort: pick.effort } : {}),
        commands: this.s.commands,
        signal: run.ctl.signal,
        attach: (fn) => {
          send = fn;
        },
        onEvent: (e) => {
          if (e.kind === "init" && e.model) t.modelUsed = `Claude Code · ${e.model}${pick.effort ? ` · ${pick.effort}` : ""}`;
          const capped = capWatch.feed(e);
          if (capped && !run.cap && !run.why) {
            run.cap = capped.note;
            this.log(t, "stop", "warning", { requests: t.steps ?? 0 }, capped.note);
            run.ctl.abort();
          }
          if (e.kind !== "step") return;
          t.steps = (t.steps ?? 0) + 1;
          guard.step(e.step);
          this.liveTick(t.id);
          void this.save();
        },
      });
    } catch (e) {
      out = { code: -1, stderr: (e as Error).message };
    } finally {
      end();
      this.claudeStop = undefined;
    }
    this.paidRuns.set(t.id, false);
    if (out.tokens) this.claudeToday().tokens = (this.claudeToday().tokens ?? 0) + out.tokens;
    if (out.use) t.tokenUse = out.use;
    if (out.use?.cacheRead) this.claudeToday().cacheRead = (this.claudeToday().cacheRead ?? 0) + out.use.cacheRead;
    t.summary = out.result?.text.trim().slice(-2000) || undefined;
    const limited = !run.why && !!out.limit;
    let why = "";
    if (limited) {
      // The reset the CLI said, else the quota file's window that is full, else 5 hours (estimated).
      await this.refreshClaude();
      const q = this.claudeCache.quota;
      const full = [q?.fiveHour, q?.sevenDay].filter((w) => w && w.resetsAt > this.now() && w.usedPercentage >= 99).map((w) => w!.resetsAt);
      const until = out.limit!.until ?? (full.length ? Math.max(...full) : this.now() + OPENCODE_LIMIT_MS);
      this.claudeToday().until = until;
      this.log(t, "quota", "warning", { requests: t.steps ?? 0 }, (out.result?.text || out.stderr).slice(0, 160));
      why = `Claude's usage limit was reached; it can run again at ${new Date(until).toISOString()}${out.limit!.until || full.length ? "" : " (estimated)"}.`;
    } else if (run.why === "stop") why = USER_STOP;
    else if (run.why) why = this.stopText(t, run.why);
    else if (run.cap) why = run.cap;
    else if (out.result?.subtype === "error_max_turns") why = `Stopped at the turn cap (${cs.maxTurns} turns). Split the task into a narrower one, or raise the cap in Settings › Task inbox › Claude Code.`;
    else if (!out.result?.ok) why = `Claude Code failed: ${(out.result?.text || out.stderr || `exit code ${out.code}`).slice(0, 300)}`;
    await this.finish(t, wt.path, baseSha, repo, !!out.result?.ok && !run.why && !run.cap && !limited, why, limited ? "deferred-quota" : undefined, limited);
  }

  // ---- Codex: OpenAI Codex CLI on this PC (the ChatGPT Plus trial, 14.12; codex-exec.ts, docs/CODEX_TRIAL.md) ----

  /** Tasks whose run ends with no hand-on (a privacy stop: the task goes to Claude instead; see {@link finish}). */
  private readonly noHandoff = new Set<string>();
  /** The Codex runs going on now (up to `codex.parallel`), by task id; a task is here from the moment a lane takes it. */
  private readonly codexRuns = new Map<string, Promise<void>>();
  /** Each running Codex task's own stop. */
  private readonly codexStops = new Map<string, { id: string; ctl: AbortController; why?: "stop" | "privacy" | StopReason }>();
  /** The lane-filling pass going on now (one at a time, so two pumps never take the same task or overfill). */
  private codexPumping?: Promise<void>;
  private codexPumpAgain = false;
  /** Set by {@link stopAll}, cleared by {@link start}: a freed lane takes no new task while everything is stopping. */
  private codexHalted = false;
  /** After a "too many requests" answer: until when Codex runs one task at a time (ms). */
  private codexSerialUntil = 0;
  /** Lanes that took a task and have not counted it in today's tally yet (so the daily cap is not passed). */
  private readonly codexUncounted = new Set<string>();
  /** The last install and sign-in check of Codex (refreshed by {@link refreshCodex}). */
  private codexCache: { check?: CodexCheck; checkedAt?: number } = {};

  /** The Codex settings, cleaned, with the defaults filled in (off by default). */
  private get cx(): CodexSettings {
    return codexSettingsOf(this.s.codex);
  }

  /** Today's Codex count (UTC); a usage limit's end stays across the day. */
  private codexToday(): { date: string; used: number; tokens?: number; until?: number } {
    const date = new Date(this.now()).toISOString().slice(0, 10);
    if (this.saved.codex?.date !== date) this.saved.codex = { date, used: 0, ...(this.saved.codex?.until ? { until: this.saved.codex.until } : {}) };
    return this.saved.codex;
  }

  /** Checks Codex's install and sign-in again when the last check is older than 10 minutes (or `force`). */
  private async refreshCodex(force = false, view = false): Promise<void> {
    const c = this.d.codex;
    if (!c) return;
    const at = this.codexCache.checkedAt;
    if (force || !at || this.now() - at > PROGRAM_CHECK_MS) {
      const check = async () => {
        this.codexCache.check = await c.check().catch(() => ({ installed: false }));
        this.codexCache.checkedAt = this.now();
      };
      if (view && at && !force) this.codexRecheck ??= check().finally(() => (this.codexRecheck = undefined));
      else await check();
    }
  }

  /**
   * Why a Codex task cannot start now (undefined: it can): off, not installed, not signed in with ChatGPT, a usage
   * limit it reported (429, with its end), today's cap (429, until the next UTC midnight), or another Codex task running.
   *
   * @param o - `ignoreRun`: a running Codex task is not counted.
   */
  private codexBlocked(o: { ignoreRun?: boolean } = {}): { msg: string; code: number; until?: number } | undefined {
    if (!this.d.codex) return { msg: "Codex is not available in this KesherAI.", code: 409 };
    if (!this.s.enabled) return { msg: "The inbox is off (Settings > Task inbox).", code: 409 };
    if (this.s.paused) return { msg: "The inbox is paused.", code: 409 };
    if (!this.cx.enabled) return { msg: "Codex is off (Settings › Task inbox › Codex).", code: 409 };
    const signIn = codexCheckBlock(this.codexCache.check);
    if (signIn) return { msg: signIn, code: 409 };
    const now = this.now();
    const day = this.codexToday();
    const until = Math.max(day.until ?? 0, limitUntil(this.saved.limits, "codex", now) ?? 0);
    if (until > now) return { msg: `Codex's usage limit was reached; it can run again at ${new Date(until).toISOString()}.`, code: 429, until };
    if (day.used + (o.ignoreRun ? 0 : this.codexUncounted.size) >= this.cx.dailyCap) return { msg: `Today's limit of ${this.cx.dailyCap} Codex tasks is reached (Settings › Task inbox › Codex).`, code: 429, until: nextUtcMidnight(now) };
    if (!o.ignoreRun && this.codexRuns.size >= codexLanes(this.cx.parallel, this.codexSerialUntil, now)) return { msg: `Codex is already running ${this.codexRuns.size} task(s), the most for now (Settings › Task inbox › Codex).`, code: 409 };
    return undefined;
  }

  /**
   * Whether Codex may answer a quick question now (`/v1/ask` with prefer "codex", Roee 14.12 for the Bootkeh
   * simulations), and the runner. Quick answers never wait for Codex's code task (a separate process) and do not count
   * in its daily task limit; Codex off, its sign-in, its usage limit and today's quick-answer cap
   * (`taskInbox.codex.askCap`) hold them back.
   *
   * @param used - Quick answers Codex gave today (counted by quick-ask.ts).
   * @returns The runner and model, or why not.
   */
  async codexQuick(used: number): Promise<{ ask: NonNullable<NonNullable<TaskInboxDeps["codex"]>["ask"]>; model: string; effort: "low" | "medium" | "high" } | { error: string }> {
    await this.current();
    const c = this.d.codex;
    if (!c?.ask) return { error: "Codex is not available in this KesherAI." };
    if (!this.cx.enabled) return { error: "Codex is off (Settings › Task inbox › Codex)." };
    if (used >= this.cx.askCap) return { error: `Today's limit of ${this.cx.askCap} Codex quick answers is reached (Settings › Task inbox › Codex).` };
    await this.refreshCodex();
    const signIn = codexCheckBlock(this.codexCache.check);
    if (signIn) return { error: signIn };
    const now = this.now();
    const until = Math.max(this.codexToday().until ?? 0, limitUntil(this.saved.limits, "codex", now) ?? 0);
    if (until > now) return { error: `Codex's usage limit was reached; it can answer again at ${new Date(until).toISOString()}.` };
    return { ask: c.ask, model: this.cx.askModel || this.cx.model, effort: this.cx.askEffort };
  }

  /**
   * Codex's state for Settings and the quotas: the install and sign-in, today's count and tokens, its limit, why it is
   * held back, and its trial report (per task, failures on Codex's side only).
   *
   * @param tzOffsetMinutes - The viewer's timezone offset, for the report's hour bands.
   */
  private async codexState(tzOffsetMinutes?: number): Promise<CodexState> {
    await this.refreshCodex(false, true);
    const c = this.codexCache.check ?? { installed: false };
    const day = this.codexToday();
    const no = this.codexBlocked();
    const blocked = no && (no.code === 429 || !this.codexRuns.size) ? { why: no.msg, ...(no.until ? { until: no.until } : {}) } : undefined;
    const log = this.saved.codexLog ?? [];
    return {
      ...c,
      used: day.used,
      ...(day.tokens ? { tokensToday: day.tokens } : {}),
      ...(day.until && day.until > this.now() ? { until: day.until } : {}),
      ...(blocked ? { blocked } : {}),
      ...(this.codexCache.checkedAt ? { checkedAt: this.codexCache.checkedAt } : {}),
      ...(log.length ? { report: relayReport(log, tzOffsetMinutes, nextUtcMidnight(this.now()) - 86_400_000) } : {}),
    };
  }

  /**
   * Checks Codex's install and sign-in now (Settings › Task inbox › Codex › "Check again").
   *
   * @returns Its state (undefined when this KesherAI has no Codex support).
   */
  async codexCheckNow(): Promise<CodexState | undefined> {
    if (!this.d.codex) return undefined;
    await this.current();
    await this.refreshCodex(true);
    return this.codexState();
  }

  /** Adds one Codex run to its trial report (the last 200 are kept). */
  private noteCodex(r: RelayRun): void {
    this.saved.codexLog = [...(this.saved.codexLog ?? []), r].slice(-200);
  }

  /**
   * Runs the waiting Codex tasks by themselves, up to `codex.parallel` at once ({@link codexLanes}), each in its own worktree, while nothing holds Codex back (the task keeps the reason
   * as its note). A limit or today's cap lets the quota failover move them on by its usual rules.
   *
   * @returns Resolves when no task is left to start now.
   */
  pumpCodex(): Promise<void> {
    if (this.codexPumping) {
      this.codexPumpAgain = true;
      return this.codexPumping;
    }
    const pass = (async () => {
      do {
        this.codexPumpAgain = false;
        await this.fillCodexLanes();
      } while (this.codexPumpAgain);
    })().finally(() => {
      this.codexPumping = undefined;
    });
    this.codexPumping = pass;
    return pass;
  }

  /** Starts Codex tasks until every lane is taken or nothing may start. */
  private async fillCodexLanes(): Promise<void> {
    await this.current();
    for (;;) {
      await this.reread();
      const s = this.s;
      if (this.codexHalted || !this.d.codex || !s.enabled || s.paused || !s.repo || this.codexRuns.size >= codexLanes(this.cx.parallel, this.codexSerialUntil, this.now())) return;
      let t = this.pickNext((x) => x.runBy === "codex" && !this.codexRuns.has(x.id) && (x.status === "waiting" || (x.status === "deferred-quota" && (x.retryAt ?? 0) <= this.now())));
      if (!t && this.cx.pull) {
        // Nothing of its own: take the next allowed task from the other queues, in their category order.
        await this.refreshCodex();
        if (this.codexBlocked()) return;
        t = await this.pullToCodex();
      }
      if (!t) return;
      if (await this.drainNote(t)) return;
      await this.refreshCodex();
      const no = this.codexBlocked();
      if (no) {
        // Every lane taken is not a reason to write on the task.
        if (no.code === 409 && this.codexRuns.size) return;
        if (t.note !== no.msg) {
          t.note = no.msg;
          await this.save();
        }
        if (no.code === 429) await this.quotaFailover().catch(() => undefined);
        return;
      }
      this.startCodex(t);
    }
  }

  /** Takes a lane for a task and runs it; the lane is freed and the next task picked when it ends. */
  private startCodex(t: InboxTaskView): void {
    this.codexUncounted.add(t.id);
    const run: Promise<void> = this.withProgress(t, () => this.runCodexTask(t))
      .catch(async (e: unknown) => {
        this.codexStops.delete(t.id);
        if (t.status !== "running") return;
        Object.assign(t, { status: "failed" as InboxStatus, endedAt: this.now(), note: `Codex could not run: ${((e as Error).message || String(e)).slice(0, 200)}` });
        await this.save();
      })
      .finally(() => {
        this.codexUncounted.delete(t.id);
        if (this.codexRuns.get(t.id) !== run) return;
        this.codexRuns.delete(t.id);
        void this.pumpCodex().catch(() => undefined);
      });
    this.codexRuns.set(t.id, run);
  }

  /**
   * Moves the next unstarted task Codex may take ({@link codexMayPull}) from another queue to Codex: the first in the
   * queue's order (categories first) whose prompt also passes the privacy scan and the relay's content rule. Called only
   * while Codex is on, free, within its limits and has nothing of its own.
   *
   * @returns The task, now Codex's, or undefined when none may move.
   */
  private async pullToCodex(): Promise<InboxTaskView | undefined> {
    const busy = new Set([...this.saved.tasks.filter((x) => x.status === "running").map((x) => x.id), ...this.ghostcliActive, ...this.codexRuns.keys()]);
    const skip = new Set<string>();
    const now = this.now();
    for (let i = 0; i < 25; i++) {
      const t = this.pickNext((x) => !skip.has(x.id) && !this.pool.holds(x.id) && codexMayPull(x, busy, this.cx.takeHeavy, now));
      if (!t) return undefined;
      const f = this.failoverTask(t);
      const prompt = this.promptFor(t, t.branch);
      const clean = scanDiff(prompt.split("\n").map((l) => `+${l}`).join("\n"), this.d.me).length === 0;
      if (!f.relayOk || f.sensitive || !clean) {
        skip.add(t.id);
        continue;
      }
      const from = EXECUTOR_NAMES[t.runBy] ?? t.runBy;
      // Off its old line and, for a self-work task, off the night worker's board (as a reassign does).
      this.lines.remove(t.id);
      delete t.boardState;
      if (t.boardId) await this.d.board?.change("roee", [{ op: "reopen", id: t.boardId }, { op: "edit", id: t.boardId, size: "big", forKesher: false }]).catch(() => undefined);
      t.runBy = "codex";
      delete t.model;
      t.branch = branchFor(t, "codex");
      t.status = "waiting";
      delete t.retryAt;
      t.note = `Codex had nothing of its own: it took this task from ${from} (code, no sensitive content).`;
      await this.save();
      return t;
    }
    return undefined;
  }

  /**
   * One Codex task: the privacy rules first (only a task a relay may get and a service that may train may see, its
   * prompt clean; a large one only with "take heavy tasks"), then its own worktree and `codex/*` branch, Codex headless
   * in it with every step on the task and the run guard (stall, repeat, budget, danger), what its commands printed
   * through the privacy scan, then the same checks, review, commit and push as the others'. A usage limit defers it; a
   * sign-in problem fails it with a note to sign in again; a server failure is a server cut (three move it on).
   */
  private async runCodexTask(t: InboxTaskView): Promise<void> {
    const c = this.d.codex!;
    if (this.pool.holds(t.id)) return void console.info(`[task-inbox] ${t.id} is already running; the second start was dropped.`);
    const decided = t.startedAt;
    if (pinnedModel(t) && codexRunChoice(t.model, { model: "", effort: this.cx.effort }).model === "") return this.refusePinned(t, "Codex לא מריץ אותו", "Codex does not run it");
    if (t.cutOff) await this.salvageCut(this.repo(), t).catch((e: unknown) => console.warn(`[inbox] ${t.id}: could not save the cut-off run's work: ${(e as Error).message.slice(0, 200)}`));
    const prompt = this.promptFor(t, t.branch);
    const clean = scanDiff(prompt.split("\n").map((l) => `+${l}`).join("\n"), this.d.me).length === 0;
    const may = codexMayTake(t, this.cx.takeHeavy);
    if (!may.ok && may.sizeOnly && clean && (await this.tooLargeToClaude(t, may.why))) return;
    if (!clean || !may.ok) {
      // Private, security-related or marked sensitive: Codex never sees it, Claude takes it (as after GhostCLI's privacy stop).
      await this.moveToClaude(t, !clean ? `not sent to Codex: the task's text looks sensitive (the privacy scan found something)${relayRuleMark(t, prompt, this.d.me)}` : `not for Codex: ${may.ok ? "" : may.why}`, { tag: "privacy" });
      return;
    }
    const repo = this.repo();
    const run: { id: string; ctl: AbortController; why?: "stop" | "privacy" | StopReason } = { id: t.id, ctl: new AbortController() };
    this.codexStops.set(t.id, run);
    const claimed = await this.claim(t, "codex", decided, () => {
      t.status = "running";
      t.note = "Starting…";
    });
    if (!claimed) {
      this.codexStops.delete(t.id);
      return;
    }
    await this.save();
    await this.gitTurn(() => fetchRepairing(this.d.git, repo, ["fetch", "--quiet", "--no-tags", "origin"], repairLog));
    const taskBase = await taskBaseRef(this.d.git, repo, t.base);
    const resume = await this.resumeRef(repo, t);
    const base = resume ?? taskBase;
    const attempt = t.startedAt ? Number(/-r(\d+)$/.exec(t.branch.replace(/-partial$/, ""))?.[1] ?? 1) + 1 : 1;
    const branch = `${branchFor(t, "codex")}${attempt > 1 ? `-r${attempt}` : ""}`;
    let wt: Awaited<ReturnType<typeof createSessionWorktree>>;
    try {
      if (!validBranchName(branch)) throw new Error("Bad branch name.");
      wt = await this.taskWorktree(repo, t, `codex-${t.id}-${attempt}`.slice(0, 60), branch, base);
    } catch (e) {
      this.codexStops.delete(t.id);
      Object.assign(t, { status: "failed" as InboxStatus, endedAt: this.now(), note: `Could not make the work folder: ${(e as Error).message.slice(0, 200)}` });
      await this.save();
      await this.retryNoSpace(t);
      return;
    }
    const baseSha = await runBaseCommit(this.gitStrict, repo, base, taskBase).catch(() => wt.base);
    t.baseSha = baseSha;
    // The task's own choice (`<model>@<effort>`) over the settings (Sol at medium by default; Roee 14.12).
    const { model, effort } = codexRunChoice(t.model, this.cx);
    const attemptAt = this.now();
    Object.assign(t, { status: "running" as InboxStatus, branch: wt.branch, startedAt: attemptAt, steps: 0, checks: [], files: [], pushed: false, resultWritten: false, modelUsed: `Codex${model ? ` · ${model}` : ""} · ${effort}`, mayTrain: true });
    for (const k of ["endedAt", "note", "summary", "headSha", "diff", "modelFallback", "retryAt", "plan", "decisions", "watchLog", "review"] as const) delete t[k];
    if (resume) t.note = `Continuing from the partial branch ${resume.replace(/^refs\/(heads|remotes\/origin)\//, "")}.`;
    // A started task counts in today's tally (a failed one too: it used the plan's window).
    this.codexToday().used++;
    this.codexUncounted.delete(t.id);
    await this.save();
    this.d.notify(fromHe("◎ Codex התחיל משימה", "◎ Codex started a task"), t.title, { path: `#/task-inbox/${t.id}`, phone: true, category: "bigTasks", ref: progressRef(t.id) });
    await this.installDeps(wt.path);
    this.liveTick(t.id);
    // No rescue hint: `codex exec` takes no message while it runs.
    const { guard, end } = this.startGuard(t, wt.path, {
      stop: (r) => {
        run.why ??= r;
        run.ctl.abort();
      },
      canTrain: this.s.opencode?.freeTrainingOk !== false,
      signal: run.ctl.signal,
    });
    let leak: string | undefined;
    let out: CodexRunEnd;
    try {
      if (run.ctl.signal.aborted) throw new Error("Stopped before Codex started.");
      out = await c.run({
        worktree: wt.path,
        prompt: this.promptFor(t, wt.branch),
        model,
        effort,
        signal: run.ctl.signal,
        onEvent: (e) => {
          if (e.kind === "output" && !leak) {
            // What a command printed is what Codex read: a secret in it stops the run (privacy-guard readLeaks).
            leak = readLeaks(e.text);
            if (leak) {
              run.why ??= "privacy";
              t.watchLog = [...(t.watchLog ?? []), { at: this.now(), text: `Privacy: a file Codex read holds ${leak}; the run is stopped.` }].slice(-30);
              run.ctl.abort();
            }
            return;
          }
          if (e.kind !== "step") return;
          t.steps = (t.steps ?? 0) + 1;
          guard.step(e.step);
          this.liveTick(t.id);
          void this.save();
        },
      });
    } catch (e) {
      out = { code: -1, ok: false, text: "", stderr: (e as Error).message };
    } finally {
      end();
      this.codexStops.delete(t.id);
    }
    this.paidRuns.set(t.id, false);
    if (out.tokens) this.codexToday().tokens = (this.codexToday().tokens ?? 0) + out.tokens;
    t.summary = out.text.trim().slice(-2000) || undefined;
    const said = (out.error || out.stderr || `exit code ${out.code}`).slice(0, 300);
    // Codex is marked out only on the plan's usage limit with the reset Codex itself named (15.12: a guessed hour after
    // a refusal that was no quota marked it out twice while the plan had quota, and its tasks went to a failing GhostCLI).
    const limited = !run.why && out.limit?.until !== undefined;
    // A short refusal (429, too many at once) or a limit with no reset named: only this task waits a few minutes.
    const held = !run.why && !limited && (!!out.busy || !!out.limit);
    const server = !run.why && !limited && !held && !!out.server;
    // Too many requests at once: one task at a time for an hour, then back to the setting. Running ones go on.
    if (held) this.codexSerialUntil = this.now() + BUSY_SERIAL_MS;
    let why = "";
    if (limited) {
      const until = out.limit!.until!;
      this.codexToday().until = until;
      this.saved.limits = rememberLimit(this.saved.limits, "codex", { kind: "session", until, estimated: false }, this.now());
      this.log(t, "quota", "warning", { requests: t.steps ?? 0 }, said.slice(0, 160));
      why = `Codex's usage limit was reached; it can run again at ${new Date(until).toISOString()} (Codex's own answer).`;
    } else if (held) why = `Codex refused for now (${said.slice(0, 160)}); not a used-up plan, so Codex stays on and this task tries again in ${CODEX_HELD_MS / 60_000} minutes.`;
    else if (run.why === "stop") why = USER_STOP;
    else if (run.why === "privacy") why = `Privacy guard: a file Codex read holds ${leak ?? "a secret"}; it goes to Claude.`;
    else if (run.why) why = this.stopText(t, run.why);
    else if (out.auth) why = `Codex's sign-in failed (${said.slice(0, 160)}); sign in again: run codex login and sign in with ChatGPT.`;
    else if (server) why = `Codex's server did not complete the request (${said.slice(0, 160)}); the work so far is kept.`;
    else if (!out.ok) why = `Codex failed: ${said}`;
    // Marked out until the next `codex login status` check (10 minutes from now, or "Check again"), which clears it.
    if (out.auth && !run.why) this.codexCache = { check: { ...(this.codexCache.check ?? { installed: true }), loggedIn: false, account: "none" }, checkedAt: this.now() };
    if (run.why === "privacy") this.noHandoff.add(t.id);
    await this.finish(t, wt.path, baseSha, repo, out.ok && !run.why && !limited && !held, why, limited || held || server ? "deferred-quota" : undefined, limited);
    // Put off by the limit and still Codex's (the failover may have moved it): it goes again by itself at the reset.
    if (limited && t.runBy === "codex" && (t.status as InboxStatus) === "deferred-quota") t.retryAt = this.codexToday().until;
    // Held back for a moment: it stays on Codex (its room stays open, so the failover leaves it) and tries again soon.
    if (held && t.runBy === "codex" && (t.status as InboxStatus) === "deferred-quota") t.retryAt = this.now() + CODEX_HELD_MS;
    const ended = t.status as InboxStatus;
    const status: RelayRun["status"] = limited ? "rate-limited" : t.handoff && t.handoff.at >= attemptAt ? "handed-off" : ended;
    // KesherAI's own stops (you, the guard, privacy), a sign-in problem and a short refusal are kept apart; a server cut counts against Codex.
    const runWhy = run.why ? run.why : out.auth ? "auth" : held ? "busy" : server ? "server" : undefined;
    this.noteCodex({ at: this.now(), id: t.id, model: model || "codex", status: status === "deferred-quota" ? "failed" : status, ms: this.now() - attemptAt, ...(runWhy ? { why: runWhy } : {}) });
    if (server) {
      await this.serverDropped(t, "Codex");
      return;
    }
    delete t.serverDrops;
    if (run.why === "privacy" && (ended === "failed" || ended === "partial")) {
      await this.moveToClaude(t, "a file Codex read holds a secret, so it stays with Claude");
      return;
    }
    await this.save();
  }

  /**
   * Starts the run guard for one run (agent-watch.ts): the hard rules (stall, repeat, request budget, safety ceiling), the
   * rescue and the watchdog. It stops the run only through `stop`; the timer is checked every {@link TaskInboxDeps.watchEveryMs}.
   *
   * @param t - The task.
   * @param worktree - Where the agent works (a changed file there is progress).
   * @param o.stop - Ends the run for that reason.
   * @param o.inject - Sends the rescue hint into the running agent (absent: no rescue).
   * @param o.canTrain - A service that may train on prompts may see this task's text.
   * @param o.signal - Ends the helper calls.
   * @returns The guard and `end`, which stops its timer.
   */
  private startGuard(t: InboxTaskView, worktree: string, o: { stop: (r: StopReason) => void; inject?: () => ((hint: string) => Promise<void>) | undefined; canTrain: boolean; signal: AbortSignal }): { guard: RunGuard; end: () => void } {
    const lim = this.limitsOf(t);
    const probe = async () => {
      const status = (await this.d.git(worktree, ["status", "--porcelain"])).out;
      const diff = (await this.d.git(worktree, ["diff", "HEAD"])).out;
      return { fp: createHash("sha1").update(status).update("\0").update(diff).digest("hex"), files: status.split(/\r?\n/).filter((l) => l.trim()).map((l) => l.slice(3).trim()).slice(0, 40) };
    };
    const h = this.d.helpers;
    const goal = `${t.title}\n${t.goal}`;
    // The usage meter (usage-log.ts): the baseline of this executor and size, taken from the log; concurrency checks.
    const size = taskSize(t);
    let base: ReturnType<typeof baselineOf>;
    void this.d.usage?.read({ since: this.now() - 14 * 86_400_000, limit: 5000 }).then((all) => void (base = baselineOf(all, t.runBy, size)));
    const same = [...this.guarded.entries()].filter(([id]) => id === t.id).length;
    const sameExecutor = [...this.guarded.entries()].filter(([id, ex]) => id !== t.id && ex === t.runBy).length;
    this.guarded.set(t.id, t.runBy);
    this.log(t, "run-start", "info", { requests: 0 });
    if (same) this.log(t, "anomaly", "warning", {}, "Two runs of the same task at once.");
    const allowed = t.runBy === "codex" ? this.cx.parallel : t.runBy === "ghostcli" ? this.ghostcliLaneCount() : 1;
    if (sameExecutor >= allowed) this.log(t, "anomaly", "warning", { running: sameExecutor + 1 }, `More agents running than allowed for ${t.runBy} (${allowed} at once).`);
    const hooks: GuardHooks = {
      log: (text) => {
        t.watchLog = [...(t.watchLog ?? []), { at: this.now(), text }].slice(-30);
        void this.save();
        this.log(t, /^Rescued/.test(text) ? "rescue" : "anomaly", /^Rescued/.test(text) ? "info" : "warning", {}, text);
      },
      anomaly: (detail) => this.log(t, "anomaly", "warning", { requests: t.steps ?? 0 }, detail),
      stop: (r) => {
        this.log(t, "stop", "warning", { requests: t.steps ?? 0 }, this.stopText(t, r));
        o.stop(r);
      },
      ...(h
        ? {
            rescue: async ({ reason, steps }) => {
              const p = rescuePrompt({ goal, reason, steps });
              const r = await h.ask({ ...p, signal: o.signal, canTrain: o.canTrain });
              const hint = r?.text.trim();
              return r && hint ? { hint: hint.slice(0, 800), model: r.model } : undefined;
            },
            look: async ({ steps, files, flags }) => {
              // Never while a heavy job (a game, a render) needs the graphics card; no steps, nothing to look at.
              if (this.heavyJob() || !steps.length) return undefined;
              const p = watchdogPrompt({ goal, allowedPaths: t.allowedPaths, steps, files, flags });
              const text = await h.look({ ...p, signal: o.signal });
              return text ? parseWatchVerdict(text) : undefined;
            },
          }
        : {}),
      inject: async (hint) => {
        const send = o.inject?.();
        if (!send) throw new Error("This run cannot take a hint.");
        await send(hint);
      },
    };
    if (!o.inject) delete hooks.rescue;
    const guard = new RunGuard(new RunWatch(lim, () => this.now(), probe, () => this.waitingNow(t)), hooks, () => this.now(), this.d.lookEveryMs, (requests) => overBaseline({ requests }, base), worktree, t.runBy === "claude");
    const timer = setInterval(() => void guard.tick().catch(() => undefined), this.d.watchEveryMs ?? 30_000);
    return {
      guard,
      end: () => {
        clearInterval(timer);
        this.guarded.delete(t.id);
        if (guard.offTask) this.offTask.set(t.id, guard.offTask);
        else this.offTask.delete(t.id);
      },
    };
  }

  /** The day the savings finder last ran (once a day, in memory: a restart may run it once more, never twice the same text). */
  private savingsDay = "";
  /** When the worktree sweep last ran (see {@link SWEEP_EVERY_MS}). */
  private sweptAt = 0;
  private sweeping: Promise<string[]> | undefined;
  /** The local day the idle `git gc --auto` last ran ({@link gcIdleOnce}). */
  private gcDay = "";

  /** Task ids whose run was on a free or local model (false) for the usage log; absent: paid. */
  private paidRuns = new Map<string, boolean>();

  /** The usage log for the API (empty when none is set). */
  async usageLog(q: import("./usage-log.js").UsageQuery): Promise<{ entries: UsageEntry[]; totals: import("./usage-log.js").UsageDay[] }> {
    const log = this.d.usage;
    return log ? { entries: await log.read(q), totals: await log.totals(q.since) } : { entries: [], totals: [] };
  }

  /** Runs the guard watches now: task id → executor (for the concurrency check). */
  private guarded = new Map<string, string>();

  /** Writes one usage-log entry for a task (never throws; nothing when no log is set). */
  private log(t: InboxTaskView, event: UsageEntry["event"], level: UsageEntry["level"], numbers: Record<string, number> = {}, why?: string): void {
    void this.d.usage?.append({ level, executor: t.runBy, ...(t.modelUsed ? { model: t.modelUsed } : {}), task: t.id, size: taskSize(t), event, numbers, ...(why ? { why } : {}) });
  }

  /**
   * The savings finder (usage-log.ts, savings.ts): looks over the last week's log for ways to reach the same result with
   * less quota and writes `suggestion` entries (not twice for the same text). The small model words each in one plain
   * sentence when it is available. Nothing is applied. Runs once a day from the loop and on demand.
   *
   * @returns The new suggestions.
   */
  async savingsPass(): Promise<string[]> {
    const log = this.d.usage;
    if (!log) return [];
    const week = await log.read({ since: this.now() - 7 * 86_400_000, limit: 5000 });
    const known = new Set(week.filter((e) => e.level === "suggestion").map((e) => `${e.executor}|${e.task ?? ""}|${e.size ?? ""}|${e.numbers?.saved ?? 0}`));
    const since = this.now() - 7 * 86_400_000;
    // Research queued this week, for "research asked twice" (tasks without `addedAt` predate the dispatcher: skipped).
    const research = (await this.list()).filter((t) => t.kind === "research" && (t.addedAt ?? 0) >= since);
    const fresh = findSavings(week, research).filter((s) => !known.has(`${s.executor}|${s.task ?? ""}|${s.size ?? ""}|${s.numbers?.saved ?? 0}`));
    const out: string[] = [];
    for (const s of fresh) {
      let why = s.why ?? "";
      const said = await this.d.helpers?.look({ system: "Write ONE plain sentence (max 30 words) telling a user how to save quota, from this evidence. No preface.", prompt: why, signal: AbortSignal.timeout(60_000) }).catch(() => undefined);
      if (said?.trim()) why = `${said.trim().split(/\r?\n/)[0]!.slice(0, 200)} (${why})`;
      await log.append({ ...s, why });
      out.push(why);
    }
    return out;
  }

  /** Whether "stop what is stuck" applies to this task now (shared stuck-stop.ts: autonomous run, inside the hours or on for today). */
  private stuckOn(t: InboxTaskView): boolean {
    return stuckStopActive({ settings: this.s.stuckStop, autonomousHours: this.s.autonomousHours, byHand: this.byHand.has(t.id), now: this.now() });
  }

  /** The limits of one task: the stall window is the stuck-stop minutes while that applies, else the older setting. */
  private limitsOf(t: InboxTaskView): ReturnType<typeof limitsFor> {
    const stall = this.stuckOn(t) ? { stallMinutes: stuckMinutes(this.s.stuckStop) } : {};
    return limitsFor(t.maxMinutes, { ...this.s, ...stall, maxRequests: requestBudget({ size: taskSize(t) }, this.s.maxRequests) });
  }

  /** Whether a run legitimately waits now (the owner's approval, a model load or an engine job): the stall clock stops. */
  private waitingNow(t: InboxTaskView): boolean {
    return t.status === "needs-approval" || !!this.heavyJob() || localRuns.active().length > 0 || this.d.gameActive?.() === true;
  }

  /** Tasks whose current stop was a stall that "stop what is stuck" handles (see {@link finish}). */
  private stuckRuns = new Set<string>();

  /** The note of a guard stop, with this task's numbers. */
  private stopText(t: InboxTaskView, r: StopReason): string {
    const hang = this.hung.get(t.id);
    if (r === "stall" && hang) return `No progress for ${hang} minutes: stopped.`;
    const l = this.limitsOf(t);
    if (r === "stall" && this.stuckOn(t)) {
      this.stuckRuns.add(t.id);
      return stuckNote(l.stallMinutes, stuckOutcome(t.stuckStops));
    }
    return stopNote(r, { stallMinutes: l.stallMinutes, maxRequests: l.maxRequests, ceilingMinutes: l.ceilingMinutes });
  }

  /**
   * The end review (agent-watch.ts): a second model reads the diff against the goal and the allowed paths. A service that
   * may train on prompts gets the diff only when the task is safe for it and the privacy scan finds nothing.
   *
   * @returns Nothing; the review is put on the task (absent when no model could review).
   */
  private async reviewDiff(t: InboxTaskView, diff: string): Promise<void> {
    const h = this.d.helpers;
    if (!h) return;
    const canTrain = this.s.opencode?.freeTrainingOk !== false && safeForTrainingProvider({ ...t, size: taskSize(t) }).ok && scanDiff(diff, this.d.me).length === 0;
    try {
      const p = reviewPrompt({ goal: `${t.title}\n${t.goal}`, ...(t.acceptance ? { acceptance: t.acceptance } : {}), allowedPaths: t.allowedPaths, diff, ...(this.offTask.get(t.id) ? { offTask: this.offTask.get(t.id)! } : {}) });
      const r = await h.ask({ ...p, signal: AbortSignal.timeout(90_000), canTrain });
      const v = r ? parseReview(r.text) : undefined;
      if (r && v) {
        t.review = { ...v, model: r.model, ...(this.offTask.get(t.id) ? { offTask: this.offTask.get(t.id)! } : {}) };
        this.log(t, "review", v.verdict === "ok" ? "info" : "warning", { requests: t.steps ?? 0 }, `${v.verdict}${v.reasons.length ? `: ${v.reasons.join("; ")}` : ""}`);
      }
    } catch {
      // No reviewer now: the checks above still decide.
    }
  }

  /**
   * Where a new attempt of a task starts: the partial branch the last attempt pushed (its work continues), else undefined
   * (the task's own base, normally main).
   *
   * @param repo - The project.
   * @param t - The task, before its fields are reset.
   */
  private async resumeRef(repo: string, t: InboxTaskView): Promise<string | undefined> {
    if (t.cutOff) await this.salvageCut(repo, t).catch((e: unknown) => console.warn(`[inbox] ${t.id}: could not save the cut-off run's work: ${(e as Error).message.slice(0, 200)}`));
    // Also a pushed partial run whose branch could not be renamed (the -partial name was taken).
    const partial = t.branch.endsWith("-partial") || (t.pushed === true && (t.handoff?.branch === t.branch || t.chain?.at(-1)?.status === "partial"));
    if (!partial || !t.headSha || !validBranchName(t.branch)) return undefined;
    for (const ref of [`refs/heads/${t.branch}`, `refs/remotes/origin/${t.branch}`]) {
      if ((await this.d.git(repo, ["rev-parse", "--verify", "--quiet", `${ref}^{commit}`])).code === 0) return ref;
    }
    return undefined;
  }

  /**
   * A run a KesherAI close cut off (an update, a restart, a crash; Roee 14.12: "continue from where it stopped"): its
   * changes still in its work folder are committed there (local only), its branch becomes `-partial` and the next run
   * starts from it with a note to check the done parts and finish the rest, like a handoff to the same agent. The
   * next run's checks and review still cover all of it before anything is pushed. Nothing to save: it starts as before.
   *
   * @param repo - The project.
   * @param t - The task (its `cutOff` names the cut run's branch).
   */
  private async salvageCut(repo: string, t: InboxTaskView): Promise<void> {
    const branch = t.cutOff!;
    delete t.cutOff;
    if (!validBranchName(branch) || branch.endsWith("-partial")) return;
    const list = (await this.d.git(repo, ["worktree", "list", "--porcelain"])).out.split(/\r?\n\r?\n/);
    const wt = list.map((b) => ({ path: /^worktree (.+)$/m.exec(b)?.[1], br: /^branch refs\/heads\/(.+)$/m.exec(b)?.[1] })).find((w) => w.br === branch)?.path;
    if (wt && (await this.d.git(wt, ["status", "--porcelain"])).out.trim()) {
      await this.d.git(wt, ["add", "-A"]);
      await this.d.git(wt, [...AUTHOR, "commit", "--quiet", "--no-verify", "-m", `wip: Inbox ${t.id} cut off by a KesherAI restart`]);
    }
    if ((await this.d.git(repo, ["rev-parse", "--verify", "--quiet", `refs/heads/${branch}^{commit}`])).code !== 0) return;
    const taskBase = await taskBaseRef(this.d.git, repo, t.base);
    const ahead = Number((await this.d.git(repo, ["rev-list", "--count", `${taskBase}..refs/heads/${branch}`])).out.trim()) || 0;
    if (!ahead) return;
    const partial = `${branch}-partial`;
    if (!validBranchName(partial) || (await this.d.git(repo, ["branch", "-m", branch, partial])).code !== 0) return;
    t.branch = partial;
    t.headSha = (await this.d.git(repo, ["rev-parse", `refs/heads/${partial}`])).out.trim().slice(0, 40);
    t.handoff = { from: t.runBy as Exclude<InboxTaskView["runBy"], "auto">, to: t.runBy as HandoffTarget, at: this.now(), branch: partial, note: "KesherAI restarted (an update or a restart) during the earlier run of this task. That run's changes so far are already committed in this branch: look at them first (git log, git diff against the base), keep what is right, and finish only what is left. Do not start over." };
    this.log(t, "handoff", "info", { commits: ahead }, `restart: ${ahead} commit(s) of the cut-off run kept on ${partial}`);
    await this.save();
  }

  /** Task ids whose watchdog said "off-task" in this run (kept for the end review). */
  private offTask = new Map<string, string>();

  /** Writes a task's result file to the inbox branch. */
  private async writeResult(t: InboxTaskView, checkTail = ""): Promise<void> {
    if (!this.s.enabled || !this.s.repo || !validTaskId(t.id)) return;
    await this.commitToInbox([[`results/${t.id}.md`, resultFileText(t, checkTail)]], `inbox: result ${t.id} (${t.status})`);
    t.resultWritten = true;
  }

  /**
   * Why an Antigravity task cannot start now, or undefined when it can (the busy check aside).
   *
   * @param t - The task.
   */
  /**
   * After a task ended: asks "Done: X. Next in line: Y — Start?" for the first task in line (a stopped or limited one
   * is dropped from the line with its reason). It never starts the task: only the user's Start does (answerRun).
   *
   * @param done - The title of the task that just ended.
   */
  private async askNext(done: string, ex: QueueExecutor = "antigravity", quiet = false): Promise<string | undefined> {
    if (this.dc.on) await this.refreshOrder().catch(() => undefined);
    while (this.lines.size(ex) && (ex === "local" || !this.active)) {
      const id = this.takeHead(ex)!;
      const t = this.saved.tasks.find((x) => x.id === id);
      if (!t) continue;
      const no = this.cannotRun(t, false, true);
      if (no) {
        t.note = `Not asked from the queue: ${no.msg}`;
        await this.save();
        continue;
      }
      this.makeAsk(t, { done, more: this.lines.size(ex) }, quiet);
      await this.save();
      return t.title;
    }
    return undefined;
  }

  /**
   * Empties an executor's line: every queued task goes back to waiting for Run (the user's "Clear the queue").
   *
   * @param why - The note the tasks get.
   * @param ex - The executor (Antigravity's line by default).
   */
  private clearQueue(why = "The queue was cleared; press Run when you want it.", ex: QueueExecutor = "antigravity"): void {
    for (const id of this.lines.clear(ex)) {
      const t = this.saved.tasks.find((x) => x.id === id);
      if (t) t.unqueued = true;
      if (t && t.note?.startsWith("Queued")) t.note = why;
    }
  }

  /**
   * @param ignoreActive - For a press that will wait in the queue: everything but "another task is running".
   * @param viaQueue - The task comes from a line: a local-model task may then be started too (handed to the board).
   */
  private cannotRun(t: InboxTaskView, ignoreActive = false, viaQueue = false): { msg: string; code: number } | undefined {
    const s = this.s;
    if (!s.enabled) return { msg: "The inbox is off (Settings > Task inbox).", code: 409 };
    if (s.paused) return { msg: "The inbox is paused.", code: 409 };
    if (viaQueue && t.runBy === "local") return RUNNABLE.has(t.status) ? undefined : { msg: "This task cannot be run now.", code: 409 };
    if (t.runBy === "claude") return RUNNABLE.has(t.status) ? this.claudeBlocked() : { msg: "This task cannot be run now.", code: 409 };
    if (t.runBy !== "antigravity") return { msg: t.runBy === "local" ? "Self-work runs this task from the board." : t.runBy === "gemini" ? "This research runs by itself with the free Gemini key." : t.runBy === "opencode" || t.runBy === "ghostcli" || t.runBy === "gemini-code" || t.runBy === "codex" ? `${EXECUTOR_NAMES[t.runBy]} starts this task by itself, in its own line; use "Add to queue" to move it up.` : "Claude runs this task.", code: 409 };
    if (this.active && !ignoreActive) return { msg: BUSY_RUN_TEXT.he, code: 409 };
    if (!RUNNABLE.has(t.status)) return { msg: "This task cannot be run now.", code: 409 };
    if (this.saved.quota && this.saved.quota.until > this.now()) return { msg: `Antigravity's quota ran out; it can run again at ${new Date(this.saved.quota.until).toISOString()}.`, code: 429 };
    if (this.today().used >= s.dailyCap) return { msg: `Today's limit of ${s.dailyCap} Antigravity tasks is reached (Settings > Task inbox).`, code: 429 };
    return undefined;
  }

  /** Drops asks whose 30 minutes are over. */
  private expireAsks(): void {
    for (const t of this.saved.tasks) {
      if (!t.runAsk || t.runAsk.until > this.now()) continue;
      // An unanswered "Next in line" ask leaves nothing running on its own: the rest of the line is cleared too.
      if (t.runAsk.next) this.clearQueue("The ask expired and the queue was cleared; press Run when you want it.", t.runBy === "local" ? "local" : "antigravity");
      delete t.runAsk;
    }
  }

  /**
   * Makes a fresh ask for a task and tells the phone; false when the task cannot run now.
   *
   * @param t - The task.
   * @param next - For the ask after a finished task: its title and how many more are in line.
   */
  private makeAsk(t: InboxTaskView, next?: { done: string; more: number }, quiet = false, burst = false): boolean {
    if (this.startsByItself(t) || this.cannotRun(t, false, !!next)) return false;
    const now = this.now();
    const left = this.s.dailyCap - this.today().used;
    t.runAsk = { requestId: randomBytes(12).toString("hex"), at: now, until: now + (this.d.approvalMs ?? 30 * 60_000), left: Math.max(0, left), ...(next ? { next } : {}) };
    // Every ask's notification shows the task's title with "▶ Run" / "Not now" (answered through answerRun). A quiet
    // one (after a task ended) is told by the freed-slot notification instead, with the same buttons.
    const ask = this.askNote(t);
    if (next) {
      if (!quiet) this.d.notify(fromEn("✦ הבאה בתור — להתחיל?", "✦ Next in line — Start?"), nextInLineTitle(next.done, t.title), { path: `#/task-inbox/${t.id}`, ...(ask ? { ask } : {}), phone: true });
    }
    else if (t.runBy === "claude") this.d.notify(fromEn("✳ להריץ את המשימה ב-Claude Code?", "✳ Run this task in Claude Code?"), `${t.id}: ${t.title} · ${fromEn("על חשבון המכסה שלך ב-Claude", "uses your Claude limits")}`, { path: `#/task-inbox/${t.id}`, ...(ask ? { ask } : {}), phone: true });
    else if (burst) {
      // A new task: the push joins the burst's digest (or goes alone with its Run buttons when it is the only one).
      this.burst.add({ id: t.id, title: t.title, kind: "ask", single: () => {
        const now = this.askNote(t);
        if (now && t.runAsk && t.runAsk.until > this.now()) this.d.notify(fromEn("✦ להריץ את המשימה ב-Antigravity?", "✦ Run this task in Antigravity?"), `${t.id}: ${t.title} · ${fromEn(`נשארו ${capText(t.runAsk.left)} להיום`, `${capText(t.runAsk.left)} left today`)}`, { path: `#/task-inbox/${t.id}`, ask: now });
      } });
    }
    else this.d.notify(fromEn("✦ להריץ את המשימה ב-Antigravity?", "✦ Run this task in Antigravity?"), `${t.id}: ${t.title} · ${fromEn(`נשארו ${capText(t.runAsk.left)} להיום`, `${capText(t.runAsk.left)} left today`)}`, { path: `#/task-inbox/${t.id}`, ...(ask ? { ask } : {}), phone: true });
    return true;
  }

  /**
   * Asks again "Run this task in Antigravity?" (the earlier ask expired or was answered "Not now").
   *
   * @param id - The task.
   * @returns The task with its new ask.
   */
  async askRun(id: string): Promise<InboxTaskView> {
    await this.current();
    const t = this.find(id);
    const no = this.cannotRun(t);
    if (no) throw fail(no.msg, no.code);
    // The user asked to be asked: from now on this task waits for that tap.
    delete t.retryByItself;
    this.triedUnattended.add(id);
    this.makeAsk(t);
    await this.save();
    return t;
  }

  /** The open asks, for the hub (sent to the phone as approval requests). */
  openAsks(): Array<{ title: string; text: string; where: string; ask: InboxRunAsk }> {
    const messages = [...this.messageAsks.values()].map((m) => ({ title: m.info.title, text: m.info.text, where: m.info.where, ask: m.ask }));
    if (!this.loaded) return messages;
    this.expireAsks();
    return [...this.saved.tasks.filter((t) => t.runAsk).map((t) => ({ title: t.title, text: t.goal, where: t.branch, ask: t.runAsk! })), ...messages];
  }

  /**
   * The background steps that wait at a Needs-approval gate now (a task in `needs-approval` with its `pending` ask),
   * for the hub's approval snapshot, so the phone shows them as Approve / Edit / Deny cards. An Always-allow step never
   * waits and a Blocked one is refused before it is asked, so neither is ever listed.
   *
   * @returns One entry per waiting step: the task's id and title, and its ask.
   */
  openSteps(): Array<{ id: string; title: string; pending: InboxApprovalAsk }> {
    if (!this.loaded) return [];
    return this.saved.tasks.filter((t) => t.status === "needs-approval" && t.pending && t.pending.until > this.now()).map((t) => ({ id: t.id, title: t.title, pending: t.pending! }));
  }

  /**
   * Asks "Run this in Antigravity?" before one message a chat's agent sends to Antigravity (the `@antigravity`
   * sub-agent): the same ask as an inbox task (the PC, the phone in remote, the hub), one ask for one message, 30
   * minutes, never remembered, and a yes counts against the same daily limit.
   *
   * @param info - What the message is, for the card and the phone.
   * @returns The ask, and its answer when it comes ("timeout" after 30 minutes; "deny" when cancelled).
   * @throws When today's limit is reached or the quota ran out (nothing is asked).
   */
  askMessage(info: MessageAskInfo): { ask: InboxRunAsk; answer: Promise<"allow" | "deny" | "timeout">; cancel: () => void } {
    const now = this.now();
    if (this.saved.quota && this.saved.quota.until > now) throw fail(`Antigravity's quota ran out; it can run again at ${new Date(this.saved.quota.until).toISOString()}.`, 429);
    const cap = this.s.dailyCap;
    if (this.today().used >= cap) throw fail(`Today's limit of ${cap} Antigravity runs is reached (Settings > Task inbox).`, 429);
    const ms = this.d.approvalMs ?? 30 * 60_000;
    const ask: InboxRunAsk = { requestId: randomBytes(12).toString("hex"), at: now, until: now + ms, left: Math.max(0, cap - this.today().used) };
    let finish!: (a: "allow" | "deny" | "timeout") => void;
    const answer = new Promise<"allow" | "deny" | "timeout">((resolve) => (finish = resolve));
    const timer = setTimeout(() => done("timeout"), ms);
    const done = (a: "allow" | "deny" | "timeout") => {
      if (!this.messageAsks.delete(ask.requestId)) return;
      clearTimeout(timer);
      // Its phone notification is cleared (a message ask is not saved, so it is told here).
      this.openAskIds.delete(ask.requestId);
      this.d.asksClosed?.([ask.requestId]);
      finish(a);
    };
    this.messageAsks.set(ask.requestId, { ask, info: { title: info.title.slice(0, 200), text: info.text.slice(0, 2000), where: info.where.slice(0, 200) }, done });
    this.openAskIds.add(ask.requestId);
    this.d.notify(fromEn("✦ להריץ את זה ב-Antigravity?", "✦ Run this in Antigravity?"), `${info.title.slice(0, 120)} · ${fromEn(`נשארו ${capText(ask.left)} להיום`, `${capText(ask.left)} left today`)}`, { ask: { requestId: ask.requestId, question: info.title, until: ask.until } });
    return { ask, answer, cancel: () => done("deny") };
  }

  /**
   * The answer to a message ask (same verification as {@link answerRun}: the caller passes the verified sender).
   *
   * @returns Whether such an ask was open (it is used up either way).
   */
  async answerMessage(requestId: string, decision: "allow" | "deny", by: string): Promise<boolean> {
    const m = this.messageAsks.get(requestId);
    if (!m || !by) return false;
    if (m.ask.until <= this.now()) {
      m.done("timeout");
      return false;
    }
    if (decision === "allow") {
      await this.current();
      // The limit may have been reached since it was asked.
      if (this.today().used >= this.s.dailyCap) {
        m.done("deny");
        return true;
      }
      this.today().used++;
      await this.save();
    }
    m.done(decision);
    return true;
  }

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
  async answerRun(requestId: string, decision: "allow" | "deny" | "skip" | "clear", by: string): Promise<InboxTaskView | undefined> {
    await this.current();
    this.expireAsks();
    const t = this.saved.tasks.find((x) => x.runAsk?.requestId === requestId);
    if (!t || !by) return undefined;
    const next = t.runAsk?.next;
    delete t.runAsk;
    // "Not now", "Skip" or "Clear": it does not start by itself afterwards either.
    if (decision !== "allow" && t.runBy === "antigravity") t.unqueued = true;
    if (next && decision !== "allow") {
      if (decision === "clear") {
        t.note = "The queue was cleared; press Run when you want it.";
        this.clearQueue(undefined, t.runBy === "local" ? "local" : "antigravity");
      } else {
        t.note = "Skipped for now; press Run when you want it.";
        // The one after it gets its own ask ("asks again").
        await this.askNext(next.done, t.runBy === "local" ? "local" : "antigravity");
      }
      await this.save();
      return t;
    }
    if (decision !== "allow") {
      t.note = "Not now.";
      await this.save();
      return t;
    }
    if (t.runBy !== "local") return this.run(t.id, { approvedBy: by });
    if (this.projectGone()) throw fail(DRIVE_NOTE, 507);
    const handed = await this.handToLocal(t);
    if (!handed) throw fail("This task changed just now and was not started; look at it and press Run again.", 409);
    return handed;
  }

  /**
   * Runs an Antigravity task, only from the user's own action: a press of Run on this computer, or a "Run" answer to
   * the PC's ask (see {@link answerRun}); one at a time, within the daily cap and the quota (a game or a busy PC doesn't hold it back: it runs in the cloud).
   * Returns at once; the run goes on in the background.
   *
   * @param id - The task.
   * @param how - `here`: the press came from this computer itself; `approvedBy`: the verified device that answered the ask.
   */
  async run(id: string, how: { here: boolean } | { approvedBy: string; byItself?: boolean }): Promise<InboxTaskView> {
    await this.current();
    const t = this.find(id);
    // Google's terms for a personal plan: every message to Antigravity comes from the user's own press.
    if ("here" in how ? !how.here : !how.approvedBy) throw fail("On the phone, Run answers the PC's ask: tap Run on its card.", 403);
    if (t.status === "held") throw fail(HELD_FIRST, 409);
    if (t.status !== "running" && this.projectGone()) throw fail(DRIVE_NOTE, 507);
    const byItself = "approvedBy" in how && how.byItself === true;
    // The user's own Run lifts "taken out of the queue"; the line's and the automatic start never do.
    if (!byItself && !("approvedBy" in how && how.approvedBy === "queue")) {
      this.byHand.add(id);
      delete t.unqueued;
    }
    if (t.runBy === "antigravity" && t.status !== "running" && (await this.spaceHold(t))) throw fail(t.note ?? LOW_SPACE_NOTE, 507);
    if (t.runBy === "claude") return this.startClaude(t);
    // A second press on a task that is already starting or running (a hub card and the phone's ask both tapped): nothing more to start.
    if (this.active?.id === id && (t.status === "running" || this.active.claiming)) {
      delete t.runAsk;
      return t;
    }
    // Another task is running: Run does not start or queue anything silently (a double tap must not start two). The
    // page says so and offers "Add to queue" (queueAdd).
    if (this.active && this.active.id !== id && !this.lines.has(id)) throw fail(BUSY_RUN_TEXT.he, 409);
    const no = this.cannotRun(t);
    if (no) throw fail(no.msg, no.code);
    // A run that just failed quickly is not started again at once from the phone, the hub or the connector (each start
    // is an agy process and a worktree on the PC); a press on the PC itself and the user's own queue tap still start it.
    if ("approvedBy" in how && how.approvedBy !== "queue") {
      const wait = agyRestartWait(this.lastAgyEnd, this.now(), this.s.agyRestartGapSec);
      if (wait > 0) {
        const sec = Math.ceil(wait / 1000);
        throw fail(`הריצה הקודמת נכשלה מהר; אפשר להריץ שוב בעוד ${sec} שניות. / The last run failed quickly; run again in ${sec} s.`, 429);
      }
    }
    // Drop the ask for good and show the task as started at once (the hub and the phone follow every save): the fetch
    // below can take a while, and until then the hub page would still list the task as "waiting for Run" and offer
    // Run (and the phone's "Run this?" ask) a second time.
    const before = { status: t.status, note: t.note };
    delete t.runAsk;
    // The slot is taken: an old "Next in line - Start?" ask of another task is void (it must not start a second run).
    for (const o of this.saved.tasks) if (o.id !== id && o.runAsk?.next && o.runBy === "antigravity") delete o.runAsk;
    // The task holds the one run slot from now on (another press queues behind it, as for a running task).
    let end!: () => void;
    const active: Active = { id, ...("approvedBy" in how && how.approvedBy === "queue" ? { quiet: true } : {}), done: new Promise<void>((r) => (end = r)), end: () => end(), claiming: true };
    this.active = active;
    const claimed = await this.claim(t, "antigravity", t.startedAt, () => {
      if (byItself) t.byItself = true;
      else delete t.byItself;
      t.status = "running";
      t.note = "Starting…";
    });
    delete active.claiming;
    if (!claimed) {
      this.active = undefined;
      end();
      await this.save();
      throw fail("This task changed just now and was not started; look at it and press Run again.", 409);
    }
    await this.save();
    try {
      return await this.begin(t, active, end);
    } catch (e) {
      this.active = undefined;
      end();
      // It did not start: back to waiting, so it can be run again (with the reason as its note).
      t.status = before.status;
      if (before.note) t.note = before.note;
      else delete t.note;
      await this.save();
      // The drive filled while the work folder was made: clean, so the next press (or the line) finds room.
      if (NO_SPACE.test((e as Error).message)) await this.cleanForSpace(true);
      throw e;
    }
  }

  /** The start of {@link run}: the worktree, the counters and the background work. */
  private async begin(t: InboxTaskView, active: Active, end: () => void): Promise<InboxTaskView> {
    const now = this.now();
    const today = this.today();
    // No "PC is busy" gate here: Antigravity works in Google's cloud, and the PC only fetches and writes a git
    // worktree, so a game, an open editor or a busy card doesn't hold it back (Roee, 2026-11-20). The busy rules
    // still hold back work that runs on this PC itself (the local model, self-work).
    const repo = this.repo();
    // Start from the newest base on GitHub (fetch only reads).
    await fetchRepairing(this.d.git, repo, ["fetch", "--quiet", "--no-tags", "origin"], repairLog);
    const taskBase = await taskBaseRef(this.d.git, repo, t.base);
    // A partial attempt's pushed branch is where this one continues from.
    const resume = await this.resumeRef(repo, t);
    const base = resume ?? taskBase;
    const attempt = (t.decisions?.length || t.startedAt) ? (Number(/-r(\d+)$/.exec(t.branch.replace(/-partial$/, ""))?.[1] ?? 1) + 1) : 1;
    const branch = `${branchFor(t, "antigravity")}${attempt > 1 ? `-r${attempt}` : ""}`;
    if (!validBranchName(branch)) throw fail("Bad branch name.", 400);
    const wt = await this.taskWorktree(repo, t, `agy-${t.id}-${attempt}`.slice(0, 60), branch, base);
    // The load on the PC, measurable from main.log: agy processes running with this one (chats included).
    console.info(agyStartLine({ task: t.id, running: runningAgents("agy") + 1, attempt }));
    const baseSha = await runBaseCommit(this.gitStrict, repo, base, taskBase).catch(() => wt.base);
    t.baseSha = baseSha;
    Object.assign(t, { status: "running" as InboxStatus, branch: wt.branch, startedAt: now, plan: [], steps: 0, decisions: [], checks: [], files: [], pushed: false, resultWritten: false });
    delete t.endedAt;
    delete t.watchLog;
    delete t.review;
    delete t.retryByItself;
    if (resume) t.note = `Continuing from the partial branch ${resume.replace(/^refs\/(heads|remotes\/origin)\//, "")}.`;
    else delete t.note;
    delete t.summary;
    delete t.headSha;
    delete t.diff;
    today.used++;
    await this.save();
    if (!active.quiet) this.d.notify(fromEn("✦ Antigravity התחיל", "✦ Antigravity started"), `${t.id}: ${t.title}`, { path: `#/task-inbox/${t.id}`, ref: progressRef(t.id), phone: true, category: "bigTasks" });
    void this.work(t, active, wt.path, baseSha, repo).catch(async (e: unknown) => {
      // A run that threw before its finish (a failed package install, a git error) still ends: the task is marked
      // failed and the inbox is left not busy (r-20261219-83: "busy" with nothing running blocked the queue).
      t.note = `The run could not finish: ${((e as Error).message || String(e)).slice(0, 200)}`;
      this.pool.keep(wt.path);
      Object.assign(t, { status: "failed" as InboxStatus, endedAt: this.now() });
      await this.save().catch(() => undefined);
    }).finally(async () => {
      this.active = undefined;
      this.lastAgyEnd = { startedAt: now, endedAt: this.now(), status: t.status };
      // The next task of the line is asked about or started by the user's own queue tap (the ask is made before `idle` resolves).
      await this.slotFreed(t).catch(() => undefined);
      end();
    });
    return t;
  }

  /** The run itself: one prompt, the policy on each step, then KesherAI's own checks, commit and push. */
  private async work(t: InboxTaskView, a: Active, worktree: string, base: string, repo: string): Promise<void> {
    const s = this.s;
    // Packages for the checks (the project's own lockfile, from the store; no new ones).
    await this.installDeps(worktree);
    const ctx = { worktree, allowedPaths: t.allowedPaths, forbiddenPaths: t.forbiddenPaths, commands: s.commands, ...(t.kind === "research" ? { research: true } : {}) };
    const toolIds = new Set<string>();
    let text = "";
    let modelText = ""; // what the current model said: cleared when the run moves to the next model
    const outOfQuota = new Set<ModelFamily>(); // the families that reported it themselves in this run
    let error = "";
    let stop = "";
    const progress = this.d.progress;
    const ticker = progress ? new ProgressTicker(() => ({ t, past: this.saved.tasks }), progress, () => this.now(), this.tickers) : undefined;
    // The run guard (agent-watch.ts): stall, repeat, request budget and safety ceiling stop the run by cancelling the
    // turn; a rescue hint is sent as the next prompt (an ACP turn cannot take a message while it runs).
    const prompt0 = this.promptFor(t, t.branch);
    const trainOk = this.s.opencode?.freeTrainingOk !== false && safeForTrainingProvider({ ...t, size: taskSize(t) }).ok && scanDiff(prompt0.split("\n").map((l) => `+${l}`).join("\n"), this.d.me).length === 0;
    const guardStop = new AbortController();
    const { guard, end: endGuard } = this.startGuard(t, worktree, {
      stop: (r) => {
        a.why ??= r;
        void a.agent?.cancel().catch(() => undefined);
      },
      inject: () => async (hint) => {
        a.hint = hint;
        await a.agent?.cancel().catch(() => undefined);
      },
      canTrain: trainOk,
      signal: guardStop.signal,
    });
    const handlers: AcpHandlers = {
      update: (u) => {
        if (u.kind === "plan") t.plan = u.entries.slice(0, 40).map((e) => ({ content: e.content.slice(0, 200), status: e.status }));
        else if (u.kind === "tool") {
          if (!toolIds.has(u.id)) guard.step({ tool: u.toolKind ?? "tool", args: u.title ?? u.id });
          toolIds.add(u.id);
          t.steps = toolIds.size;
        } else if (u.kind === "text") {
          text = (text + u.text).slice(-6000);
          modelText = (modelText + u.text).slice(-6000);
        }
        if (u.kind !== "text") ticker?.tick();
        void this.save();
      },
      permission: (p) => this.permission(t, a, p, ctx),
    };
    try {
      const agent = await this.d.startAgent(worktree, handlers);
      a.agent = agent;
      await agent.newSession(worktree);
      ticker?.start();
      await agent.setMode("accept-edits").catch(() => false);
      this.keepModels(agent);
      // The task's model (frontmatter or the picker), else the inbox's, else the default for its kind; on a quota or
      // unavailable answer the next one of the chain (Opus → Sonnet → Flash). Only models the plan lists.
      const pin = pinnedModel(t);
      const chain = modelChain(agent.models, t.model || s.model, defaultFamilyFor(t), !!pin);
      if (pin && !chain.length) throw new Error(pinnedReason(pin, "Antigravity לא מציע אותו", "Antigravity does not offer it"));
      const tried: string[] = [];
      let at = 0;
      // Skip models whose quota is known to be spent (from an earlier task today): start on the next one at once.
      const spent = (i: number) => {
        const f = chain[i] ? familyOf(chain[i]!.name) : undefined;
        return f !== undefined && (this.saved.familyUntil?.[f] ?? 0) > this.now();
      };
      // A model the user picked for this task is tried even when the inbox guessed its family out (26.11: a wrong
      // "quota spent" guess sent every run to Gemini Flash while Claude had 70% left); a real quota answer still
      // moves on to the next one.
      const picked = !!t.model && !!chain[0] && matchModel(agent.models, t.model)?.id === chain[0].id;
      const sure = (i: number) => {
        const f = chain[i] ? familyOf(chain[i]!.name) : undefined;
        return f !== undefined && !!this.saved.familySure?.[f];
      };
      while (at + 1 < chain.length && spent(at) && !(picked && at === 0 && !sure(0))) {
        tried.push(`${chain[at]!.name} (quota)`);
        at++;
      }
      const use = async (): Promise<void> => {
        const m = chain[at];
        if (m) await agent.setModel(m.id).catch(() => undefined);
        if (pin && agent.model !== m!.id) throw new Error(pinnedReason(pin, "לא הצלחנו להעביר את Antigravity אליו", "Antigravity did not switch to it"));
        t.modelUsed = agent.models.find((x) => x.id === agent.model)?.name ?? (agent.model || undefined);
        void this.save();
      };
      await use();
      while (a.why !== "stop") {
        try {
          const before = text.length;
          stop = await agent.prompt(this.promptFor(t, t.branch));
          // agy answers a spent quota as plain text ("⚠ Individual quota reached … Resets in 4h32m") and ends the turn,
          // not as an error: treat that answer like the quota error, so the next model of the chain gets the task.
          const said = text.slice(before);
          if (!a.why && stop === "end_turn" && said.length < 600 && isQuotaError(said)) throw new Error(said.trim());
          break;
        } catch (e) {
          const msg = (e as Error).message || String(e);
          // The turn was cancelled to send a rescue hint: not a failure.
          if (a.hint && !a.why) break;
          if (a.why || at + 1 >= chain.length || !isModelUnavailable(msg)) throw e;
          tried.push(`${t.modelUsed ?? chain[at]!.name} (${isQuotaError(msg) ? "quota" : "unavailable"})`);
          const fam = chain[at] ? familyOf(chain[at]!.name) : undefined;
          if (fam && isQuotaError(msg)) {
            outOfQuota.add(fam);
            // Opus and Sonnet share Antigravity's "Claude and GPT models" quota: one spent means both are.
            const until = quotaUntil(msg, this.now()).until;
            this.saved.familyUntil = { ...this.saved.familyUntil, ...(fam === "flash" ? { flash: until } : { opus: until, sonnet: until }) };
          }
          at++;
          modelText = "";
          await use();
          t.modelFallback = `${tried.join(" → ")} → ${t.modelUsed ?? chain[at]!.name}`;
        }
      }
      // A rescue hint: the cancelled turn is followed by one that carries it (once per run).
      while (a.hint && !a.why) {
        const hint = a.hint;
        delete a.hint;
        const own = a.hintFrom === "owner";
        delete a.hintFrom;
        stop = await agent.prompt(own ? hint : `A colleague suggests: ${hint}\n\nContinue the task with that in mind.`);
      }
      // A turn that ends "cancelled" without KesherAI or the owner cancelling it usually followed a refused step: prompt the
      // same session again (at most twice), naming that step; the refusal itself stays.
      for (let again = 0; again < 2 && stop === "cancelled" && !a.why && !a.hint; again++) {
        const r = a.refused;
        const named = r ? `Your step \`${r.what}\` was refused${r.rule ? ` (rule: ${r.rule})` : ""}. ` : "";
        stop = await agent.prompt(`${named}Do not retry it. Use another allowed way and continue the task.`);
      }
      // A research agent sometimes gives up after one refused step and writes nothing: ask once more, in the same
      // session, for the report with what it has (two deep-research runs ended this way).
      const report = t.kind === "research" ? t.allowedPaths[0] : undefined;
      if (report && !a.why && stop === "end_turn" && !existsSync(join(worktree, report))) {
        stop = await agent.prompt(researchNudge(report));
      }
      // A code task that ends having changed nothing gets the same one more chance (same session).
      if (!report && !a.why && stop === "end_turn" && !(await worktreeChanged(this.d.git, worktree))) {
        stop = await agent.prompt(codeNudge());
      }
    } catch (e) {
      error = (e as Error).message || String(e);
    } finally {
      endGuard();
      guardStop.abort();
      ticker?.stop();
      a.agent?.close();
    }
    t.summary = text.trim().slice(-2000) || undefined;
    // Antigravity also says its quota in its answer text, not as an error (26.11: "⚠ Individual quota reached. Please
    // upgrade your subscription … Resets in 1h19m10s." — the run then counted as "changed no files" and failed).
    const said = /^⚠[^\n]*(quota|limit)[^\n]*$/im.exec(modelText)?.[0];
    const quota = error && isQuotaError(error) ? quotaUntil(error, this.now()) : said ? quotaUntil(said, this.now()) : undefined;
    if (quota && said && !error) {
      // Only that model group is out (Claude and GPT share one quota, Gemini another), until the time it gave.
      const fam = t.modelUsed ? familyOf(t.modelUsed) ?? (/gemini/i.test(t.modelUsed) ? "flash" : undefined) : undefined;
      const fams: ModelFamily[] = fam === "flash" ? ["flash"] : ["opus", "sonnet"];
      for (const f of fams) {
        this.saved.familyUntil = { ...this.saved.familyUntil, [f]: quota.until };
        this.saved.familySure = { ...this.saved.familySure, [f]: !quota.estimated };
      }
    } else if (quota) this.saved.quota = { ...quota, taskId: t.id };
    const ok = !error && stop === "end_turn" && !a.why;
    // A model that finished the work has quota, also where its family was marked along with the one that ran out.
    const worked = t.modelUsed ? familyOf(t.modelUsed) : undefined;
    if (ok && !quota && worked && outOfQuota.size && !outOfQuota.has(worked)) {
      delete this.saved.familyUntil?.[worked];
      delete this.saved.familySure?.[worked];
    }
    const why = quota ? `Antigravity's quota ran out.${pinnedModel(t) ? ` ${pinnedReason(t.model!, "מחכים לו", "it waits for it")}` : ""}` : a.why === "stop" ? USER_STOP : a.why ? this.stopText(t, a.why) : error ? `The agent failed: ${error.slice(0, 300)}` : stop === "cancelled" && a.refused ? `The agent ended with cancelled after a refused step: ${a.refused.what}${a.refused.rule ? ` (rule: ${a.refused.rule})` : ""}.` : stop !== "end_turn" ? `The agent ended with ${stop || "no answer"}.` : "";
    await this.finish(t, worktree, base, repo, ok, why, quota ? "deferred-quota" : undefined);
  }

  /** Keeps the models the agent listed (for the pickers) and logs what its session sent, to see a new agy's shape. */
  private keepModels(agent: AcpAgent): void {
    if (!agent.models.length) {
      console.info(`[task-inbox] Antigravity's session lists no models (keys: ${agent.sessionKeys.join(", ") || "none"}).`);
      return;
    }
    // Kept as a union (26.11: one session listed 3 models, so GPT-OSS and the Gemini 4 variants vanished from the
    // picker and a pick of them was refused): this session's models first, then earlier ones it did not list.
    const now = agent.models.map((m) => ({ id: m.id, name: m.name, available: m.available }));
    const list = [...now, ...(this.saved.models ?? []).filter((o) => !now.some((m) => m.id === o.id))].slice(0, 40);
    if (JSON.stringify(list) !== JSON.stringify(this.saved.models)) {
      console.info(`[task-inbox] Antigravity models (${agent.models[0]!.via}): ${list.map((m) => `${m.name}${m.available ? "" : " [unavailable]"}`).join("; ")}`);
    }
    this.saved.models = list;
    this.saved.modelsAt = this.now();
  }

  /** The names of the models the pickers offer (see {@link InboxState.models}), for the hub page. */
  modelNames(): string[] {
    return pickableModels(this.saved.models).map((m) => m.name);
  }

  /**
   * Sets a task's place weight in the dispatcher's order ("move to the top" = high) and puts the order right again.
   *
   * @param id - The task.
   * @param priority - `high`, `low` or `normal` (normal removes the weight).
   */
  async setPriority(id: string, priority: "high" | "normal" | "low"): Promise<InboxTaskView> {
    await this.current();
    const t = this.find(id);
    if (priority === "normal") delete t.priority;
    else t.priority = priority;
    await this.save();
    if (this.dc.on) await this.refreshOrder().catch(() => undefined);
    return t;
  }

  /**
   * Takes a skipped task back to waiting (the task chat's Undo of a skip). Only a task that was skipped, not one that
   * ended some other way.
   *
   * @param id - The task.
   */
  async unskip(id: string): Promise<InboxTaskView> {
    await this.current();
    const t = this.find(id);
    if (t.status !== "skipped") throw fail("It is not skipped.", 409);
    // Skipped while held: it comes back held (only Release lets it start).
    t.status = t.held ? "held" : "waiting";
    delete t.endedAt;
    delete t.note;
    if (t.held) t.note = HELD_NOTE;
    t.resultWritten = false;
    await this.save();
    return t;
  }

  /**
   * Works out every task's sensitivity again (the chat card's "Check again"; useful after the word list changed). Only
   * the stored label changes: no task is moved or restarted.
   *
   * @returns How many tasks changed, and the totals now.
   */
  async recheckSensitivity(): Promise<{ changed: number; sensitive: number; clean: number }> {
    await this.current();
    let changed = 0;
    for (const t of this.saved.tasks) if (this.refreshSensitivity(t)) changed++;
    if (changed) await this.save();
    const sensitive = this.saved.tasks.filter((t) => t.sensitivity?.level === "sensitive").length;
    return { changed, sensitive, clean: this.saved.tasks.length - sensitive };
  }

  /**
   * Sets a task's category by hand (kept: the guess never overrides it) and puts the order right again.
   *
   * @param id - The task.
   * @param category - A category id, or "" to go back to the guess from its words.
   */
  async setCategory(id: string, category: string): Promise<InboxTaskView> {
    await this.current();
    const t = this.find(id);
    if (category === "") {
      delete t.categoryManual;
      t.category = classifyCategory(t);
    } else if (isTaskCategory(category)) {
      t.category = category;
      t.categoryManual = true;
    } else throw new Error("Unknown category");
    await this.save();
    if (this.dc.on) await this.refreshOrder().catch(() => undefined);
    return t;
  }

  /**
   * The owner changes which files a code task may change. Only between runs (never one that is going, so a run is
   * never widened), and only inside the allowed paths of the settings; the forbidden paths stay as they are.
   *
   * @param id - The task.
   * @param paths - 1 to 20 plain relative paths or globs.
   */
  async setAllowedPaths(id: string, paths: unknown): Promise<InboxTaskView> {
    await this.current();
    const t = this.find(id);
    const fail = (message: string, statusCode: number) => Object.assign(new Error(message), { statusCode });
    const going = this.active?.id === id || this.claudeStop?.id === id || this.opencodeStop?.id === id || this.geminiCodeStop?.id === id || this.ghostcliActive.has(id) || this.codexRuns.has(id);
    if (going || !["waiting", "queued", "failed", "partial", "deferred-quota", "held"].includes(t.status)) throw fail("The paths can be changed only between runs.", 409);
    if (t.kind === "research" || t.kind === "design") throw fail("The paths of a research or design task are fixed.", 400);
    const own = Array.isArray(paths) ? [...new Set(paths.map((p) => String(p).trim()).filter(Boolean))] : [];
    if (!own.length || own.length > 20) throw fail("Give 1 to 20 paths.", 400);
    const allowed = this.s.allowedPaths;
    if (own.some((p) => !validCodePath(p) || !matchesAny(p.replace(/\*+/g, "x"), allowed))) throw fail("A path is not a plain relative path inside the allowed paths.", 400);
    const parsed = parseTaskFile(taskFileText({ ...t, allowedPaths: own }), t.id, this.s);
    if ("error" in parsed) throw fail(parsed.error, 400);
    t.allowedPaths = own;
    this.refreshSensitivity(t);
    await this.save();
    if (t.from !== "hub") this.mirror([[`tasks/${t.id}.md`, taskFileText(t)]], `inbox: ${t.id} allowed paths`, "the task");
    return t;
  }

  /**
   * "Only this executor" (Roee, 28.11): on, the quota failover never moves the task (the user chose to wait for its
   * executor); off, the executor is a preference and the task moves when it has no quota. Off also lets the next
   * failover pass look at it at once.
   *
   * @param id - The task.
   * @param on - Whether the task stays with its executor.
   */
  async setOnlyThis(id: string, on: boolean): Promise<InboxTaskView> {
    await this.current();
    const t = this.find(id);
    if (on) t.onlyThis = true;
    else delete t.onlyThis;
    await this.save();
    if (!on) await this.quotaFailover().catch(() => undefined);
    return t;
  }

  /**
   * Picks the model a task runs on ("Who does it" → model, on the PC, the phone or the hub page). Empty: the default
   * for its kind. Only a model Antigravity lists as available (or a known name before it was asked once).
   *
   * @param id - The task (waiting, queued or ended; a running task keeps its model).
   * @param model - A model's name or id from {@link InboxState.models}, or "" for the default.
   * @returns The task.
   */
  async setModel(id: string, model: string): Promise<InboxTaskView> {
    await this.current();
    const t = this.find(id);
    if (t.status === "running" || t.status === "needs-approval") throw fail("The task is running; its model cannot change now.", 409);
    const want = model.trim();
    if (!want) delete t.model;
    else if (t.runBy === "codex") {
      // `<model>`, `<model>@<effort>` or `@<effort>` (codexRunChoice): e.g. gpt-6.3-astra@high for one large task.
      const m = /^([^@]*)(?:@(low|medium|high))?$/.exec(want);
      if (!m || (m[1] && !isCodexModel(m[1]))) throw fail("A Codex model is a model id, optionally with @low, @medium or @high (e.g. gpt-6.3-astra@high).", 400);
      t.model = want;
    } else if (t.runBy === "opencode" || t.runBy === "ghostcli") {
      const m = this.opencodeModelChoice(t, await this.relayName(t, want));
      if (m) t.model = m;
      else delete t.model;
    }
    else {
      const m = pickableModels(this.saved.models).find((x) => x.id === want || x.name === want);
      if (!m) throw fail("Antigravity does not offer that model.", 400);
      t.model = m.name;
    }
    await this.save();
    return t;
  }

  /**
   * A typed GhostCLI model name as its full id (`claude-opus-5-6` without the `ghostcli/` prefix).
   *
   * @param t - The task the model is for.
   * @param want - What was typed.
   * @returns The full id, or the name as typed when it is not a GhostCLI model.
   * @throws 400 for a GhostCLI task and a name GhostCLI does not list; the message names what it lists.
   */
  private async relayName(t: InboxTaskView, want: string): Promise<string> {
    if (want === RELAY_PIN || relayProviderOf(want) || want.startsWith(`${OPENCODE_PROVIDER}/`) || freeProviderOf(want)) return want;
    const conn = this.d.coder?.free?.ghostcli;
    const listed = conn?.ready() ? (await this.connModels("ghostcli", conn)).filter((m) => relayProviderOf(m)) : [];
    const found = matchRelayModel(want, listed);
    if (found) return found;
    if (t.runBy !== "ghostcli" || !listed.length) return want;
    throw fail(`GhostCLI has no such model. It lists: ${listed.map((m) => m.slice("ghostcli/".length)).join(", ")}`.slice(0, 300), 400);
  }

  /**
   * Checks a model picked for a task run by the coding agent (OpenCode Go and the free services, or GhostCLI). GhostCLI's
   * models (or the old `ghostcli/*` mark) only for a task that passes the relay's content check: an OpenCode task given
   * one becomes a GhostCLI task (another service, its own counters). Else a model the task inbox may use on OpenCode Go
   * (the plan's models and the free services' free ones).
   *
   * @param t - The task (an OpenCode or GhostCLI one).
   * @param want - The model id, or {@link RELAY_PIN}.
   * @returns The model to keep on the task (undefined: GhostCLI's own order).
   * @throws 409 when the task may not go to the relay, 400 for a model its executor does not offer.
   */
  private opencodeModelChoice(t: InboxTaskView, want: string): string | undefined {
    if (want === RELAY_PIN || relayProviderOf(want)) {
      const safe = safeForRelay(t);
      if (!safe.ok) throw fail(`Not for GhostCLI: ${safe.why}`, 409);
      if (t.runBy !== "ghostcli") {
        t.runBy = "ghostcli";
        if (t.executor === "opencode") t.executor = "ghostcli";
        t.branch = branchFor(t, "ghostcli");
        void this.pumpGhostcli().catch(() => undefined);
      }
      return want === RELAY_PIN ? undefined : want;
    }
    if (t.runBy === "ghostcli") throw fail("GhostCLI does not offer that model.", 400);
    const known = want.startsWith(`${OPENCODE_PROVIDER}/`) || !!freeProviderOf(want);
    if (!known || !inboxModelAllowed(want, this.oc.freeTrainingOk !== false && safeForTrainingProvider({ ...t, size: taskSize(t) }).ok)) throw fail("OpenCode Go does not offer that model.", 400);
    return want;
  }

  /**
   * Whether an executor offers a task's picked model (so a reassigned task does not keep a model the new one has not:
   * 27.11, a task moved from Antigravity to OpenCode kept "GPT-OSS 120B (Medium)" and ran with it).
   *
   * @param to - The executor.
   * @param model - The task's model.
   */
  private offersModel(to: InboxTaskView["runBy"], model: string): boolean {
    if (to === "antigravity") return pickableModels(this.saved.models).some((x) => x.id === model || x.name === model);
    if (to === "ghostcli") return !!relayProviderOf(model);
    if (to === "opencode") return model.startsWith(`${OPENCODE_PROVIDER}/`) || !!freeProviderOf(model);
    return false;
  }

  /** One permission request: the policy decides, or the user does (the task waits; denied after 30 minutes). */
  private async permission(t: InboxTaskView, a: Active, p: AcpPermission, ctx: Parameters<typeof decideStep>[1]): Promise<string | undefined> {
    const base = decideStep(p, ctx);
    // The owner's remembered tiers only decide a step the policy is unsure about; its hard rules stay as they are.
    const ruleKey = base.verdict === "ask" ? stepRuleKey(p, ctx) : undefined;
    let v = applyStepRules(base, ruleKey, this.saved.stepRules);
    // The command the owner put in with Edit was checked when they wrote it; it is checked again here (with this step's
    // own cwd and paths), and only a step the policy is unsure about becomes allowed by it: a hard rule still denies.
    if (a.edited && isEditedStep(p, a.edited)) {
      delete a.edited;
      if (v.verdict === "ask") v = { verdict: "allow", rule: "edited by you", what: v.what };
    }
    const rec = { at: this.now(), verdict: v.verdict, what: v.what, rule: v.rule, tier: tierOfVerdict(v.verdict) } as NonNullable<InboxTaskView["decisions"]>[number];
    const full = (t.decisions?.length ?? 0) >= 60; // a full log no longer counts up (gate.rs does the same)
    t.decisions = [...(t.decisions ?? []), rec].slice(-60);
    if (v.verdict !== "ask") {
      if (v.verdict !== "allow") a.refused = { what: v.what, rule: v.rule };
      void this.save();
      return optionFor(p, v.verdict === "allow" ? "allow" : "deny");
    }
    // One approval per task (the Run press): an unsure step is refused, not asked, unless the user wants step asks.
    if (a.why || !this.s.askSteps) {
      a.refused = { what: v.what, rule: v.rule };
      rec.answer = "deny";
      void this.save();
      return optionFor(p, "deny");
    }
    const ms = this.d.approvalMs ?? 30 * 60_000;
    const pending: InboxApprovalAsk = { requestId: `${t.id}-${t.decisions.length}${full ? `-${randomBytes(8).toString("hex")}` : ""}`, what: v.what, ...(p.title ? { why: p.title.slice(0, 300) } : {}), where: t.branch, rule: v.rule, until: this.now() + ms, ...(ruleKey ? { ruleKey } : {}), ...(stepCommandOf(p) ? { editable: true } : {}) };
    t.pending = pending;
    a.asked = { ctx, rec, what: v.what };
    t.status = "needs-approval";
    await this.save();
    // One wording for the phone and the watch (shared agent-board.ts): the task, then why it waits for the person.
    const note = attentionNote(t, hebrewOr(true));
    this.d.notify(note ? `🔔 ${note.title}` : fromEn("🔔 Antigravity שואל", "🔔 Antigravity asks"), note ? note.body : `${t.id}: ${v.what}`, { path: `#/task-inbox/${t.id}`, kind: "run-approval", phone: true, category: "approvals" });
    const answer = await new Promise<"allow" | "deny" | "timeout">((resolve) => {
      const timer = setTimeout(() => resolve("timeout"), ms);
      a.answer = (d) => {
        clearTimeout(timer);
        resolve(d);
      };
    });
    a.answer = undefined;
    a.asked = undefined;
    rec.answer = answer;
    delete t.pending;
    if (t.status === "needs-approval") t.status = "running";
    await this.save();
    return optionFor(p, answer === "allow" ? "allow" : "deny");
  }

  /**
   * The user's answer to an asked step.
   *
   * @param id - The task.
   * @param requestId - From its `pending`.
   * @param decision - Allow once or deny; `allow-always` / `deny-always` also remember the step's kind (Always-allow or
   *   Blocked tier, see step-tiers.ts) when it has one.
   */
  async answer(id: string, requestId: string, decision: "allow" | "deny" | "allow-always" | "deny-always"): Promise<boolean> {
    await this.current();
    const t = this.find(id);
    if (!this.active || this.active.id !== id || t.pending?.requestId !== requestId || !this.active.answer) return false;
    const key = t.pending.ruleKey;
    if (key && (decision === "allow-always" || decision === "deny-always")) {
      this.saved.stepRules = withStepRule(this.saved.stepRules, { key, tier: decision === "allow-always" ? "always" : "blocked", at: this.now() });
    }
    this.active.answer(decision === "allow" || decision === "allow-always" ? "allow" : "deny");
    return true;
  }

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
  async editStep(id: string, requestId: string, raw: unknown): Promise<{ ok: true } | { ok: false; code: number; error: string }> {
    await this.current();
    const t = this.find(id);
    const a = this.active;
    if (!a || a.id !== id || t.pending?.requestId !== requestId || !a.answer || !a.asked) return { ok: false, code: 410, error: "That step is no longer waiting." };
    if (!t.pending.editable || !a.agent) return { ok: false, code: 400, error: "Only a command step can be edited." };
    const command = cleanStepEdit(raw);
    if (!command) return { ok: false, code: 400, error: `Write the command on one line, at most ${STEP_EDIT_MAX} characters.` };
    const v = checkStepEdit(command, a.asked.ctx, this.saved.stepRules);
    if (v.verdict === "deny") return { ok: false, code: 409, error: `Not allowed: ${v.rule}.` };
    a.asked.rec.edited = command;
    a.edited = command;
    a.hint = `The owner edited your last step before allowing it. Do not run \`${a.asked.what}\`. Run exactly this command instead, once: ${command}\n\nThen continue the task.`;
    a.hintFrom = "owner";
    a.answer("deny");
    // The turn is cancelled so the next one carries the edit (an ACP turn cannot take a message while it runs).
    void a.agent.cancel().catch(() => undefined);
    return { ok: true };
  }

  /** The owner's remembered tiers for kinds of steps. */
  async stepRules(): Promise<StepRule[]> {
    await this.current();
    return [...(this.saved.stepRules ?? [])];
  }

  /**
   * Takes a remembered tier back, so that kind of step is asked again.
   *
   * @param key - The rule's key.
   * @returns Whether there was such a rule.
   */
  async removeStepRule(key: string): Promise<boolean> {
    await this.current();
    const before = this.saved.stepRules?.length ?? 0;
    this.saved.stepRules = (this.saved.stepRules ?? []).filter((r) => r.key !== key);
    if (!this.saved.stepRules.length) delete this.saved.stepRules;
    if (before === (this.saved.stepRules?.length ?? 0)) return false;
    await this.save();
    return true;
  }

  /** Stops a running task: the agent's turn is cancelled, the work so far is kept as a `-partial` branch. */
  async stop(id: string): Promise<boolean> {
    await this.current();
    const task = this.saved.tasks.find((x) => x.id === id);
    // A user's stop is final for this attempt: the end of the run does not send it back to the queue (retryLater).
    if (task && (task.status === "running" || task.status === "needs-approval")) this.userStops.add(id);
    const cx = this.codexStops.get(id);
    if (cx) {
      cx.why = "stop";
      cx.ctl.abort();
      await this.codexRuns.get(id);
      return true;
    }
    const cl = this.claudeStop;
    if (cl?.id === id) {
      cl.why = "stop";
      cl.ctl.abort();
      await this.claudeRun;
      return true;
    }
    const oc = this.opencodeStop;
    if (oc?.id === id) {
      oc.why = "stop";
      oc.ctl.abort();
      await this.opencodeRun;
      return true;
    }
    const gm = this.geminiCodeStop;
    if (gm?.id === id) {
      gm.why = "stop";
      gm.ctl.abort();
      await this.geminiCodeRun;
      return true;
    }
    const gc = this.ghostcliStops.get(id);
    if (gc) {
      gc.why = "stop";
      gc.ctl.abort();
      await this.ghostcliRun;
      return true;
    }
    const a = this.active;
    if (a && a.id === id) {
      a.why = "stop";
      a.answer?.("deny");
      await a.agent?.cancel().catch(() => undefined);
      await a.done;
      return true;
    }
    if (task?.runBy === "gemini" && task.status === "running" && this.geminiStop) {
      this.geminiStop.abort();
      await this.geminiRun;
      return true;
    }
    return this.settleStale(task);
  }

  /**
   * A stop that found no process to stop. When the task still says "running" (or "needs approval") its process is gone
   * (a restart, a crash): it leaves that state, with the reason on the task and in its failure, instead of staying
   * "running" until something restarts it. A task the board runs (self-work) is not a process of this server: left alone.
   *
   * @param t - The task, when it exists.
   * @returns True when the task was settled; false when it was not running (nothing to stop).
   */
  private async settleStale(t: InboxTaskView | undefined): Promise<boolean> {
    if (!t || (t.status !== "running" && t.status !== "needs-approval") || t.runBy === "local") {
      if (t) this.userStops.delete(t.id);
      return false;
    }
    Object.assign(t, { status: "failed" as InboxStatus, endedAt: this.now(), note: "The task's process was gone (stale state), so it was marked ended after your stop; run it again when you want." });
    delete t.pending;
    delete t.runAsk;
    delete t.failure;
    this.lines.remove(t.id);
    this.log(t, "run-end", "warning", { requests: t.steps ?? 0 }, "stale state: stop found no process");
    this.rememberFail(t, "failed", this.now());
    this.userStops.delete(t.id);
    await this.save();
    return true;
  }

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
  async queueAdd(id: string, by: string): Promise<InboxTaskView> {
    await this.current();
    const t = this.find(id);
    if (!by) throw fail("Only your paired phone or this computer can queue a task.", 403);
    const held = t.unqueued;
    delete t.unqueued;
    // Free-Gemini research has no line: queueing it again only lets its own pump take it.
    if (held && t.runBy === "gemini") {
      delete t.note;
      await this.save();
      void this.pumpGemini().catch(() => undefined);
      return this.withPlace(t);
    }
    if ((t.runBy === "opencode" || t.runBy === "ghostcli" || t.runBy === "gemini-code" || t.runBy === "codex" || t.runBy === "claude") && (t.status === "waiting" || t.status === "deferred-quota" || t.status === "failed" || t.status === "partial")) {
      // OpenCode Go takes the first waiting task in the list: queuing one moves it to the front. A failed or partial
      // one goes back to waiting (a partial run continues from its pushed branch).
      if (t.status === "failed" || t.status === "partial") Object.assign(t, { status: "waiting", resultWritten: false });
      const i = this.saved.tasks.indexOf(t);
      if (i > 0) this.saved.tasks.unshift(...this.saved.tasks.splice(i, 1));
      // The dispatcher's order (D4) gives way to this tap.
      // Saved on the task, so a restart or an update does not forget it.
      t.queuedByUser = true;
      this.byHand.add(t.id);
      if (t.status === "deferred-quota") delete t.retryAt;
      if (t.runBy === "claude") delete t.runAsk;
      t.note = t.runBy === "ghostcli" ? "Next for GhostCLI." : t.runBy === "gemini-code" ? "Next for Gemini code." : t.runBy === "codex" ? "Next for Codex." : t.runBy === "claude" ? (this.claudeRun ? "Queued for Claude Code: it starts by itself when the task now running ends." : "Next for Claude Code.") : "Next for OpenCode Go.";
      await this.save();
      // Claude Code keeps its own line too (Roee 18.12): no "one task per Run" refusal; pumpClaude starts it when free.
      void (t.runBy === "ghostcli" ? this.pumpGhostcli() : t.runBy === "gemini-code" ? this.pumpGeminiCode() : t.runBy === "codex" ? this.pumpCodex() : t.runBy === "claude" ? this.pumpClaude() : this.pumpOpencode()).catch(() => undefined);
      return this.withPlace(t);
    }
    if (t.runBy !== "antigravity" && t.runBy !== "local") throw fail(t.runBy === "gemini" ? "Free-Gemini research runs by itself; no queue is needed." : t.runBy === "claude" ? "This Claude Code task cannot be queued now (it is running or finished)." : t.runBy === "opencode" ? "This OpenCode Go task cannot be queued now (it is running or finished)." : "Claude runs this task; it has no queue here.", 409);
    const no = this.cannotRun(t, true, true);
    if (no) throw fail(no.msg, no.code);
    const ex: QueueExecutor = t.runBy;
    delete t.runAsk;
    const place = this.lines.add(ex, id);
    t.note = `Queued (${place} in line): it starts when ${ex === "local" ? "the local model" : "the task now running"} is free.`;
    this.ensureQueueTimer();
    await this.save();
    await this.pump(ex, false, true);
    return this.withPlace(t);
  }

  /**
   * Takes a task out of its line (it waits for Run again).
   *
   * @param id - The task.
   * @returns The task.
   */
  async queueRemove(id: string): Promise<InboxTaskView> {
    await this.current();
    const t = this.find(id);
    const wasQueued = this.lines.remove(id);
    // Also an executor that takes waiting tasks by itself (no line): it must not start this one.
    const notStarted = t.status === "waiting" || t.status === "queued" || t.status === "deferred-quota";
    if (notStarted) {
      t.unqueued = true;
      delete t.queuedByUser;
      delete t.runAsk;
      // A local task already on the board: self-work must not take it from there either.
      if (t.runBy === "local" && t.boardId && t.boardState === "open") await this.d.board?.change("roee", [{ op: "edit", id: t.boardId, forKesher: false }]).catch(() => undefined);
    }
    if (notStarted || (wasQueued && t.note?.startsWith("Queued"))) t.note = "Taken out of the queue; add it again when you want it.";
    await this.save();
    return t;
  }

  /** The lines now: the task ids per executor, first in line first. */
  queues(): Record<QueueExecutor, string[]> {
    return { antigravity: this.lines.ids("antigravity"), local: this.lines.ids("local") };
  }

  /** Looks at the lines every 15 seconds while one has a task (a heavy job or a board item may free its slot). */
  private ensureQueueTimer(): void {
    if (this.queueTimer) return;
    this.queueTimer = setInterval(() => {
      if (this.lines.empty) {
        clearInterval(this.queueTimer);
        this.queueTimer = undefined;
        return;
      }
      void this.followBoard().then(() => this.pump()).catch(() => undefined);
    }, 15_000);
    this.queueTimer.unref?.();
  }

  /** Whether an executor's slot is free: Antigravity runs nothing, the local model has nothing open or claimed on the board. */
  private slotFree(ex: QueueExecutor): boolean {
    if (ex === "antigravity") return !this.active;
    // Self-work down: its board items wait for nobody, so they must not hold the line (found on the PC: 7 hours of nothing).
    if (this.d.selfWorkDown?.()) return true;
    return !this.saved.tasks.some((t) => t.runBy === "local" && t.status === "queued" && (t.boardState === "open" || t.boardState === "claimed"));
  }

  /** Whether a game or another heavy job holds this PC now (the self-work watchdog waits then). */
  async busyNow(): Promise<boolean> {
    // Outside the autonomous work hours nothing autonomous (self-work restarts, measurements) starts either.
    if (this.windowClosed()) return true;
    return !(await this.d.busy().catch(() => ({ free: true }) as InboxBusy)).free;
  }

  /** How many tasks wait for the local model (self-work takes them from the board). */
  async localQueuedCount(): Promise<number> {
    await this.current();
    return this.saved.tasks.filter((t) => t.runBy === "local" && t.status === "queued").length;
  }

  /**
   * Hands the tasks waiting for the local model to the next executor that is ready (OpenCode Go, then GhostCLI; their
   * own safety rules apply), with a note. Used by the self-work watchdog when self-work stays down. A task nobody may
   * take stays where it is.
   *
   * @param why - What went wrong, for the note.
   * @returns How many tasks moved.
   */
  async releaseLocalQueue(why: string): Promise<number> {
    await this.current();
    let moved = 0;
    for (const t of this.saved.tasks.filter((x) => x.runBy === "local" && x.status === "queued")) {
      const task = this.failoverTask(t);
      const rooms = this.failoverRooms(t);
      const to = (["opencode", "ghostcli", "gemini-code"] as const).find((x) => !failoverBlock(task, x, rooms[x]));
      if (!to) continue;
      t.note = `Self-work is down (${why.slice(0, 160)}).`;
      await this.handOff(t, to, []);
      moved++;
    }
    return moved;
  }

  /**
   * Moves the lines forward: for each executor whose slot is free, starts the first queued task, waits while a heavy
   * job runs, or asks "Next in line - Start?" after a task ended when the setting is on (see {@link queueStep}).
   *
   * Antigravity never starts from here by itself (Google's terms: only the user's own press): unless `tapped` (the
   * user's "Add to queue" tap on a free slot, which is their own start), its head is asked about, one ask at a time,
   * whatever the "ask before the next task" setting says.
   *
   * @param only - One executor, or both.
   * @param quiet - No notification for the ask (the caller sends one note for the freed slot).
   * @param tapped - The call is the user's own tap (queueAdd).
   */
  async pump(only?: QueueExecutor, quiet = false, tapped = false): Promise<{ started?: string; asked?: string }> {
    await this.load();
    await this.reread();
    if (this.dc.on) await this.refreshOrder().catch(() => undefined);
    const out: { started?: string; asked?: string } = {};
    // An update waits for a free moment: nothing new starts from the lines (the user's own tap still does).
    if (!tapped && this.d.draining?.()) {
      for (const ex of only ? [only] : QUEUE_EXECUTORS) {
        const head = this.saved.tasks.find((x) => x.id === (this.ordered(ex)[0] ?? this.lines.first(ex)));
        if (head) await this.drainNote(head);
      }
      return out;
    }
    for (const ex of only ? [only] : QUEUE_EXECUTORS) {
      // Outside the autonomous hours only the local model's line waits; the cloud lines run at any hour (Roee 11.12).
      if (!tapped && this.windowClosed(ex)) {
        const head = this.saved.tasks.find((x) => x.id === (this.ordered(ex)[0] ?? this.lines.first(ex)));
        if (head) await this.drainNote(head);
        continue;
      }
      for (;;) {
        const id = this.ordered(ex)[0] ?? this.lines.first(ex);
        if (!id) break;
        const t = this.saved.tasks.find((x) => x.id === id);
        if (!t || !RUNNABLE.has(t.status)) {
          this.lines.remove(id);
          continue;
        }
        const byItself = ex === "antigravity" && !tapped && this.startsByItself(t);
        const mustAsk = ex === "antigravity" && !tapped && !byItself;
        const step = queueStep({ queued: this.lines.size(ex), slotFree: this.slotFree(ex), heavy: this.heavyJob(), ask: !byItself && (mustAsk || this.s.askBeforeNext[ex]), afterEnd: mustAsk || this.pendingDone[ex] !== undefined });
        if (step.kind === "idle") break;
        if (step.kind === "wait") {
          const note = `Queued: waiting for ${step.job} to finish (a heavy job runs).`;
          if (t.note !== note) {
            t.note = note;
            await this.save();
          }
          break;
        }
        const done = this.pendingDone[ex];
        delete this.pendingDone[ex];
        if (step.kind === "ask") {
          // One ask at a time: while an Antigravity ask is open, the rest of the line waits for its answer.
          if (ex === "antigravity" && this.saved.tasks.some((x) => x.runBy === "antigravity" && x.runAsk)) {
            if (done !== undefined) this.pendingDone[ex] = done;
            break;
          }
          const asked = await this.askNext(done ?? "", ex, quiet);
          if (asked) out.asked = asked;
          break;
        }
        if (ex === "antigravity" && (await this.spaceHold(t))) break;
        // Taken out of the line while this pass was waiting.
        if (!this.lines.has(id)) continue;
        // Self-work's hand-off leaves the line only when it is written; a refused one stays in its place.
        if (ex !== "local") this.lines.remove(id);
        try {
          if (ex !== "local") await this.run(id, { approvedBy: "queue" });
          else if (!(await this.handToLocal(t, { fromLine: true }))) break;
          out.started = t.title;
        } catch (e) {
          this.lines.remove(id);
          t.note = `Not started from the queue: ${(e as Error).message}`.slice(0, 300);
          await this.save();
          continue;
        }
        break;
      }
    }
    if (this.lines.empty && this.queueTimer) {
      clearInterval(this.queueTimer);
      this.queueTimer = undefined;
    }
    return out;
  }

  /**
   * An Antigravity task ended and its slot is free: the line moves on (the next one starts by itself or is asked
   * about) and the user gets ONE notification for the freed slot (see {@link freedSlotNote}).
   *
   * @param ended - The task that ended.
   */
  private async slotFreed(ended: InboxTaskView): Promise<void> {
    if (this.lines.size("antigravity")) this.pendingDone.antigravity = ended.title;
    await this.syncStanding().catch(() => undefined);
    const r = await this.pump("antigravity", true).catch(() => ({}) as { started?: string; asked?: string });
    if (!r.started && !r.asked) await this.pumpAntigravity().catch(() => undefined);
    if (this.dc.on) await this.refreshOrder().catch(() => undefined);
    const waiting = !r.started && !r.asked ? this.pickNext((x) => x.runBy === "antigravity" && x.status === "waiting" && !x.standing && x.id !== ended.id && !this.startsByItself(x) && this.cannotRun(x) === undefined) : undefined;
    // The first waiting task gets a fresh "Next in line - Start?" ask: the phone's notification shows its Run button
    // (hub ask note, answered with the paired key). One ask is one run and ends at 30 minutes or when a task starts.
    if (waiting) {
      this.makeAsk(waiting, { done: ended.title, more: 0 }, true);
      await this.save();
    }
    const n = freedSlotNote({ ended: { title: ended.title, ok: ended.status === "done" }, ...(r.started ? { started: r.started } : {}), ...(r.asked ? { asked: r.asked } : {}), ...(waiting ? { waiting: waiting.title } : {}) });
    const target = r.asked ? this.saved.tasks.find((x) => x.runAsk?.next && x.title === r.asked) : waiting;
    // The phone's notification gets "▶ Run" / "Not now" for that task's ask (answered through answerRun, as the hub's
    // button; starting any task drops the ask, so a late tap starts nothing and is told "Already answered").
    const ask = target && target.status === "waiting" ? this.askNote(target) : undefined;
    // The same id as the ended task's progress notification: this one replaces it on the phone.
    this.d.notify(n.title, n.body, { path: target ? `#/task-inbox/${target.id}` : "#/task-inbox", kind: endKind(ended.status), ...(ask ? { ask } : {}), ref: progressRef(ended.id), phone: true, category: "bigTasks" });
  }

  /**
   * The standing "what to research next" task (see {@link standingPlan}): makes a fresh copy of the template task
   * when Antigravity is idle, or withdraws an unstarted copy when real work appears. Never runs it.
   */
  private async syncStanding(): Promise<void> {
    const tasks = this.saved.tasks;
    const real = tasks.filter((t) => t.runBy === "antigravity" && !t.standing);
    const busy = real.some((t) => t.status === "waiting" || t.status === "running" || t.status === "needs-approval") || this.lines.size("antigravity") > 0;
    await this.syncPeriodic();
    const copies = tasks.filter((t) => t.standing && !t.standingOf);
    const tpl = tasks.find((t) => t.id === STANDING_TEMPLATE_ID);
    const plan = standingPlan({ busy, copies: copies.map((c) => ({ ended: isEnded(c.status), ...(c.endedAt !== undefined ? { endedAt: c.endedAt } : {}) })), hasTemplate: !!tpl, now: this.now() });
    if (plan === "withdraw") {
      const gone = copies.filter((c) => c.status === "waiting");
      if (!gone.length) return;
      this.saved.tasks = this.saved.tasks.filter((t) => !gone.includes(t));
      await this.save();
    } else if (plan === "create" && tpl) {
      const id = standingId(this.now(), copies.length + 1);
      if (!validTaskId(id) || this.saved.tasks.some((t) => t.id === id)) return;
      const { diff: _d, runAsk: _a, ...spec } = tpl;
      const copy: InboxTaskView = { ...spec, id, standing: true, from: "self-work", status: "waiting", runBy: "antigravity", executor: "antigravity", branch: branchFor({ id, title: tpl.title }, "antigravity"), note: "Standing task: what to research next. Run starts it." };
      for (const k of ["startedAt", "endedAt", "summary", "plan", "steps", "decisions", "checks", "files", "headSha", "pushed", "boardId", "boardState", "resultWritten", "modelUsed", "modelFallback", "researchReport", "retryAt", "autoRetried", "retryByItself", "pending"] as const) delete (copy as unknown as Record<string, unknown>)[k];
      this.saved.tasks.push(copy);
      await this.save();
    }
  }

  /** True once this run put the older finished research reports into the library (saveToLibrary never overwrites). */
  private libraryBackfilled = false;

  /** Once per run: research tasks that finished before reports were saved to the library get their file too. */
  private async backfillLibrary(): Promise<void> {
    if (this.libraryBackfilled || !this.d.saveReport) return;
    this.libraryBackfilled = true;
    for (const t of this.saved.tasks) if (t.kind === "research" && t.researchReport) await this.saveToLibrary(t, t.researchReport);
  }

  /**
   * Saves a research task's finished report in the research library, so the Research page shows it. A failure here
   * never fails the task.
   *
   * @param t - The research task.
   * @param report - The report text (without the incomplete-report warning).
   */
  private async saveToLibrary(t: InboxTaskView, report: string): Promise<void> {
    if (!this.d.saveReport) return;
    const day = new Date(t.endedAt ?? this.now()).toISOString().slice(0, 10);
    const text = /^# /m.test(report) ? report : `# ${t.title}\n\n${report}`;
    await this.d.saveReport(`${day}-${t.id}`, text).catch(() => undefined);
  }

  /**
   * The worktree research reports are committed from (detached on origin/main), made when missing. syncReports and
   * publishResearch reset it by force, so it is used only while it is still its own worktree of the repo
   * (worktree-guard.ts): one whose `.git` link is gone would make git reset the user's own checkout. Such a folder is
   * removed through git; when it cannot be, nothing runs (undefined) and the user's files stay as they are.
   *
   * @param repo - The KesherAI repo.
   * @returns The worktree folder, or undefined when it could not be made or is not safe to reset.
   */
  private async researchWorktree(repo: string): Promise<string | undefined> {
    const wt = worktreeFolder(repo, "research-main");
    const text: GitText = async (cwd, args) => {
      const g = await this.d.git(cwd, args);
      return g.code === 0 ? g.out : "";
    };
    if (existsSync(wt) && !(await isOwnWorktree(wt, repo, text))) {
      await removeWorktree(this.gitStrict, repo, wt, { force: true });
      await this.d.git(repo, ["worktree", "prune"]);
      if (existsSync(wt)) return undefined;
    }
    if (!existsSync(wt)) {
      await excludeWorktrees(repo, this.gitStrict);
      await mkdir(dirname(wt), { recursive: true });
      await this.d.git(repo, ["worktree", "prune"]);
      const made = await this.d.git(repo, ["worktree", "add", "--detach", wt, "refs/remotes/origin/main"]);
      if (made.code !== 0) return undefined;
    }
    return (await isOwnWorktree(wt, repo, text)) ? wt : undefined;
  }

  /**
   * Sends the Gemini reports the PC saved to `docs/research/gemini/` on main (research-sync.ts): scrubbed, at most
   * one batch every 30 minutes, nothing when nothing is new. Settings › Task inbox › loop: false turns it off.
   */
  private async syncGeminiReports(): Promise<void> {
    await this.backfillLibrary();
    const dir = this.d.geminiDir;
    if (!dir || this.s.loop === false || !syncDue(Date.now(), this.saved.geminiSyncAt)) return;
    const names = (await readdir(dir).catch(() => [] as string[])).filter((n) => n.endsWith(".md"));
    const files = await Promise.all(names.map(async (name) => ({ name, text: await readFile(join(dir, name), "utf8").catch(() => "") })));
    const sent = (this.saved.geminiSent ??= {});
    const fresh = newReports(files, sent);
    this.saved.geminiSyncAt = Date.now();
    if (!fresh.length) return;
    const wt = await this.researchWorktree(this.repo());
    if (!wt) return;
    await syncReports(
      this.d.git,
      wt,
      fresh.map((r) => ({ name: r.name, text: scrubReport(r.text, this.d.me) })),
      AUTHOR,
      async (rel, body) => {
        await mkdir(dirname(join(wt, ...rel.split("/"))), { recursive: true });
        await writeFile(join(wt, ...rel.split("/")), body, "utf8");
      },
    );
    for (const r of fresh) sent[r.name] = r.hash;
  }

  /** Closes ended tasks whose work is on main, and continues ones that wait only for a gone work folder. */
  private async settleEnded(): Promise<void> {
    const repo = this.repo();
    const done: Array<[InboxTaskView, Settled]> = [];
    for (const t of this.saved.tasks) {
      const settled = await settleTask(t, this.d.git, repo, this.now());
      if (settled) done.push([t, settled]);
    }
    if (!done.length) return;
    await this.save();
    for (const [t, settled] of done) {
      if (t.boardId) await this.d.board?.change("kesher", [settled === "closed" ? { op: "done", id: t.boardId, result: t.note ?? "" } : { op: "note", text: t.note ?? "", task: t.boardId }]).catch(() => undefined);
      if (settled === "continue") this.startContinued(t);
    }
  }

  /** A task put back in line by {@link settleEnded}: it starts by its executor's usual rules (a Run ask where one is needed). */
  private startContinued(t: InboxTaskView): void {
    if (t.runBy === "antigravity" || (t.runBy === "claude" && this.cs.askRun)) this.makeAsk(t);
    else this.wakePumps();
  }

  /**
   * Merges finished research reports into main by themselves (research-publish.ts): a free-Gemini report from the
   * task, an Antigravity report from its pushed branch. Each once (`merged` on the task); a failure is noted and tried
   * again at the next sync. Settings › Task inbox › loop: false turns it off.
   */
  private async publishDoneResearch(): Promise<void> {
    if (this.s.loop === false) return;
    const repo = this.repo();
    for (const t of this.saved.tasks) {
      if (t.kind !== "research" || t.status !== "done" || t.merged || t.standing) continue;
      // Already on main (merged by hand before this existed): note it and leave the file as it is.
      if ((await this.d.git(repo, ["cat-file", "-e", `refs/remotes/origin/main:docs/research/${t.id}.md`])).code === 0) {
        t.merged = "main";
        continue;
      }
      let text = t.researchReport;
      if (!text && t.pushed && t.branch) {
        const shown = await this.d.git(repo, ["show", `refs/remotes/origin/${t.branch}:docs/research/${t.id}.md`]);
        if (shown.code === 0) text = shown.out;
      }
      if (!text?.trim()) continue;
      const wt = await this.researchWorktree(repo);
      if (!wt) return;
      try {
        const sha = await publishResearch(
          this.d.git,
          wt,
          { id: t.id, title: t.title, text: redactReport(text, this.d.me).text },
          AUTHOR,
          async (rel, body) => {
            await mkdir(dirname(join(wt, ...rel.split("/"))), { recursive: true });
            await writeFile(join(wt, ...rel.split("/")), body, "utf8");
          },
          async (rel) => readFile(join(wt, ...rel.split("/")), "utf8").catch(() => ""),
        );
        t.merged = sha.slice(0, 12);
      } catch (e) {
        t.note = `The report is not on main yet: ${(e as Error).message.slice(0, 160)}`;
      }
    }
    await this.save();
  }

  /**
   * Reads the task lists of research reports on origin/main (docs/research/*.md, each report once per version) into
   * the backlog, skipping tasks the report marks DONE and ones already in the inbox or the backlog. At most every 30 min.
   */
  private async importResearch(): Promise<void> {
    if (this.s.loop === false) return;
    const r = (this.saved.research ??= { seen: {}, backlog: [], made: [] });
    if (r.at && this.now() - r.at < 30 * 60_000) return;
    r.at = this.now();
    const repo = this.repo();
    const ref = "refs/remotes/origin/main";
    await fetchRepairing(this.d.git, repo, ["fetch", "--quiet", "--no-tags", "origin", `+refs/heads/main:${ref}`], repairLog);
    const ls = await this.d.git(repo, ["ls-tree", ref, "docs/research/"]);
    if (ls.code !== 0) return;
    const found: Array<{ blob: string; path: string }> = [];
    for (const line of ls.out.split(/\r?\n/)) {
      const m = /^\d+ blob ([0-9a-f]{7,64})\t(docs\/research\/[\w.-]+\.md)$/.exec(line.trim());
      // INDEX.md lists reports; BACKLOG.md is read like a report (its `## Tasks`), and its tasks come first.
      if (m && !/\/INDEX\.md$/.test(m[2]!) && r.seen[m[2]!] !== m[1]) found.push({ blob: m[1]!, path: m[2]! });
    }
    // One git process reads every changed report (it was two processes per report).
    const files = found.length ? await this.blobReader()(repo, found.map((f) => f.blob), 512 * 1024) : new Map<string, BlobRead>();
    for (const { blob, path } of found) {
      const body = files.get(blob)?.text;
      if (body === undefined) continue;
      r.seen[path] = blob;
      for (const t of parseResearchTasks(body, path.slice("docs/research/".length))) {
        if (t.status === "done" || r.made.includes(t.key) || r.backlog.some((b) => b.key === t.key || sameTask(b.title, t.title))) continue;
        if (this.saved.tasks.some((x) => sameTask(x.title, t.title) || titleKey(x.title) === titleKey(t.title))) continue;
        r.backlog.push(t);
      }
    }
    await this.save();
  }

  /**
   * Opens the design tasks a change to screens needs (design-auto.ts): one per changed screen a day, kind `design`,
   * for GhostCLI only (`only_this`, so a quota failover never moves it to Claude); Gemini design agents may take it
   * too through `kesher_next_design`. A behind-the-scenes change, a design or research task's own run, or the setting
   * turned off opens nothing. One notification for the set; the asks come later, one at a time (offerWaiting).
   *
   * @param files - The changed paths or numstat rows.
   * @param source - The inbox task or the commit it came from, and what changed in a line.
   * @returns The design tasks opened.
   */
  private async openDesignTasks(files: ReadonlyArray<string | { path: string; added: number; removed: number }>, source: { taskId?: string; branch?: string; sha?: string; what: string }): Promise<InboxTaskView[]> {
    if (this.s.autoDesign === false) return [];
    if (source.taskId) {
      const from = this.saved.tasks.find((x) => x.id === source.taskId);
      if (from?.kind === "design" || from?.kind === "research") return [];
    }
    const day = localDay(this.now());
    const a = (this.saved.autoDesign ??= { keys: {}, fromTasks: [] });
    a.keys = pruneAutoDesignKeys(a.keys, day);
    const plan = planAutoDesign({ files, source, day, seen: a.keys });
    if (source.taskId && !a.fromTasks.includes(source.taskId)) a.fromTasks = [...a.fromTasks, source.taskId].slice(-300);
    if (!plan.length) return [];
    const s = this.s;
    const made: InboxTaskView[] = [];
    const written: Array<[string, string]> = [];
    this.feeding = true;
    try {
      for (const p of plan) {
        // The screen already has an open design task (any day, any path that made it): the change joins its goal; or
        // its proposal waits for review: nothing is opened.
        const same = await this.openDesignFor(p.title, p.goal, source.sha);
        if (same) {
          a.keys[p.key] = "task" in same ? same.task.id : `proposal:${same.proposal}`;
          continue;
        }
        const spec: InboxTaskSpec = { id: await this.newTaskId(), title: p.title, executor: "ghostcli", onlyThis: true, kind: "design", size: "S", risk: "low", from: "self-work", base: "origin/main", allowedPaths: [`${DESIGN_TASK_PATH}**`], forbiddenPaths: [...s.forbiddenPaths], check: "", maxMinutes: s.maxMinutes, maxFiles: 6, goal: p.goal };
        const parsed = parseTaskFile(taskFileText(spec), spec.id, s);
        if ("error" in parsed) continue;
        made.push(await this.enqueue(parsed.spec));
        a.keys[p.key] = spec.id;
        written.push([`tasks/${spec.id}.md`, taskFileText(parsed.spec)]);
      }
    } finally {
      this.feeding = false;
    }
    await this.save();
    if (!made.length) return made;
    void this.pumpGhostcli().catch(() => undefined);
    this.d.notify(fromEn(`🎨 ${made.length === 1 ? "נפתחה משימת עיצוב" : `נפתחו ${made.length} משימות עיצוב`}`, `🎨 ${made.length === 1 ? "A design task opened" : `${made.length} design tasks opened`}`), made.map((t) => `${t.id}: ${t.title}`).join("\n").slice(0, 400), { path: "#/design" });
    this.mirror(written, `inbox: ${written.length} design task${written.length === 1 ? "" : "s"} from a screen change`, "the design tasks");
    return made;
  }

  /**
   * Reads the commits that reached `main` since the last look (at most every 15 minutes, the newest 30) and opens the
   * design tasks their screen changes need. The first look only notes where `main` is (nothing old is opened). A commit
   * of an inbox task whose run already opened its design tasks is skipped, and so is a merge commit.
   */
  private async designFromMain(): Promise<void> {
    if (this.s.autoDesign === false) return;
    const a = (this.saved.autoDesign ??= { keys: {}, fromTasks: [] });
    if (a.at && this.now() - a.at < 15 * 60_000) return;
    a.at = this.now();
    const repo = this.repo();
    const ref = "refs/remotes/origin/main";
    await fetchRepairing(this.d.git, repo, ["fetch", "--quiet", "--no-tags", "origin", `+refs/heads/main:${ref}`], repairLog);
    const head = (await this.d.git(repo, ["rev-parse", "--verify", "--quiet", ref])).out.trim();
    if (!/^[0-9a-f]{40}$/.test(head) || head === a.mainSha) return;
    const last = a.mainSha;
    a.mainSha = head;
    if (!last) return void (await this.save());
    // A rewritten main (the last commit is gone from it): start again from the head, nothing opened.
    if ((await this.d.git(repo, ["merge-base", "--is-ancestor", last, head])).code !== 0) return void (await this.save());
    const log = await this.d.git(repo, ["log", "--no-merges", "-n", "30", "--format=%x1e%H%x1f%s", "--numstat", `${last}..${head}`]);
    if (log.code !== 0) return;
    // Oldest first, so the day's task for a screen names the first change that reached it.
    for (const rec of log.out.split("\x1e").filter((r) => r.trim()).reverse()) {
      const [first = "", ...rows] = rec.split(/\r?\n/);
      const [sha = "", subject = ""] = first.split("\x1f");
      const inbox = /^(?:partial: )?Inbox ([\w-]{1,64}):/.exec(subject)?.[1];
      if (inbox && a.fromTasks.includes(inbox)) continue;
      const files = rows.filter((l) => l.includes("\t")).map((l) => {
        const [ad, rm, ...p] = l.split("\t");
        return { path: p.join("\t"), added: Number(ad) || 0, removed: Number(rm) || 0 };
      });
      await this.openDesignTasks(files, { ...(inbox ? { taskId: inbox } : {}), branch: "main", sha, what: subject });
    }
    await this.save();
  }

  /** True while the work loop makes a task: it gets no ask of its own (see offerWaiting). */
  private feeding = false;

  /**
   * Keeps the lines fed from the research backlog: while an executor has fewer than 3 tasks in line (and, for
   * Antigravity, today's cap and the model quota allow it), the next backlog task becomes an inbox task and is queued.
   * An executor that is off gets nothing. It runs at any hour; a queued local task waits for the hours.
   * Lead tasks (size L) stay in the backlog for Claude and Roee. Settings › Task inbox › loop: false turns it off.
   */
  private async feedFromResearch(): Promise<void> {
    const r = this.saved.research;
    if (this.s.loop === false || !r?.backlog.length) return;
    for (const ex of ["antigravity", "local"] as const) {
      // The gap filler: while Antigravity is out (quota or today's cap), its S/M tasks go to OpenCode Go when it can
      // take them (on, a key, under its own cap and limit); otherwise they wait in the backlog as before.
      const gap = ex === "antigravity" && this.antigravityOut();
      if (gap && this.opencodeBlocked()) continue;
      // Self-work off: the local model is off, so nothing is added to its line (it stays in the backlog).
      if (ex === "local" && this.d.selfWorkDown?.()) continue;
      // Antigravity's tasks wait for the user's Run (they are never queued from here); the local line is automatic.
      const waiting = () => (gap ? this.saved.tasks.filter((t) => t.runBy === "opencode" && t.status === "waiting").length : ex === "antigravity" ? this.saved.tasks.filter((t) => t.runBy === "antigravity" && t.status === "waiting" && !t.standing).length : this.lines.size(ex));
      for (let n = 0; n < 3 && waiting() < 3; n++) {
        const next = nextForExecutor(r.backlog, ex);
        if (!next) break;
        r.backlog = r.backlog.filter((b) => b !== next);
        r.made.push(next.key);
        try {
          this.feeding = true;
          const t = await this.add({ title: next.title, goal: goalFor(next), source: next.source, executor: gap ? "opencode" : ex, risk: next.size === "S" ? "low" : "medium", check: "pnpm -s typecheck && pnpm -s lint", size: next.size });
          if (gap) continue;
          if (ex === "antigravity") await this.setModel(t.id, "Claude Opus 4.6 (Thinking)").catch(() => undefined);
          if (ex === "local") await this.queueAdd(t.id, "research loop");
          else (this.saved.loop ??= {}).offer = [...((this.saved.loop ??= {}).offer ?? []), t.id].slice(-50);
        } catch {
          // A task that cannot be made or queued stays made (no retry storm); the backlog moves on.
        } finally {
          this.feeding = false;
        }
      }
    }
    // OpenCode Go's free models cost nothing: while one is open, Antigravity's S/M tasks beyond its own line of 3 go to
    // OpenCode Go too (up to 3 waiting there). While Antigravity is out, the gap filler above already does this.
    if (!this.antigravityOut() && this.opencodeFreeOpen() && !this.opencodeBlocked()) {
      const waiting = () => this.saved.tasks.filter((t) => t.runBy === "opencode" && t.status === "waiting").length;
      for (let n = 0; n < LINE_TARGET && waiting() < LINE_TARGET; n++) {
        const next = nextForExecutor(r.backlog, "antigravity");
        if (!next || next.size === "L") break;
        r.backlog = r.backlog.filter((b) => b !== next);
        r.made.push(next.key);
        await this.add({ title: next.title, goal: goalFor(next), source: next.source, executor: "opencode", risk: next.size === "S" ? "low" : "medium", check: "pnpm -s typecheck && pnpm -s lint", size: next.size }).catch(() => undefined);
      }
    }
    await this.save();
  }

  /** Whether one of OpenCode Go's free models (Settings › Task inbox › free first) is open now (not cooling down). */
  private opencodeFreeOpen(): boolean {
    if (opencodeFreeModel(opencodeFreeFirst(this.oc, this.ocListed), this.opencodeCooldowns(), this.now())) return true;
    // A free service with a key (Z.ai, OpenRouter, Cloudflare…), or the relay while it answers, can take the task too
    // (25.11: with the paid day used up and Beam Free failing, the inbox sat idle though three free keys were in).
    const free = this.d.coder?.free ?? {};
    if (this.oc.useFree !== false && FREE_PROVIDERS.some((f) => f.id !== OPENCODE_PROVIDER && free[f.id]?.ready())) return true;
    return this.gcTakesHeavy && !!this.saved.relayHealth?.ok && RELAY_PROVIDERS.some((r) => free[r.id]?.ready());
  }

  /** The work loop's state now (work-loop.ts): running, paused until Antigravity can work again, or off. */
  loopNow(): LoopState {
    return loopState({
      on: this.s.loop !== false,
      inboxOn: this.s.enabled && !this.s.paused,
      quotaUntil: this.saved.quota?.until,
      familyUntil: this.saved.familyUntil,
      families: ["opus", "sonnet", "flash"],
      capReached: this.today().used >= this.s.dailyCap,
      now: this.now(),
    });
  }

  /**
   * One look of the work loop's 5-minute timer, in the same slot as a sync (they never overlap): the loop's work, then
   * the lines move. Cheap when nothing is due (the research import itself waits 30 minutes between fetches).
   */
  loopTick(): Promise<void> {
    return this.exclusive(async () => {
      try {
        await this.current();
        await this.closeWindow().catch(() => undefined);
        await this.loopWork();
        await this.quotaFailover().catch(() => undefined);
        await this.save();
      } finally {
        this.wakePumps();
      }
    });
  }

  /**
   * Once a day: removes finished worktrees of the project (session-worktrees.ts `sweepWorktrees`: pushed, clean, no task
   * running, over a day old), each logged to the usage log (info).
   *
   * @returns The folders removed.
   */
  async sweepWorktreesOnce(): Promise<string[]> {
    // One sweep at a time (the start's sweep and the loop's could meet); a second caller waits for it.
    return (this.sweeping ??= (async () => {
      this.sweptAt = this.now();
      const before = await this.workFree();
      try {
        return await this.sweepNow();
      } finally {
        const after = await this.workFree();
        // Measured on the drive itself, so running tasks can only make it look smaller.
        this.sweepFreed = before !== undefined && after !== undefined ? Math.max(0, after - before) : 0;
        if (before !== undefined && after !== undefined && after > before) {
          this.freedLast = { at: this.now(), bytes: after - before };
          this.freedTotal += after - before;
        }
        this.sweeping = undefined;
        this.tellCleanupPause();
      }
    })());
  }

  /**
   * Removes merged, empty and exact-duplicate task worktrees and their branches (worktree-cleanup.ts), also while tasks
   * run (their folders are left alone) and not during a game. The plan is listed first,
   * then each removal is logged to the usage log; the result is kept for the page and the phone.
   *
   * @param ids - The `-<task id>-` markers of tasks still open (their folders are never touched).
   */
  private async cleanupOnce(ids: string[]): Promise<void> {
    if (this.d.gameActive?.() === true) return;
    const git = async (cwd: string, args: string[]) => {
      const r = await this.d.git(cwd, args);
      if (r.code) throw new Error(r.out.trim());
      return r.out;
    };
    // Asked at each folder: a task may start while the cleanup runs. The inbox's own two folders may be in use any time.
    const isBusy = (p: string) => ["inbox", "research-main"].includes(basename(p)) || [...ids, ...this.openMarks()].some((id) => `-${basename(p)}-`.includes(id)) || this.pool.isBusy(p);
    // A rejected task's branch goes once its kept days are over (rejected-branches.ts); the commit id is logged first.
    await deleteExpiredRejected(this.repo(), git, this.saved.tasks, {
      now: this.now(),
      onDelete: (d) => void this.d.usage?.append({ level: "info", executor: "inbox", event: "cleanup", why: deletedBranchLine(d) }),
    }).catch(() => []);
    const plan = await cleanupWorktrees(this.repo(), git, { dryRun: true, isBusy, now: this.now(), list: this.worktreeLister() });
    if (!plan.removed.length) {
      this.saved.cleanup = { at: plan.at, removed: 0, merged: 0, empty: 0, duplicate: 0, kept: plan.kept };
      return;
    }
    const progress = followWorktrees(plan.removed.length);
    const r = await cleanupWorktrees(this.repo(), git, {
      isBusy,
      now: this.now(),
      onStart: progress.onStart,
      onRemove: (i) => {
        progress.removed();
        void this.d.usage?.append({ level: "info", executor: "inbox", event: "cleanup", why: `Removed ${i.reason} worktree ${basename(i.path)}${i.branch ? ` (${i.branch})` : ""}.` });
      },
      onFail: (p, e) => {
        progress.failed(p, e);
        this.logRemovalFailure(p, e);
      },
    }).finally(() => progress.end());
    const by = (k: string) => r.removed.filter((x) => x.reason === k).length;
    this.saved.cleanup = { at: r.at, removed: r.removed.length, merged: by("merged"), empty: by("empty"), duplicate: by("duplicate"), kept: r.kept };
    await this.save();
  }

  /** The `-<task id>-` markers of tasks still open (`active`: only those working now). */
  private openMarks(active = false): string[] {
    const open = new Set<InboxStatus>(active ? ["running", "needs-approval"] : ["running", "needs-approval", "waiting", "queued", "deferred-quota"]);
    return this.saved.tasks.filter((t) => open.has(t.status)).map((t) => `-${t.id}-`);
  }

  /** kesherd's listing of the project's worktrees, for a cleanup preview. */
  private worktreeLister(): (roots: string[]) => Promise<ListedWorktree[] | undefined> {
    return async (roots) => this.d.worktreeList?.(this.repo(), roots);
  }

  /**
   * The chat's worktree cleanup (chat-tools-worktrees.ts): the same rules as the automatic one (merged, empty, exact
   * duplicate), run on request, with a dry run for the preview. A folder an open task or the pool uses is never touched.
   *
   * @param dryRun - Only list what would go.
   */
  async cleanupForChat(dryRun: boolean): Promise<CleanupResult> {
    const open = new Set<InboxStatus>(["running", "needs-approval", "waiting", "queued", "deferred-quota"]);
    const ids = this.saved.tasks.filter((t) => open.has(t.status)).map((t) => `-${t.id}-`);
    const git = async (cwd: string, args: string[]) => {
      const r = await this.d.git(cwd, args);
      if (r.code) throw new Error(r.out.trim());
      return r.out;
    };
    const progress = followWorktrees(this.previewed);
    const result = await cleanupWorktrees(this.repo(), git, {
      dryRun,
      list: this.worktreeLister(),
      isBusy: (p) => ids.some((id) => `-${basename(p)}-`.includes(id)) || this.pool.isBusy(p),
      now: this.now(),
      onStart: progress.onStart,
      onRemove: (i) => {
        progress.removed();
        void this.d.usage?.append({ level: "info", executor: "inbox", event: "cleanup", why: `Removed ${i.reason} worktree ${basename(i.path)}${i.branch ? ` (${i.branch})` : ""} (asked by the owner).` });
      },
      onFail: progress.failed,
    }).finally(() => progress.end());
    this.previewed = dryRun ? result.removed.length : undefined;
    return result;
  }

  /** How many folders the last asked-for preview found: the count of the removal that follows it. */
  private previewed: number | undefined;

  /** The last worktree cleanup that ran, for the chat's preview. */
  lastCleanup(): InboxState["cleanup"] {
    return this.saved.cleanup;
  }

  /**
   * The chat's worktree recovery: a branch that still exists gets a folder again (worktree-cleanup.ts
   * `recoverWorktree`); a folder an open task or the pool uses is never touched.
   *
   * @param branch - The branch to give a worktree.
   */
  async recoverForChat(branch: string): Promise<RecoverResult> {
    const open = new Set<InboxStatus>(["running", "needs-approval", "waiting", "queued", "deferred-quota"]);
    const ids = this.saved.tasks.filter((t) => open.has(t.status)).map((t) => `-${t.id}-`);
    const git = async (cwd: string, args: string[]) => {
      const r = await this.d.git(cwd, args);
      if (r.code) throw new Error(r.out.trim());
      return r.out;
    };
    const r = await recoverWorktree(this.repo(), git, branch, { isBusy: (p) => ids.some((id) => `-${basename(p)}-`.includes(id)) || this.pool.isBusy(p) });
    if (r.ok) void this.d.usage?.append({ level: "info", executor: "inbox", event: "cleanup", why: `Recovered worktree ${basename(r.path ?? "")} (${r.branch}, asked in chat).` });
    return r;
  }

  /** A work folder that could not be removed, in the usage log (the next sweep tries again). */
  private logRemovalFailure(path: string, error: string): void {
    void this.d.usage?.append({ level: "warning", executor: "inbox", event: "cleanup", why: `Could not remove ${basename(path)}: ${error}` });
  }

  private async sweepNow(): Promise<string[]> {
    // Nothing is deleted while a game runs.
    if (this.d.gameActive?.() === true) return [];
    const open = new Set<InboxStatus>(["running", "needs-approval", "waiting", "queued", "deferred-quota"]);
    const ids = this.openMarks();
    // Closed (Roee 14.12: "once the task is merged or closed"): merged, skipped or declined, or dropped from the list.
    // A done task still waiting for review is not closed: it keeps its folder (only its packages go after a day).
    const listed = new Set(this.saved.tasks.map((t) => t.id));
    const closed = [
      ...this.saved.tasks.filter((t) => !open.has(t.status) && (t.merged || t.status === "skipped" || t.status === "declined")).map((t) => t.id),
      ...(this.saved.closedIds ?? []).filter((id) => !listed.has(id)),
    ].map((id) => `-${id}-`);
    const named = (p: string, list: string[]) => {
      const name = `-${basename(p)}-`;
      return list.some((id) => name.includes(id));
    };
    // Logged at each removal, not at the end: a sweep cut off by a restart has still said what it did.
    const log = (w: SweptWorktree) => void this.d.usage?.append({ level: "info", executor: "inbox", event: "cleanup", why: w.resumed ? `Finished an interrupted removal of ${basename(w.path)}.` : w.outputs ? `Removed the build output of finished worktree ${basename(w.path)}; its work stays.` : w.deps ? `Removed the packages (node_modules) of idle worktree ${basename(w.path)}; its work stays.` : `Removed ${w.orphan ? "leftover worktree folder" : "finished worktree"} ${basename(w.path)}${w.branch ? ` (${w.branch})` : ""}${w.orphan ? "" : ": closed, or pushed and clean"}.` });
    const gone = await sweepWorktrees(this.repo(), async (cwd, args) => {
      const r = await this.d.git(cwd, args);
      if (r.code) throw new Error(r.out.trim());
      return r.out;
    }, { isBusy: (p) => named(p, this.openMarks()) || this.pool.isBusy(p), isActive: (p) => this.runsIn(p), isTaskFolder: (p) => this.saved.tasks.some((t) => isTryFolder(basename(p), t.id)), isClosed: (p) => named(p, closed), onRemoved: log, onFail: (p, e) => this.logRemovalFailure(p, e), minFreeGB: TASK_CLEAN_BELOW / GB, ...(this.d.freeBytes ? { freeBytes: this.d.freeBytes } : {}) });
    await tidyWorktreesRoot();
    await this.cleanupOnce(ids).catch(() => undefined);
    return gone.map((w) => w.path);
  }

  /**
   * The work loop (Settings › Task inbox › Keep the work loop running, `loop`): read new research tasks, keep the lines
   * fed, offer the standing "what to research next" task when the backlog is empty, and send the 21:00 summary.
   */
  private async loopWork(): Promise<void> {
    if (this.s.loop === false) return;
    await this.importResearch().catch(() => undefined);
    const day = localDay(this.now());
    if (this.savingsDay !== day) {
      this.savingsDay = day;
      await this.savingsPass().catch(() => undefined);
    }
    // The worktree sweep every 3 hours (it was daily: 14.12, hundreds of folders and their packages piled up between).
    if (this.now() - this.sweptAt >= SWEEP_EVERY_MS) {
      this.sweptAt = this.now();
      await this.sweepWorktreesOnce().catch(() => undefined);
    }
    // The daily `git gc --auto`, at the first tick of the day with no task running.
    if (this.gcDay !== day && (await this.gcIdleOnce().catch(() => true))) this.gcDay = day;
    await this.feedFromResearch().catch(() => undefined);
    await this.offerWaiting().catch(() => undefined);
    await this.loopStanding().catch(() => undefined);
    await this.loopSummary().catch(() => undefined);
  }

  /**
   * Offers the first waiting Antigravity task the loop made with the usual "Run this task in Antigravity?" ask (PC and
   * phone), one ask at a time and each task once (an expired or declined ask is not repeated by the loop). Starts
   * nothing: only the user's Run answer does. The tasks to offer are the ones {@link feedFromResearch} made.
   */
  private async offerWaiting(): Promise<void> {
    const l = this.saved.loop;
    if (!l?.offer?.length || this.active || this.loopNow().state !== "running") return;
    if (this.saved.tasks.some((t) => t.runBy === "antigravity" && t.runAsk)) return;
    // Ids that are gone, started or finished drop out; the first one still waiting gets its ask (once).
    while (l.offer.length) {
      const t = this.saved.tasks.find((x) => x.id === l.offer![0]);
      if (t && t.status === "waiting" && t.runBy === "antigravity" && !this.startsByItself(t) && !this.makeAsk(t)) return;
      l.offer.shift();
      if (t && t.status === "waiting" && t.runAsk) break;
    }
    await this.save();
  }

  /**
   * Offers the standing "what to research next" copy (made by {@link syncStanding}) when the backlog has nothing for
   * Antigravity, at most once a day and never while the loop is paused: "Run this task in Antigravity?" on the PC and
   * the phone. It starts only on the user's tap (the standing task never runs by itself).
   */
  private async loopStanding(): Promise<void> {
    await this.syncStanding();
    const now = this.now();
    const r = this.saved.research;
    const idle = !this.saved.tasks.some((t) => t.runBy === "antigravity" && !t.standing && (t.status === "waiting" || t.status === "running" || t.status === "needs-approval"));
    if (!standingDue({ running: this.loopNow().state === "running", backlogEmpty: !r || !nextForExecutor(r.backlog, "antigravity"), idle, lastDay: this.saved.loop?.standingDay, now })) return;
    const copy = this.saved.tasks.find((t) => t.standing && !t.standingOf && t.status === "waiting" && !t.runAsk);
    if (!copy) return;
    if (!copy.goal.includes("## Loop focus")) copy.goal += standingLoopNote(projectFiles(this.s.repo));
    if (!this.makeAsk(copy)) return;
    (this.saved.loop ??= {}).standingDay = localDay(now);
    await this.save();
  }

  /** The daily summary on the phone at 21:00 (local): done, failed, branches to review, what is next, savings found. Once a day. */
  private async loopSummary(): Promise<void> {
    const now = this.now();
    const l = (this.saved.loop ??= {});
    if (!summaryDue(now, l.summaryDay)) return;
    // Marked sent before anything is awaited, so two loop ticks never send it twice.
    const since = l.summaryAt ?? now - 24 * 60 * 60_000;
    l.summaryDay = localDay(now);
    l.summaryAt = now;
    const title = (id: string) => this.saved.tasks.find((t) => t.id === id)?.title;
    const r = this.saved.research;
    const next = [
      ...[...this.lines.ids("antigravity"), ...this.lines.ids("local")].map(title),
      ...(r ? (["antigravity", "local"] as const).map((ex) => nextForExecutor(r.backlog, ex)?.title) : []),
    ].filter((t): t is string => !!t);
    // The savings finder's suggestions since the last summary get one line (the list stays on Logs › Usage log).
    const savings = (await this.d.usage?.read({ level: "suggestion", since, limit: 200 }).catch(() => undefined)) ?? [];
    const n = dailySummary({ tasks: this.saved.tasks, next, since, state: this.loopNow(), savings });
    await this.save();
    this.d.notify(n.title, n.body, { path: "#/task-inbox" });
  }

  /** The research backlog for the hub and the phone: counts by executor, and the lead tasks waiting for a decision. */
  researchBacklog(): { byWho: Record<string, number>; lead: Array<{ key: string; title: string; source: string }>; made: number } {
    const r = this.saved.research ?? { seen: {}, backlog: [], made: [] };
    const byWho: Record<string, number> = {};
    for (const t of r.backlog) byWho[t.who] = (byWho[t.who] ?? 0) + 1;
    return { byWho, lead: r.backlog.filter((t) => t.who === "lead").map((t) => ({ key: t.key, title: t.title, source: t.source })), made: r.made.length };
  }

  /**
   * Periodic standing tasks ({@link PERIODIC_STANDING}): a fresh copy of each template once per period, waiting for
   * Run in the normal line (made even while Antigravity is busy). Never runs it.
   */
  private async syncPeriodic(): Promise<void> {
    for (const p of PERIODIC_STANDING) {
      const tasks = this.saved.tasks;
      const tpl = tasks.find((t) => t.id === p.template);
      if (!tpl) continue;
      const copies = tasks.filter((t) => t.standingOf === p.template);
      // The template's own run counts as the first copy.
      const seen = [tpl, ...copies].map((c) => ({ ended: isEnded(c.status) || (c === tpl && c.status === "waiting" && copies.length > 0), at: c.endedAt ?? c.startedAt }));
      if (tpl.status === "waiting" && !copies.length) continue;
      if (!periodicDue(seen, p.everyDays, this.now())) continue;
      const id = `c-${new Date(this.now()).toISOString().slice(0, 10).replace(/-/g, "")}-${p.tag}-${copies.length + 1}`;
      if (!validTaskId(id) || tasks.some((t) => t.id === id)) continue;
      const { diff: _d, runAsk: _a, ...spec } = tpl;
      const copy: InboxTaskView = { ...spec, id, standing: true, standingOf: p.template, from: "self-work", status: "waiting", runBy: "antigravity", executor: "antigravity", branch: branchFor({ id, title: tpl.title }, "antigravity"), note: p.note };
      for (const k of ["startedAt", "endedAt", "summary", "plan", "steps", "decisions", "checks", "files", "headSha", "pushed", "boardId", "boardState", "resultWritten", "modelUsed", "modelFallback", "researchReport", "retryAt", "autoRetried", "retryByItself", "pending"] as const) delete (copy as unknown as Record<string, unknown>)[k];
      this.saved.tasks.push(copy);
      await this.save();
    }
  }

  /** The heavy job that runs now, in English, or undefined. */
  private heavyJob(): string | undefined {
    return this.d.heavy ? this.d.heavy() : heavyGate.runningLabel()?.en;
  }

  /**
   * Hands a task to the local model: its board item is opened for self-work, which takes it in its own order. A start
   * like any other: decided under the queue file's lock, so two writers never hand one task over twice.
   *
   * @param t - The task.
   * @param o.fromLine - The line moves on by itself: not while another task of self-work's is open (also another writer's).
   * @returns The task, or undefined when it was not handed over (changed meanwhile, or the file could not be written);
   *   it then keeps its place in the line.
   */
  private async handToLocal(t: InboxTaskView, o: { fromLine?: boolean } = {}): Promise<InboxTaskView | undefined> {
    if (await this.driveHold(t)) return undefined;
    const handed = await this.claim(t, "local", t.startedAt, () => {
      if (o.fromLine && !this.slotFree("local")) return false;
      this.assignTo(t, "local");
      t.boardState = "open";
      return true;
    });
    if (!handed) return undefined;
    this.lines.remove(t.id);
    await this.openBoardFor(t, "local");
    await this.save();
    return t;
  }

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
  async markBuilt(id: string, note?: string): Promise<InboxTaskView> {
    await this.current();
    const t = this.find(id);
    if (t.status === "running" || t.status === "needs-approval") throw fail("Stop it first.", 409);
    if (t.status === "done" || t.status === "declined" || t.status === "skipped") throw fail("It has already ended.", 409);
    const clean = cleanBuiltNote(note);
    t.status = "done";
    t.endedAt = this.now();
    t.built = { at: t.endedAt, ...(clean ? { note: clean } : {}) };
    t.note = clean ? `Already built: ${clean}` : "Already built.";
    this.lines.remove(id);
    delete t.queuedByUser;
    delete t.runAsk;
    delete t.retryAt;
    t.resultWritten = false;
    if (t.boardId) await this.d.board?.change("roee", [{ op: "done", id: t.boardId, result: t.note }]).catch(() => undefined);
    await this.save();
    await this.writeResult(t).catch(() => undefined);
    await this.save();
    return t;
  }

  /**
   * Skips a waiting task (its board item is blocked with why).
   *
   * @param id - The task.
   * @param note - What the task shows (default: skipped by the user; a replaced task names its replacement).
   */
  async skip(id: string, note = "Skipped by you."): Promise<InboxTaskView> {
    await this.current();
    const t = this.find(id);
    if (t.status === "running" || t.status === "needs-approval") throw fail("Stop it first.", 409);
    if (isEnded(t.status) && t.status !== "deferred-quota" && t.status !== "failed") throw fail("It has already ended.", 409);
    t.status = "skipped";
    t.endedAt = this.now();
    t.note = note;
    this.lines.remove(id);
    delete t.runAsk;
    t.resultWritten = false;
    if (t.boardId) await this.d.board?.change("roee", [{ op: "block", id: t.boardId, result: "Skipped in the task inbox." }]).catch(() => undefined);
    await this.save();
    await this.writeResult(t).catch(() => undefined);
    await this.save();
    return t;
  }

  /**
   * Redacts the research reports (`docs/research/*.md`) a change adds or edits: this computer's home folder becomes
   * `~` and its user name in a path `<user>` (see {@link redactReport}). The privacy scan then runs on the result, so
   * a report still blocks for an email address, a key or a token.
   *
   * @param worktree - The task's worktree.
   * @param paths - The changed paths (relative, `/`).
   * @returns The reports that changed.
   */
  private async redactReports(worktree: string, paths: string[]): Promise<string[]> {
    const changed: string[] = [];
    for (const rel of paths.map((p) => p.trim()).filter(isResearchReport)) {
      const file = join(worktree, ...rel.split("/"));
      const text = await readFile(file, "utf8").catch(() => undefined);
      if (text === undefined) continue;
      const r = redactReport(text, this.d.me);
      if (!r.count) continue;
      await writeFile(file, r.text, "utf8");
      changed.push(rel);
    }
    return changed;
  }

  /** After the turn: KesherAI's own checks, commit, push of that one branch, the result file and the board. */
  private async finish(t: InboxTaskView, worktree: string, base: string, repo: string, ok: boolean, why: string, forced?: InboxStatus, limited = false): Promise<void> {
    const git = (args: string[]) => this.d.git(worktree, args);
    const checks: InboxCheck[] = [];
    await git(["add", "-A"]);
    // A research report is redacted, not blocked, for this computer's paths and user name (code files still block).
    const redacted = await this.redactReports(worktree, (await git(["diff", "--cached", "--name-only", base])).out.split(/\r?\n/));
    if (redacted.length) {
      await git(["add", "-A"]);
      checks.push({ name: "report redaction", ok: true, note: `personal paths and the user name replaced with ~ and <user> in ${redacted.slice(0, 5).join(", ")}` });
    }
    // Scratch output the agent made (a test log piped into base-out.txt): dropped, not a reason to lose the whole run
    // (25.11: s-20261122-01 was blocked by two such files, which also held personal paths from the logs).
    const added = (await git(["diff", "--cached", "--name-only", "--diff-filter=A", base])).out.split(/\r?\n/).filter(Boolean);
    const scratch = added.filter((f) => isScratchFile(f) && checkPaths([f], t).outside.length > 0);
    if (scratch.length) {
      await git(["rm", "--cached", "-q", "-f", "--", ...scratch]);
      await Promise.all(scratch.map((f) => rm(join(worktree, ...f.split("/")), { force: true }).catch(() => undefined)));
      checks.push({ name: "scratch files", ok: true, note: `left out of the commit: ${scratch.slice(0, 5).join(", ")}` });
    }
    // The repo map is generated: KesherAI rebuilds it below, so an agent's own rewrite outside the task's paths is put
    // back rather than holding the work on this PC.
    const map = "docs/REPO_MAP.md";
    if (t.kind !== "research" && t.kind !== "design" && checkPaths([map], t).outside.length && (await generateCommand(worktree))) {
      if ((await git(["diff", "--cached", "--name-only", base, "--", map])).out.trim() && (await git(["checkout", "-q", base, "--", map])).code !== 0) {
        await git(["rm", "--cached", "-q", "-f", "--", map]);
        await rm(join(worktree, ...map.split("/")), { force: true }).catch(() => undefined);
      }
    }
    const changedFiles = async () => (await git(["diff", "--cached", "--numstat", "--no-renames", base])).out.split(/\r?\n/).filter((l) => l.trim()).map((l) => {
      const [a, r, ...p] = l.split("\t");
      return { path: p.join("\t"), added: Number(a) || 0, removed: Number(r) || 0 };
    });
    let files = await changedFiles();
    t.files = files.slice(0, 200);
    let diff = (await git(["diff", "--cached", base])).out;
    t.diff = diff.slice(0, 60_000);
    const cap = fileCap(t);
    const net = checkPaths(files.map((f) => f.path), { ...t, maxFiles: cap });
    // A run on a relay or a service that may train (third parties) must not change security files: checked on the real
    // files, since the path patterns can be broad (security scan 26.11).
    // A run that started by itself is held to the same rule: nobody looked at it before it began.
    const thirdParty = !!t.byItself || t.model === RELAY_PIN || /ghostcli/i.test(t.modelUsed ?? "") || !!t.mayTrain;
    // Every commit a push would add is held to the same rules, also what a later commit took out again. The repo map
    // is generated and rebuilt below, so a commit of it is not held to the paths.
    const mapMade = t.kind !== "research" && t.kind !== "design" && (await generateCommand(worktree)) ? map : undefined;
    const history = await runHistory(this.d.git, worktree, base, "HEAD", this.d.me);
    const past = history.files.filter((f) => f !== mapMade);
    const paths = { outside: [...new Set([...net.outside, ...checkPaths(past, { ...t, maxFiles: past.length }).outside])], tooMany: net.tooMany };
    const found = scanDiff(diff, this.d.me);
    for (const f of history.found) if (!found.some((x) => x.file === f.file && x.kind === f.kind)) found.push(f);
    checks.push({ name: "paths", ok: !paths.outside.length && !paths.tooMany, note: paths.outside.length ? `outside the allowed paths: ${paths.outside.slice(0, 5).join(", ")}` : paths.tooMany ? `${files.length} files, more than ${cap}` : `${files.length} files inside the allowed paths` });
    checks.push({ name: "secrets and privacy", ok: !found.length, note: found.length ? found.map((f) => `${f.kind} in ${f.file}`).slice(0, 5).join(", ") : "nothing found" });
    const touched = thirdParty ? [...new Set([...files.map((f) => f.path), ...history.files])].filter(isSecurityFile) : [];
    if (touched.length) checks.push({ name: "security files", ok: false, note: `${t.byItself ? "a run that started without a Run tap" : "a third-party model"} changed security files: ${touched.slice(0, 5).join(", ")}` });
    const version = changesVersion(diff) || history.version;
    if (version) checks.push({ name: "version fields", ok: false, note: "a package.json version changed (releases are the lead's)" });
    if (history.error) checks.push({ name: "git", ok: false, note: history.error });
    let blocked = !!paths.outside.length || paths.tooMany || !!found.length || version || !!touched.length || !!history.error;
    // A harmless file outside the allowed paths does not hold back the rest (30.12): it is left out of the commit and
    // named, and the task is partial. Every other check above still blocks, and it was scanned with the rest. One that a
    // commit of the run already holds is not left out: the push would carry it.
    let leftOut: string[] = [];
    const extra = paths.outside;
    if (extra.length && extra.length <= MAX_LEFT_OUT && extra.length < files.length && !paths.tooMany && !found.length && !version && !touched.length && !history.error && !extra.some((f) => history.files.includes(f)) && extra.every((f) => harmlessExtra(f, t.forbiddenPaths))) leftOut = extra;
    const unstage = async () => void (leftOut.length && (await git(["reset", "-q", base, "--", ...leftOut])));
    if (leftOut.length) {
      await unstage();
      files = await changedFiles();
      t.files = files.slice(0, 200);
      diff = (await git(["diff", "--cached", base])).out;
      t.diff = diff.slice(0, 60_000);
      blocked = false;
      checks.splice(checks.findIndex((c) => c.name === "paths"), 1, { name: "paths", ok: true, note: `${files.length} files inside the allowed paths` });
      checks.push({ name: "left out", ok: false, note: `Not committed (outside the allowed paths), still on this PC: ${leftOut.join(", ")}.` });
    }
    let tail = "";
    // Failures the next run must fix (inbox-repo-checks.ts).
    const fixes: string[] = [];
    // The repo's committed generated files are rebuilt before its checks. They are KesherAI's change, not the agent's: the
    // task's allowed paths and file cap do not apply to them; forbidden paths and the secret scan do.
    const generate = files.length && !blocked && t.kind !== "research" && t.kind !== "design" ? await generateCommand(worktree) : undefined;
    if (generate) {
      const r = await this.d.run(worktree, generate, 10 * 60_000).catch((e) => ({ code: 1, out: (e as Error).message }));
      await git(["add", "-A"]);
      await unstage();
      const own = new Set(files.map((f) => f.path));
      files = await changedFiles();
      t.files = files.slice(0, 200);
      const made = files.map((f) => f.path).filter((f) => !own.has(f));
      const barred = checkPaths(made, { allowedPaths: ["**"], forbiddenPaths: t.forbiddenPaths, maxFiles: made.length }).outside;
      const leaked = scanDiff((await git(["diff", "--cached", base])).out, this.d.me);
      if (barred.length || leaked.length) {
        blocked = true;
        checks.push({ name: "generated files", ok: false, note: barred.length ? `generated into forbidden paths: ${barred.slice(0, 5).join(", ")}` : leaked.map((f) => `${f.kind} in ${f.file}`).slice(0, 5).join(", ") });
      } else {
        const fail = r.code === 0 ? "" : failureLine(r.out, worktree) || `exit ${r.code}`;
        checks.push({ name: "generated files", command: generate.join(" "), ok: !fail, note: fail || (made.length ? `rebuilt: ${made.slice(0, 5).join(", ")}` : "up to date") });
        if (fail) fixes.push(`generated files: ${fail}`);
      }
    }
    if (files.length && !blocked) {
      const lint = t.kind !== "research" && t.kind !== "design" ? lintCommand(worktree, files.map((f) => f.path)) : undefined;
      if (lint) {
        const r = await this.d.run(worktree, lint, 10 * 60_000).catch((e) => ({ code: 1, out: (e as Error).message }));
        const fail = r.code === 0 ? "" : failureLine(r.out, worktree) || `exit ${r.code}`;
        if (fail) {
          fixes.push(`lint: ${fail}`);
          tail += `$ eslint (changed files)\n${r.out.slice(-1500)}\n`;
        }
        checks.push({ name: "lint (changed files)", ok: !fail, note: fail || "ok" });
      }
      const split = checkParts(runCheckOf(t, this.baseCheck), this.s.commands);
      // Detected commands run without being on the list; a `baseCheck` the user wrote goes by the list alone.
      const parts = this.s.baseCheck === undefined ? allowDetected(split, detectProjectChecks(this.s.repo)) : split;
      // Rust: nothing here compiled a kesherd change, so agents without cargo asked the owner to. When `cargo test` is on the
      // owner's list KesherAI runs it itself (the library only: the Windows terminal tests need a real console).
      if (files.some((f) => f.path.startsWith("apps/kesherd/")) && !parts.run.some((a) => a[0] === "cargo")) parts.run.push(...checkParts(RUST_CHECK, this.s.commands).run);
      for (const r of parts.refused) checks.push({ name: "check", command: r, ok: false, note: "not on the allowed command list, so KesherAI did not run it" });
      // A sentence describing the check is not a command: not run and not a failure (18.12: every Claude Code task
      // ended "partial" on it and was handed on); the review reads the diff against it.
      for (const r of parts.prose) checks.push({ name: "check (described)", command: r, ok: true, note: "a description, not a command: left to the agent's report and the review" });
      for (const argv of parts.run.slice(0, 6)) {
        const r = await this.d.run(worktree, argv, checkLimitMs(argv)).catch((e) => ({ code: 1, out: (e as Error).message }));
        const last = r.out.trim().split(/\r?\n/).slice(-3).join(" ").slice(0, 200);
        tail += `$ ${argv.join(" ")}\n${r.out.slice(-1500)}\n`;
        checks.push({ name: argv.slice(0, 3).join(" "), command: argv.join(" "), ok: r.code === 0, note: r.code === 0 ? last || "ok" : last || `exit ${r.code}` });
      }
    }
    // The checks ran the project's code: a commit made meanwhile is read as well.
    if (!blocked) {
      const after = await runHistory(this.d.git, worktree, base, "HEAD", this.d.me);
      if (after.found.length || after.version || after.error || after.files.some((f) => !history.files.includes(f))) {
        const late = checkPaths(after.files.filter((f) => f !== mapMade), { ...t, maxFiles: after.files.length }).outside;
        const security = thirdParty ? after.files.filter(isSecurityFile) : [];
        if (after.found.length) checks.push({ name: "secrets and privacy", ok: false, note: after.found.map((f) => `${f.kind} in ${f.file}`).slice(0, 5).join(", ") });
        if (late.length) checks.push({ name: "paths", ok: false, note: `outside the allowed paths: ${late.slice(0, 5).join(", ")}` });
        if (security.length) checks.push({ name: "security files", ok: false, note: `${t.byItself ? "a run that started without a Run tap" : "a third-party model"} changed security files: ${security.slice(0, 5).join(", ")}` });
        if (after.version) checks.push({ name: "version fields", ok: false, note: "a package.json version changed (releases are the lead's)" });
        if (after.error) checks.push({ name: "git", ok: false, note: after.error });
        blocked = !!after.found.length || !!late.length || !!security.length || after.version || !!after.error;
      }
    }
    // Leftovers (Roee, 1.12): temp items KesherAI's agents left behind. Flagged, not a failure; the janitor deletes them.
    const left = await findLeftovers(dataLayout()).catch(() => []);
    if (left.length) checks.push({ name: "leftovers", ok: true, note: `${left.length} temp item(s) left over (${Math.round(left.reduce((n, l) => n + l.bytes, 0) / 1048576)} MB): ${left.slice(0, 4).map((l) => l.name).join(", ")}; the janitor deletes them` });
    t.checks = checks;
    const allOk = checks.every((c) => c.ok);
    // The task needs an install or the network: it waits for the owner with that reason, and no other agent gets it
    // (the same rules hold for all of them). A run cut by a limit or stopped by the user is judged as before.
    const held = forced || why.startsWith(USER_STOP) ? undefined : ownerHold(t.summary, !files.length);
    let status: InboxStatus;
    if (blocked) status = "failed";
    // Not when it took real steps (26.11: 22 steps on Gemini 4 Hydrogen, no change, read as "quota" and every family
    // was marked out), nor when the quota just read on the PC shows quota left.
    else if (held) {
      status = files.length ? "partial" : "failed";
      why = held;
    } else if (!files.length && !forced && t.runBy === "antigravity" && !why && this.now() - (t.startedAt ?? this.now()) < 4 * 60_000 && (t.steps ?? 0) <= 3 && !this.agQuotaLeft()) {
      // Antigravity with a spent weekly quota sometimes ends at once with no text we recognise and no change
      // (2026-11-23: 11 research-loop tasks in a row, 1–2 minutes each). Treat it as the quota: the task waits, and the
      // family is marked out for 6 hours so the loop stops feeding Antigravity instead of failing task after task.
      const fam = t.modelUsed ? familyOf(t.modelUsed) : undefined;
      const until = this.now() + 6 * 3600_000;
      this.saved.familyUntil = { ...this.saved.familyUntil, ...(fam === "flash" ? { flash: until } : { opus: until, sonnet: until, ...(fam ? {} : { flash: until }) }) };
      status = "deferred-quota";
      why = "Antigravity ended at once without changing anything (its quota is likely spent); it waits and tries again later.";
    } else if (!files.length && !forced && !blocked && !why && saysAlreadyBuilt(t.summary)) {
      // The work is already in main: nothing to change is a finished task, not a failure (no retry elsewhere).
      status = "done";
      why = "Already built: the agent found the work in place and changed nothing.";
      this.saved.builtIds = [...(this.saved.builtIds ?? []).filter((x) => x !== t.id), t.id].slice(-MAX_BUILT_IDS);
    } else if (!files.length) status = forced ?? "failed";
    else status = forced ?? (ok && allOk ? "done" : "partial");
    // A Gemini chat diff is judged once: its checks pass (done) or the task fails with the reason; never a half-done branch.
    if (t.runBy === "gemini-chat" && status === "partial") status = "failed";
    if (leftOut.length) why = `${why ? `${why} ` : ""}${checks.find((c) => c.name === "left out")!.note}`;
    // A second model reads the finished diff (done or partial); "reject" keeps a done task from being called done.
    if (files.length && !blocked && (status === "done" || status === "partial")) {
      await this.reviewDiff(t, diff);
      if (t.review?.verdict === "reject") {
        if (status === "done") status = "partial";
        why = `${why ? `${why} ` : ""}Reviewer: ${t.review.reasons.join("; ") || "the change does not fit the task"}.`;
      }
    }
    // A failed run that changed files keeps them on a -partial branch too when the next agent may continue it (handoff).
    // A run stopped because a file it read holds a secret is not handed on: its caller moves it to Claude.
    const keepHere = this.noHandoff.delete(t.id);
    const handOn = this.s.handoff !== false && !blocked && !held && !why.startsWith(USER_STOP) && t.runBy !== "gemini-chat" && !keepHere;
    if (status === "partial" || (status === "deferred-quota" && files.length) || (status === "failed" && files.length && handOn)) {
      const partial = `${t.branch}-partial`;
      if (validBranchName(partial) && (await git(["branch", "-m", partial])).code === 0) t.branch = partial;
    }
    t.note = blocked ? `${why ? `${why} ` : ""}Not committed or pushed: ${checks.filter((c) => !c.ok).map((c) => c.note).join("; ")}. The work stays on this PC only (${t.branch}).` : why || (files.length ? undefined : "The agent changed no files.");
    // Ahead of the rest of the note, so the handoff to the next run carries it.
    const fixNote = fixes.length ? redactReport(`Fix first: ${fixes.join("; ")}.`, this.d.me).text : "";
    if (fixNote) t.note = `${fixNote}${t.note ? ` ${t.note}` : ""}`.slice(0, 600);
    if (!t.note) delete t.note;
    if (files.length && !blocked) {
      const msg = [`${status === "partial" ? "partial: " : ""}Inbox ${t.id}: ${t.title}`.slice(0, 120), "", `From the task inbox (${t.from}), run by ${t.runBy === "opencode" ? "OpenCode Go" : t.runBy === "claude" ? "Claude Code" : t.runBy === "codex" ? "Codex" : t.runBy === "gemini-chat" ? "a Gemini chat agent" : "Antigravity"}${t.modelUsed ? ` (${t.modelUsed})` : ""}; checked by KesherAI: ${checks.map((c) => `${c.name} ${c.ok ? "ok" : "failed"}`).join(", ")}.`, ...(status !== "done" ? [`Status: ${status}.`] : []), "", `Desktop-he: משימה מתיבת המשימות: ${t.title}`.slice(0, 200), `Phone-he: משימה מתיבת המשימות: ${t.title}`.slice(0, 200)].join("\n");
      const c = await git([...AUTHOR, "commit", "--quiet", "--no-verify", "-m", msg]);
      // A continued run that added nothing has nothing to commit: the work is the branch's own commits, pushed as this run's.
      if (c.code === 0 || (await git(["diff", "--cached", "--quiet", "HEAD"])).code === 0) {
        t.headSha = (await git(["rev-parse", "HEAD"])).out.trim().slice(0, 40);
        try {
          await pushRef(this.d.git, repo, t.branch, this.branch());
          t.pushed = true;
        } catch (e) {
          t.note = `${t.note ? `${t.note} ` : ""}${(e as Error).message.slice(0, 200)}`;
        }
      }
    }
    // Stopped for no progress (stuck-stop.ts): counted here; put back in the queue below, after the run is logged.
    const stuck = this.stuckRuns.delete(t.id) && (status === "failed" || status === "partial");
    const requeue = stuck && stuckOutcome(t.stuckStops) === "requeue";
    if (stuck) {
      t.stuckStops = (t.stuckStops ?? 0) + 1;
      this.d.onStuckStop?.({ kind: "task", ref: t.id, title: t.title, minutes: stuckMinutes(this.s.stuckStop), outcome: requeue ? "requeue" : "waits", at: this.now() });
    }
    t.status = status;
    t.endedAt = this.now();
    // Capture the original executor before a handoff changes the task back to waiting.
    if ((t.runBy === "codex" || t.runBy === "claude") && t.startedAt !== undefined) {
      const attempt = { agent: t.runBy, at: t.endedAt, ms: Math.max(0, t.endedAt - t.startedAt), status, limited, stopped: why.startsWith(USER_STOP) || blocked || stuck };
      t.codingRuns = [...(t.codingRuns ?? []), attempt].slice(-20);
    }
    if (!requeue) stampFailure(t, t.endedAt);
    // The chain of runs (the task page shows it once there was a handoff); the last handoff's note is used up.
    const free = t.runBy === "opencode" && this.paidRuns.get(t.id) === false;
    if (status === "done" || status === "partial" || status === "failed") t.chain = [...(t.chain ?? []), { by: t.runBy, ...(free ? { free: true } : {}), status, files: files.length, at: t.endedAt }].slice(-8);
    delete t.handoff;
    // A stop for no progress is never handed on: the first goes back to the queue, the second waits for review (found
    // 13.12: a task failed for review was handed to the next model and ran a third and fourth time).
    // Only a harmless file left out: it waits for review (another agent would not change that, and the note names it).
    const leftOnly = leftOut.length > 0 && checks.every((c) => c.ok || c.name === "left out");
    const worth = handOn && !stuck && !leftOnly && handoffWorth({ status, files: files.length, pushed: t.pushed, summary: t.summary, blocked });
    // A partial Claude Code run stays on Claude Code and continues from its -partial branch next time (18.12: they were
    // handed to Antigravity, which ended each in 2 minutes with no steps); only a second partial there goes on.
    const keepOnClaude = worth && claudeKeeps({ runBy: t.runBy, status }, t.chain ?? []);
    const pick = worth && !keepOnClaude ? this.nextForHandoff(t, files.length) : undefined;
    const next = pick?.to;
    // Unfinished on two executors: to the lead chat with the reason, not around again.
    const toLead = worth && !keepOnClaude && !next && partialOnTwo(t.chain ?? []);
    const lastStep = t.chain?.[t.chain.length - 1];
    if (lastStep && (keepOnClaude || pick || toLead)) {
      lastStep.why = keepOnClaude ? `stays on Claude Code${t.pushed ? `, continues from ${t.branch}` : ""}` : pick ? `handed to ${EXECUTOR_NAMES[pick.to]}: ${pick.why}` : `to the lead chat: unfinished on ${stoppedExecutors(t.chain ?? []).map((e) => EXECUTOR_NAMES[e]).join(" and ")}`;
    }
    // A run handed on counts as "handed off" in the usage log, not as failed.
    this.log(t, "run-end", next ? "warning" : status === "failed" ? "error" : status === "done" ? "info" : "warning", { requests: t.steps ?? 0, minutes: Math.round(((t.endedAt - (t.startedAt ?? t.endedAt)) / 60_000) * 10) / 10, files: files.length, ok: status === "done" ? 1 : 0, paid: this.paidRuns.get(t.id) === false ? 0 : 1 }, `${next ? `handed-off (${status})` : status}${t.note ? `: ${t.note}` : ""}`);
    // The first stop for no progress: back to the queue with the note (a partial branch keeps the work for the next run).
    if (requeue || keepOnClaude) {
      status = "waiting";
      t.status = "waiting";
      delete t.endedAt;
      t.resultWritten = false;
      delete t.queuedByUser;
    }
    // The same agent continues: without this it would not be told what failed.
    if (keepOnClaude && fixNote) t.handoff = { from: "claude", to: "claude" as HandoffTarget, at: this.now(), ...(t.pushed ? { branch: t.branch } : {}), note: fixNote };
    if (keepOnClaude) t.note = `Partial on Claude Code${files.length ? ` (${files.length} file${files.length === 1 ? "" : "s"})` : ""}; it stays there and continues${t.pushed ? ` from ${t.branch}` : ""} in its next run.${t.note ? ` ${t.note}` : ""}`.slice(0, 600);
    if (toLead) {
      const why = `unfinished on ${stoppedExecutors(t.chain ?? []).map((e) => EXECUTOR_NAMES[e]).join(" and ")}`;
      t.note = `Sent to the lead chat: ${why}; not handed on again.${t.note ? ` ${t.note}` : ""}`.slice(0, 600);
      if (this.d.forClaude && !this.claudeAsked.has(`two:${t.id}`)) {
        this.claudeAsked.add(`two:${t.id}`);
        this.d.forClaude("partial-on-two", `Task ${t.id} "${t.title.slice(0, 80)}" ended ${status} ${why}${t.pushed ? `; its work is on ${t.branch}` : ""}. It is not handed on again: please decide.`);
      }
    }
    this.paidRuns.delete(t.id);
    delete t.pending;
    // The branch keeps the work; the folder goes once the work is pushed or there is nothing to keep. It stays when the
    // work was blocked or the push failed (the only copy), until the daily sweep finds it safe on the remote.
    // A pooled folder (worktree-pool.ts) is given back for the executor's next task instead of being removed.
    if (!blocked && (t.pushed || !files.length) && (await safeToDrop(this.d.git, worktree, base))) {
      if (!(await this.pool.release(worktree))) {
        const t0 = Date.now();
        await removeWorktree(this.gitStrict, repo, worktree, { force: true, onError: (e) => this.logRemovalFailure(worktree, e) });
        console.info(worktreePerfLine("remove", Date.now() - t0, t.runBy));
        await tidyWorktreesRoot();
      } else {
        // Given back to the pool: only its packages are left in it. Measured in the background.
        void folderRegistry()?.ended(worktree, "rebuildable");
      }
    } else {
      this.pool.keep(worktree);
      // The work is only here: the folder stays, but its packages and build output (the big part) go at once.
      await dropRebuildable(repo, worktree, this.gitStrict, (p, e) => this.logRemovalFailure(p, e)).catch(() => false);
      void folderRegistry()?.ended(worktree, "keep");
    }
    // "My work folder is gone" is not the owner's to solve when git shows where the work is (inbox-folder-gone.ts).
    const settled = held ? await settleTask(t, this.d.git, repo, this.now()) : undefined;
    if (settled) status = t.status;
    await this.save();
    if (t.boardId && this.d.board) {
      const line = `${status}${t.pushed ? `: branch ${t.branch} (${(t.headSha ?? "").slice(0, 7)})` : ""}${t.note ? ` — ${t.note}` : ""}`.slice(0, 1000);
      await this.d.board.change("kesher", [status === "done" ? { op: "done", id: t.boardId, result: line } : status === "deferred-quota" || status === "waiting" ? { op: "note", text: line, task: t.boardId } : { op: "block", id: t.boardId, result: line }]).catch(() => undefined);
    }
    if (t.from !== "hub" && status !== "waiting") await this.writeResult(t, tail).catch((e) => {
      this.saved.lastError = `Could not write the result: ${(e as Error).message.slice(0, 160)}`;
    });
    // A pushed change to a screen opens its design task (Roee: every screen change goes into the design doc first).
    if (t.pushed && (status === "done" || status === "partial")) await this.openDesignTasks(files, { taskId: t.id, branch: t.branch, ...(t.headSha ? { sha: t.headSha } : {}), what: t.title }).catch(() => undefined);
    await this.save();
    if (settled === "continue") return this.startContinued(t);
    // Handed on: the next agent continues from the partial branch (its own notification says where it went).
    if (next) {
      this.rememberFail(t, status, this.now());
      await this.handOff(t, next, files);
      return;
    }
    const icon = endIcon(status);
    const body = endBody(t, status);
    // An Antigravity task's end is told by the freed-slot notification (slotFreed), one per slot.
    if (t.runBy === "claude") this.d.notify(`${icon} Claude Code ${endWord(t, status)}`, body, { path: `#/task-inbox/${t.id}`, ref: progressRef(t.id), kind: endKind(status), phone: true, category: "bigTasks" });
    else if (t.runBy === "opencode") this.d.notify(`${icon} OpenCode Go ${endWord(t, status)}`, body, { path: `#/task-inbox/${t.id}`, ref: progressRef(t.id), kind: endKind(status), phone: bigTask(t), category: bigTask(t) ? "bigTasks" : "smallTasks" });
    else if (t.runBy !== "antigravity") this.d.notify(`${icon} ${t.id} ${endWord(t, status)}`, body, { path: `#/task-inbox/${t.id}`, ref: progressRef(t.id), kind: runEndKind(t, status), phone: bigTask(t), category: bigTask(t) ? "bigTasks" : "smallTasks" });
    this.rememberFail(t, status, this.now());
    await this.save();
    await this.retryLater(t);
    // Kept on Claude Code: its next run (resumeRef) continues from the partial branch.
    if (keepOnClaude && t.status === "waiting") {
      if (this.cs.askRun) this.makeAsk(t);
      else void this.pumpClaude().catch(() => undefined);
    }
    if (t.status === "deferred-quota") await this.quotaFailover().catch(() => undefined);
  }

  /**
   * Where a stopped run's leftover goes (task-handoff.ts): the failover order with its safety rules, the leftover's size,
   * never the executor that just stopped once it stopped twice in a row here.
   *
   * @param t - The task that just ended (its chain includes this run).
   * @param filesDone - Files the run changed.
   */
  private nextForHandoff(t: InboxTaskView, filesDone: number): { to: HandoffTarget; why: string } | undefined {
    const task = { ...this.failoverTask(t), size: leftoverSize(taskSize(t), filesDone) };
    return pickHandoff(task, this.failoverRooms(t), { ...FAILOVER_DEFAULTS, ...this.s.failover }, t.chain ?? []);
  }

  /**
   * Hands a stopped run's work to the next executor (Roee, 27.11: "let it do half and bring the rest to the other
   * agents"): the handoff note (done, left, what went wrong, the branch; through the leak guard) goes at the top of the
   * next prompt, the task waits for the new executor and continues from the partial branch, so one branch keeps every
   * agent's commits. The usage log gets a `handoff` line for the executor that stopped.
   *
   * @param t - The task that just ended partial or failed (not running).
   * @param to - The next executor.
   * @param files - The files the run changed (with their diff stats).
   */
  private async handOff(t: InboxTaskView, to: HandoffTarget, files: ReadonlyArray<{ path: string; added: number; removed: number }>): Promise<void> {
    const from = t.runBy;
    const ended = t.status;
    const branch = t.pushed && t.branch.endsWith("-partial") ? t.branch : undefined;
    const watch = (t.watchLog ?? []).slice(-3).map((w) => w.text);
    const note = buildHandoffNote({ by: from, ...(t.modelUsed ? { model: t.modelUsed } : {}), status: ended, files, ...(branch ? { branch } : {}), ...(t.summary ? { summary: t.summary } : {}), ...(t.acceptance ? { acceptance: t.acceptance } : {}), ...(t.note ? { failNote: t.note } : {}), watch }, this.d.me ?? {});
    this.log(t, "handoff", "info", { files: files.length }, `${ended} run handed from ${from} to ${to}`);
    this.lines.remove(t.id);
    delete t.boardState;
    t.runBy = to;
    if (t.model && !pinnedModel(t) && !this.offersModel(to, t.model)) delete t.model;
    for (const k of ["retryAt", "autoRetried", "retryByItself", "runAsk", "endedAt", "quotaAskAt"] as const) delete t[k];
    t.status = to === "local" || to === "opus" ? "queued" : "waiting";
    // The partial branch stays for the executors that continue from it (resumeRef); the others get its name in the note.
    if (!(branch && (to === "opencode" || to === "ghostcli" || to === "antigravity"))) t.branch = branchFor(t, to);
    t.handoff = { from, to, at: this.now(), ...(branch ? { branch } : {}), note };
    t.resultWritten = false;
    const what = `${ended}${files.length ? `: ${files.length} file${files.length === 1 ? "" : "s"}` : ""}`;
    t.note = `Handed on from ${EXECUTOR_NAMES[from]} (${what}) to ${EXECUTOR_NAMES[to]}${branch ? `; it continues from ${branch}` : ""}.`;
    if (t.boardId) await this.d.board?.change("kesher", [{ op: "reopen", id: t.boardId }, ...(to === "local" ? [{ op: "edit" as const, id: t.boardId, size: "small" as const, forKesher: true }] : []), { op: "note", text: t.note, task: t.boardId }]).catch(() => undefined);
    await this.save();
    // No phone push for a hand-off (Roee 30.11: no notifications for moved tasks); the task page and its note show it.
    if (to === "antigravity") this.makeAsk(t);
    else if (to === "gemini") void this.pumpGemini().catch(() => undefined);
    else if (to === "opencode") void this.pumpOpencode().catch(() => undefined);
    else if (to === "ghostcli") void this.pumpGhostcli().catch(() => undefined);
    else if (to === "gemini-code") void this.pumpGeminiCode().catch(() => undefined);
  }


  /**
   * Moves a failed task to another executor for its one retry: the same safety rules as the quota failover
   * ({@link pickFailover}: relay and training checks, no sensitive task, "only this executor" kept, nothing that waits for a Run tap).
   *
   * @param t - The failed task.
   * @returns Whether it moved (it then runs there; no further retry).
   */
  private async retryElsewhere(t: InboxTaskView): Promise<boolean> {
    const fo: FailoverSettings = { ...FAILOVER_DEFAULTS, ...this.s.failover };
    const task = this.failoverTask(t);
    // A refused key (401) waits for the key (requeueKeyRefused), it is not the task's failure.
    if (!fo.enabled || task.sensitive || t.runBy === "gemini-chat" || KEY_REFUSED.test(`${t.note ?? ""} ${t.summary ?? ""}`)) return false;
    const reason = (t.note ?? "failed").slice(0, 160);
    const d = pickFailover({ ...task, status: "waiting" }, { ...this.failoverRooms(t), [t.runBy]: { open: false, reason: "failed", relay: true } }, fo);
    if (d.action !== "move" || d.to === "antigravity") return false;
    t.autoRetries = AUTO_RETRIES;
    await this.moveForQuota(t, d.to, undefined, `${EXECUTOR_NAMES[t.runBy]} failed (${reason}); one retry here`);
    return true;
  }

  /**
   * A failed task goes back to the queue (Roee, 25.11: "after a failure it should be pending"), at most
   * {@link AUTO_RETRIES} times; a run stopped by a safety rule (privacy, paths, a model it may not use) stays failed.
   *
   * @param t - The task that just ended.
   */
  private async retryLater(t: InboxTaskView): Promise<void> {
    if (this.userStops.delete(t.id)) return;
    // A chat agent's task has its own single retry (chatCodeRetry): it never goes back to a pump.
    if (t.runBy === "gemini-chat") return;
    // A full drive is not the task's failure: cleaned and put back, without spending its retry.
    if (await this.retryNoSpace(t)) return;
    // A research whose search found nothing has its own one retry after the search cooldown (searchRetry), never at once.
    if (t.status !== "failed" || (t.autoRetries ?? 0) >= AUTO_RETRIES || !retryable(t.note) || t.note?.includes(NO_SEARCH_START)) return;
    // The first retry goes to another executor that may take the task (22.12); it is the only retry then: a second
    // failure there stays on the board as failed, with its reason in the note.
    if ((t.autoRetries ?? 0) === 0 && (await this.retryElsewhere(t))) return;
    t.autoRetries = (t.autoRetries ?? 0) + 1;
    t.note = `Failed: ${(t.note ?? "").slice(0, 200)} — back in the queue (try ${t.autoRetries + 1} of ${AUTO_RETRIES + 1}).`;
    t.status = t.runBy === "local" || t.runBy === "opus" ? "queued" : "waiting";
    delete t.endedAt;
    t.resultWritten = false;
    await this.save();
    if (t.runBy === "opencode") void this.pumpOpencode().catch(() => undefined);
    if (t.runBy === "ghostcli") void this.pumpGhostcli().catch(() => undefined);
    if (t.runBy === "gemini-code") void this.pumpGeminiCode().catch(() => undefined);
    if (t.runBy === "codex") void this.pumpCodex().catch(() => undefined);
    if (t.runBy === "gemini") void this.pumpGemini().catch(() => undefined);
    if (t.runBy !== "antigravity") return;
    // The retry starts as the first attempt did (owner, 28.12): the mark is spent when its run begins.
    t.retryByItself = true;
    this.triedUnattended.delete(t.id);
    await this.save();
    this.makeAsk(t);
  }

  // ---- Gemini chat: small code tasks a Gemini chat agent takes with `kesher_next_code` (docs/GEMINI_MCP.md, "Code") ----

  /** The settings of Gemini chat (the defaults filled in). */
  private get gchat(): GeminiChatSettings {
    return this.s.geminiChat ?? GEMINI_CHAT_DEFAULTS;
  }

  /** Today's diffs taken in from a chat (UTC date, like the other counters). */
  private geminiChatToday(): { date: string; used: number } {
    const date = new Date(this.now()).toISOString().slice(0, 10);
    if (this.saved.geminiChat?.date !== date) this.saved.geminiChat = { date, used: 0 };
    return this.saved.geminiChat;
  }

  /** Why no task goes to a chat agent now: the switch is off or today's cap is reached (undefined: open). */
  private geminiChatBlocked(): string | undefined {
    if (!this.gchat.enabled) return "Gemini chat is off (Settings > Task inbox).";
    if (this.geminiChatToday().used >= this.gchat.dailyCap) return `Today's limit of ${this.gchat.dailyCap} Gemini chat tasks is reached.`;
    return undefined;
  }

  /** Gemini chat for the settings card and the quotas page: today's diffs and the tasks held for a chat agent. */
  private geminiChatState(): GeminiChatState {
    return { used: this.geminiChatToday().used, offered: this.saved.tasks.filter((t) => t.runBy === "gemini-chat" && t.status === "waiting").length };
  }

  /** Files of main by commit (so the queue reads each file once per commit). */
  private chatFileCache?: { sha: string; tree: string[]; text: Map<string, string | undefined> };

  /** Serializes the diffs taken in (one is applied at a time). */
  private chatCodeRun: Promise<void> = Promise.resolve();

  /**
   * The code queue for the outbox (chat-code.ts): the tasks a Gemini chat agent may take, each with the current content of
   * its files on main. Empty while the switch is off, today's cap is reached, the repository is not set or main was never fetched.
   *
   * @param o - `done`: item ids already taken in; `leaks`: the privacy scan of the outbox.
   * @returns The items and the shared rules.
   */
  async chatCodeQueue(o: { done: readonly string[]; leaks: (text: string) => boolean }): Promise<{ codes: AgentPromptItem[]; ending: string }> {
    await this.current();
    const none = { codes: [], ending: "" };
    const repo = this.repoFolder();
    if (!repo || this.geminiChatBlocked()) return none;
    const ref = `refs/remotes/origin/${await detectMainBranch(this.d.git, repo)}`;
    const rev = await this.d.git(repo, ["rev-parse", "--verify", "--quiet", ref]);
    const sha = rev.out.trim();
    if (rev.code !== 0 || !/^[0-9a-f]{40}$/.test(sha)) return none;
    if (this.chatFileCache?.sha !== sha) {
      const ls = await this.d.git(repo, ["ls-tree", "-r", "--name-only", sha]);
      this.chatFileCache = { sha, tree: ls.code === 0 ? ls.out.split(/\r?\n/).filter(Boolean) : [], text: new Map() };
    }
    const cache = this.chatFileCache;
    const read = async (path: string): Promise<string | undefined> => {
      if (!cache.text.has(path)) {
        const r = await this.d.git(repo, ["show", `${sha}:${path}`]);
        cache.text.set(path, r.code === 0 ? r.out : undefined);
      }
      return cache.text.get(path);
    };
    // Only tasks that start from main: a task that continues another branch is not one a chat agent can see.
    const tasks = this.saved.tasks.filter((t) => t.base === "origin/main" && t.boardState !== "claimed");
    // The cap guard: never more offered than today's cap still allows (held tasks count; they are offered first).
    const room = geminiChatRoom(this.gchat.dailyCap, this.geminiChatToday().used);
    return buildChatCodeQueue({ tasks, files: (t) => chatCodeFiles(t, cache.tree, read), sha: sha.slice(0, 10), leaks: o.leaks, done: o.done, room });
  }

  /**
   * The hub's lease events of the code queue: a task leased to a chat agent is held for it (its executor shows "Gemini
   * chat", no other executor takes it); a lease that ran out gives it back to the executor it had.
   *
   * @param events - The code queue's events (checked by the caller).
   */
  async chatCodeLeases(events: readonly LeaseEvent[]): Promise<void> {
    await this.current();
    let changed = false;
    for (const e of events) {
      if (e.queue === "code" && /^[A-H]$/.test(e.agent)) {
        const prev = this.saved.chatAgents?.[e.agent];
        if (!prev || e.at >= prev.at) {
          (this.saved.chatAgents ??= {})[e.agent] = { at: e.at, event: e.event, ...(e.id ? { id: e.id } : {}), ...(e.event === "leased" && e.until ? { until: e.until } : {}) };
          changed = true;
        }
      }
      if (e.queue !== "code" || !e.id) continue;
      const t = this.saved.tasks.find((x) => x.id === codeTaskId(e.id!));
      if (!t) continue;
      if (e.event === "leased" && (t.status === "waiting" || t.status === "queued") && chatCodeEligible({ ...t, status: "waiting" }).ok) {
        t.chat = { tries: t.chat?.tries ?? 0, ...(t.chat?.reason ? { reason: t.chat.reason } : {}), agent: e.agent, was: this.chatWas(t) };
        t.runBy = "gemini-chat";
        t.status = "waiting";
        t.branch = branchFor(t, "gemini-chat");
        t.note = `Held for the Gemini chat agent ${e.agent}: it writes a diff, KesherAI checks it and applies it on ${t.branch}.`;
        changed = true;
      } else if (e.event === "expired" && t.runBy === "gemini-chat" && t.status === "waiting" && t.chat) {
        this.chatRelease(t);
        changed = true;
      }
    }
    if (changed) await this.save();
  }

  /** The executor a task had before a chat agent held it (a task already held keeps the one it had). */
  private chatWas(t: InboxTaskView): Exclude<InboxTaskView["runBy"], "gemini-chat"> {
    if (t.chat?.was && t.chat.was !== "gemini-chat") return t.chat.was;
    return t.runBy === "gemini-chat" ? "claude" : t.runBy;
  }

  /** Gives a task held for a chat agent back to the executor it had (its lease ran out, or it cannot go on). */
  private chatRelease(t: InboxTaskView): void {
    const was = this.chatWas(t);
    t.runBy = was;
    t.status = was === "local" || was === "opus" ? "queued" : "waiting";
    t.branch = branchFor(t, was);
    t.note = "The Gemini chat did not send a diff in time; the task is back with its executor.";
    if (t.chat) delete t.chat.agent;
  }

  /**
   * A diff a Gemini chat agent sent (`kesher_submit_code`), after the hub checked its shape: one at a time, it is checked,
   * applied on its own `gem/<task-id>-<slug>` branch from main in the task's own worktree, checked by the task's own checks
   * (lint, typecheck, changed tests) like any executor's work, committed and pushed as that branch. Never merged; nothing
   * touches `main` or the release branch. A diff refused here is offered once more with the exact reason; a second refusal
   * fails the task.
   *
   * @param c - The submission (the task's id, the agent, the diff).
   */
  chatCodeSubmit(c: CodeSubmission): Promise<void> {
    const run = this.chatCodeRun.then(() => this.doChatCode(c));
    this.chatCodeRun = run.catch(() => undefined);
    return run;
  }

  /** Turns text for the agent into a line without this computer's names or paths (or a plain sentence when the scan finds any). */
  private chatSafeReason(text: string, worktree?: string): string {
    let t = text.replace(/\s+/g, " ").trim();
    if (worktree) t = t.split(worktree).join("<work folder>");
    t = t.replace(/[A-Za-z]:[\\/][^\s"'`]*/g, "<path>").replace(/\/(?:home|Users)\/[^\s"'`]*/g, "<path>");
    if (scanDiff(t.split("\n").map((l) => `+${l}`).join("\n"), this.d.me).length) return "the checks failed; the details stay on the PC";
    return t.slice(0, 500);
  }

  /** A diff that cannot go on: the first time the task is offered once more with the reason, the second time it fails. */
  private async chatRefuse(t: InboxTaskView, reason: string): Promise<void> {
    const tries = (t.chat?.tries ?? 0) + 1;
    t.chat = { agent: t.chat?.agent, tries, was: this.chatWas(t), ...(tries < 2 ? { reason } : {}) };
    if (tries < 2) {
      t.runBy = "gemini-chat";
      t.status = "waiting";
      delete t.endedAt;
      t.note = `The Gemini chat's diff was refused: ${reason} It is offered once more.`;
    } else {
      t.status = "failed";
      t.endedAt = this.now();
      t.note = `The Gemini chat's diff was refused twice: ${reason}`;
      this.rememberFail(t, "failed", this.now());
    }
    await this.save();
    this.d.chatCodeChanged?.();
  }

  private async doChatCode(c: CodeSubmission): Promise<void> {
    await this.load();
    await this.reread();
    const t = this.saved.tasks.find((x) => x.id === codeTaskId(c.taskId));
    // A diff for a task that is gone or already taken by something else is dropped (the agent's lease is closed already).
    if (!t || (t.status !== "waiting" && t.status !== "queued")) return;
    const wasRetry = c.taskId.endsWith(CODE_RETRY_SUFFIX);
    // The hub only leases what the outbox offered, but the switch, the cap and the task may have changed since: checked again.
    const blocked = this.geminiChatBlocked() ?? (() => {
      const el = chatCodeEligible({ ...t, status: "waiting" });
      return el.ok ? undefined : `The task is not one a chat agent may do (${el.why}).`;
    })();
    if (blocked) {
      if (t.runBy === "gemini-chat") this.chatRelease(t);
      t.note = `${blocked} The diff was not applied.`;
      await this.save();
      this.d.chatCodeChanged?.();
      return;
    }
    const check = checkChatDiff(c.diff, t, this.d.me);
    if (!check.ok) return this.chatRefuse(t, check.reason);
    const repo = this.repo();
    // A start like any other: claimed before the work folder is made, so two writers never apply one diff.
    const claim = await this.claimChatCode(t);
    if (!claim) return;
    try {
      await this.applyChatCode(c, t, repo, check.diff, wasRetry, claim);
    } catch (e) {
      // Not applied: the task is as before the claim. (Once applied, the run's own end decides.)
      if (claim.release()) await this.save();
      throw e;
    }
  }

  /**
   * Marks a diff's task as running under the queue file's lock and counts it for today.
   *
   * @returns Undefined when it must not be applied (changed meanwhile); else the claim.
   * @throws Error when the queue file cannot be written (nothing is changed).
   */
  private async claimChatCode(t: InboxTaskView): Promise<ChatClaim | undefined> {
    let claim: ChatClaim | undefined;
    await this.withSharedClaim(t, async () => (claim = await this.claimChatCodeHere(t)) !== undefined);
    return claim;
  }

  private async claimChatCodeHere(t: InboxTaskView): Promise<ChatClaim | undefined> {
    const { startedAt } = t;
    const tries = t.chat?.tries ?? 0;
    let before: InboxTaskView | undefined;
    const undo = () => {
      if (!before) return false;
      for (const k of Object.keys(t)) delete (t as unknown as Record<string, unknown>)[k];
      Object.assign(t, before);
      this.geminiChatToday().used = Math.max(0, this.geminiChatToday().used - 1);
      before = undefined;
      return true;
    };
    try {
      await this.underLock(() => {
        if (!this.saved.tasks.includes(t) || (t.status !== "waiting" && t.status !== "queued") || t.startedAt !== startedAt || (t.chat?.tries ?? 0) !== tries || this.geminiChatBlocked() || this.projectGone()) return;
        before = structuredClone(t);
        t.chat = { ...t.chat, tries, was: this.chatWas(t) };
        t.runBy = "gemini-chat";
        t.status = "running";
        t.note = "Applying the Gemini chat's diff…";
        this.geminiChatToday().used++;
      });
    } catch (e) {
      undo();
      throw e;
    }
    return before ? { release: undo, keep: () => void (before = undefined) } : undefined;
  }

  /** {@link doChatCode} after its claim: the work folder, the diff, the checks. */
  private async applyChatCode(c: CodeSubmission, t: InboxTaskView, repo: string, diff: string, wasRetry: boolean, claim: ChatClaim): Promise<void> {
    const main = await detectMainBranch(this.d.git, repo);
    const base = `refs/remotes/origin/${main}`;
    await fetchRepairing(this.d.git, repo, ["fetch", "--quiet", "--no-tags", "origin", `+refs/heads/${main}:${base}`], repairLog);
    const attempt = (t.chat?.tries ?? 0) + 1;
    const branch = `${branchFor(t, "gemini-chat")}${attempt > 1 ? "-r2" : ""}`;
    let wt: Awaited<ReturnType<typeof createSessionWorktree>>;
    try {
      if (!validBranchName(branch)) throw new Error("Bad branch name.");
      wt = await this.taskWorktree(repo, t, `gem-${t.id}-${attempt}`.slice(0, 60), branch, base);
    } catch (e) {
      claim.release();
      Object.assign(t, { status: "failed" as InboxStatus, endedAt: this.now(), note: `Could not make the work folder: ${(e as Error).message.slice(0, 200)}` });
      await this.save();
      await this.retryNoSpace(t);
      return;
    }
    const drop = async (): Promise<void> => {
      // A pooled folder is given back (detached, so its branch can go); any other is removed as before.
      if (!(await this.pool.release(wt.path))) {
        await removeWorktree(this.gitStrict, repo, wt.path, { force: true, onError: (e) => this.logRemovalFailure(wt.path, e) });
      }
      // The branch has no commit of its own yet: it goes with the folder.
      await this.d.git(repo, ["branch", "-D", wt.branch]).catch(() => undefined);
    };
    // The diff is kept in the worktree's own git folder (never staged, never in the commit).
    const gitDir = (await this.d.git(wt.path, ["rev-parse", "--absolute-git-dir"])).out.trim();
    const file = join(gitDir, "kesher-chat.diff");
    await writeFile(file, diff, "utf8");
    const dry = await this.d.git(wt.path, ["apply", "--check", "--whitespace=nowarn", "--", file]);
    if (dry.code !== 0) {
      await drop();
      claim.release();
      return this.chatRefuse(t, `The diff does not apply to the current main (${wasRetry ? "last try; " : ""}${this.chatSafeReason(dry.out, wt.path)}). Keep every context line exactly as shown in the files.`);
    }
    const done = await this.d.git(wt.path, ["apply", "--whitespace=nowarn", "--", file]);
    if (done.code !== 0) {
      await drop();
      claim.release();
      return this.chatRefuse(t, `The diff could not be applied (${this.chatSafeReason(done.out, wt.path)}).`);
    }
    await rm(file, { force: true }).catch(() => undefined);
    const baseSha = await runBaseCommit(this.gitStrict, repo, base, base).catch(() => wt.base);
    // Applied: from here the task is not put back.
    claim.keep();
    t.baseSha = baseSha;
    Object.assign(t, { status: "running" as InboxStatus, branch: wt.branch, startedAt: this.now(), steps: 0, checks: [], files: [], pushed: false, resultWritten: false, modelUsed: `Gemini chat${c.agent ? ` ${c.agent}` : ""}` });
    for (const k of ["endedAt", "note", "summary", "headSha", "diff", "modelFallback", "mayTrain", "retryAt", "plan", "decisions", "watchLog", "review"] as const) delete t[k];
    await this.save();
    this.d.chatCodeChanged?.();
    this.d.notify(fromHe("✧ Gemini צ'אט שלח שינוי", "✧ Gemini chat sent a change"), `${t.title} · ${wt.branch}`, { path: `#/task-inbox/${t.id}` });
    await this.installDeps(wt.path);
    await this.finish(t, wt.path, baseSha, repo, true, "");
    // Checks that failed: the one more try (with the failing checks as the reason), else it stays failed with them in its note.
    if ((t.status as InboxStatus) === "failed" && (t.checks ?? []).some((x) => !x.ok) && (t.chat?.tries ?? 0) < 1) {
      const why = (t.checks ?? []).filter((x) => !x.ok).map((x) => `${x.name}: ${x.note}`).join("; ");
      await this.chatRefuse(t, `Applied cleanly, but the checks failed (${this.chatSafeReason(why, wt.path)}).`);
    } else {
      t.chat = { agent: t.chat?.agent, tries: t.chat?.tries ?? 0, was: this.chatWas(t) };
      await this.save();
      this.d.chatCodeChanged?.();
    }
  }

  /**
   * The Gemini code lane for Tasks > Gemini code and the chat's `gemini_code_status` tool: the tasks a chat agent holds,
   * took or was refused, the agent letters and when each last asked for a task (chat-code-view.ts).
   *
   * @returns The view.
   */
  async chatCodeView(): Promise<ChatCodeView> {
    await this.current();
    return buildChatCodeView({ tasks: this.saved.tasks, seen: this.saved.chatAgents ?? {}, ...(this.geminiChatBlocked() ? { blocked: this.geminiChatBlocked()! } : {}), on: this.gchat.enabled, used: this.geminiChatToday().used, dailyCap: this.gchat.dailyCap, now: this.now() });
  }

  /**
   * The eligibility of a task about to be added by hand (the same rules as `kesher_next_code`).
   *
   * @param f - The form's fields.
   */
  async chatCodeCheck(f: ChatCodeFields): Promise<ChatCodeCheck> {
    await this.current();
    return checkChatCodeFields(f, this.s.forbiddenPaths);
  }

  /**
   * Adds a small code task for the Gemini chat agents by hand (Tasks > Gemini code). Refused with the reason when a chat
   * agent could not take it; otherwise added like "+ Task" with the executor Gemini code (its free key may take it first).
   *
   * @param f - The form's fields.
   * @returns The new task.
   */
  async chatCodeAdd(f: ChatCodeFields): Promise<InboxTaskView> {
    const c = await this.chatCodeCheck(f);
    if (!c.ok) throw fail(c.why, 400);
    return this.add({ title: f.title, goal: f.goal, executor: "gemini-code", risk: "low", check: f.check, maxFiles: f.maxFiles, paths: f.paths, kind: "code" });
  }

  /**
   * "Release": a task reserved for an agent letter goes back to the executor it had, at once (the same as an ended
   * reservation). The hub's own lease for that letter ends by its time.
   *
   * @param id - The task.
   */
  async chatCodeRelease(id: string): Promise<void> {
    await this.current();
    const t = this.find(id);
    if (t.runBy !== "gemini-chat" || t.status !== "waiting" || !t.chat?.agent) throw fail("This task is not reserved for a Gemini chat agent.", 409);
    this.chatRelease(t);
    t.note = "You released the Gemini chat's reservation; the task is back with its executor.";
    await this.save();
    this.d.chatCodeChanged?.();
  }

  /**
   * "Offer again": a task a chat agent failed twice (or whose checks failed) is offered to a chat agent once more, with
   * its refusal count cleared.
   *
   * @param id - The task.
   */
  async chatCodeReoffer(id: string): Promise<void> {
    await this.current();
    const t = this.find(id);
    if (t.status !== "failed" || !t.chat || t.chat.tries < 1) throw fail("Only a task a Gemini chat agent failed can be offered again.", 409);
    const was = this.chatWas(t);
    t.chat = { tries: 0, was };
    t.runBy = was;
    t.status = was === "local" || was === "opus" ? "queued" : "waiting";
    t.branch = branchFor(t, was);
    for (const k of ["endedAt", "failure", "lastFail", "summary", "headSha", "diff", "checks", "files", "pushed"] as const) delete t[k];
    t.note = "Offered to the Gemini chat agents again (you asked).";
    if (!chatCodeEligible({ ...t, status: "waiting" }).ok) t.note += " It is not eligible now, so it waits with its executor.";
    await this.save();
    this.d.chatCodeChanged?.();
  }

  /**
   * The autonomy loop's CI fix (autonomy.ts): a finished task whose pull request failed CI goes back once to the
   * executor that did it, continuing from its own branch (renamed `-partial` so resumeRef picks it up), with the
   * failing log excerpt at the top of its prompt.
   *
   * @param id - The task (done and pushed).
   * @param note - The failing log excerpt, already through the leak guard (cut to 4000 characters here).
   * @returns The task, waiting or queued again.
   */
  async ciFix(id: string, note: string): Promise<InboxTaskView> {
    await this.current();
    const t = this.find(id);
    if (t.status !== "done" || !t.pushed) throw fail("Only a finished, pushed task goes back for a CI fix.", 409);
    return this.sendBack(t, `CI failed on the pull request. Fix only what the log shows, then run the check again.\n${note.slice(0, 4000)}`, (to) => `CI failed on its pull request: back to ${EXECUTOR_NAMES[to]} once to fix it (from ${t.branch}).`);
  }

  /** Whether every commit a push of the task's branch would add passes the secrets scan and the path rules. */
  private async historyClean(repo: string, t: InboxTaskView, branch: string): Promise<boolean> {
    const base = t.baseSha ?? (await taskBaseRef(this.d.git, repo, t.base));
    const h = await runHistory(this.d.git, repo, base, `refs/heads/${branch}`, this.d.me);
    const thirdParty = !!t.byItself || t.model === RELAY_PIN || /ghostcli/i.test(t.modelUsed ?? "") || !!t.mayTrain;
    return !h.error && !h.found.length && !h.version && !checkPaths(h.files, { ...t, maxFiles: h.files.length }).outside.length && !(thirdParty && h.files.some(isSecurityFile));
  }

  /**
   * Puts a finished or partial task back to the executor that did it, continuing from its own branch (renamed
   * `-partial` so resumeRef picks it up) with a note at the top of its prompt: the CI fix (autonomy.ts) and the review
   * pane's "Ask for changes" (task-review.ts) both use it.
   *
   * @param t - The task (pushed).
   * @param handoffNote - The note the next run starts with.
   * @param taskNote - The task's own note, from the executor it goes to (the branch is already renamed when it runs).
   * @returns The task, waiting or queued again.
   */
  private async sendBack(t: InboxTaskView, handoffNote: string, taskNote: (to: InboxTaskView["runBy"]) => string): Promise<InboxTaskView> {
    const to = t.runBy;
    // A chat agent sent its diff once and is gone: its branch goes to the owner's review, not back for a CI fix.
    if (to === "gemini-chat") throw fail("A Gemini chat diff does not go back for another run; review its branch.", 409);
    if (to === "claude" || to === "codex") throw fail("This executor does not take a task back for another run.", 409);
    const repo = this.repoFolder();
    let branch = t.branch;
    if (repo && !branch.endsWith("-partial")) {
      const partial = `${branch}-partial`;
      if (validBranchName(partial) && (await this.d.git(repo, ["branch", "-m", branch, partial])).code === 0) {
        try {
          if (!(await this.historyClean(repo, t, partial))) throw new Error("not pushed");
          await pushRef(this.d.git, repo, partial, this.branch());
          branch = partial;
        } catch {
          await this.d.git(repo, ["branch", "-m", partial, branch]);
        }
      }
    }
    this.lines.remove(t.id);
    delete t.boardState;
    for (const k of ["retryAt", "autoRetried", "retryByItself", "runAsk", "endedAt", "quotaAskAt"] as const) delete t[k];
    t.branch = branch;
    t.status = to === "local" || to === "opus" ? "queued" : "waiting";
    t.handoff = { from: to, to, at: this.now(), branch, note: handoffNote };
    t.resultWritten = false;
    t.note = taskNote(to);
    await this.save();
    if (to === "antigravity") this.makeAsk(t);
    else if (to === "opencode") void this.pumpOpencode().catch(() => undefined);
    else if (to === "ghostcli") void this.pumpGhostcli().catch(() => undefined);
    else if (to === "gemini-code") void this.pumpGeminiCode().catch(() => undefined);
    else if (to === "gemini") void this.pumpGemini().catch(() => undefined);
    return t;
  }

  /**
   * The review pane of a task (task-review.ts): its changed files and the diff of its branch against its base.
   *
   * @param id - The task.
   * @param openPr - The number of its open pull request, when the caller knows one.
   */
  async review(id: string, openPr?: number): Promise<import("@kesher/shared").TaskReview> {
    await this.current();
    return readReview(this.d.git, this.repoFolder(), this.find(id), this.d.me, openPr);
  }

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
  async reviewDecide(id: string, decision: "approved" | "rejected" | "changes", by: string, o: { note?: unknown; prNumber?: number } = {}): Promise<InboxTaskView> {
    await this.current();
    const t = this.find(id);
    const why = decisionRefusal(t, decision);
    if (why) throw fail(why, 409);
    const at = this.now();
    if (decision === "changes") {
      const note = cleanChangeNote(o.note, this.d.me);
      await this.sendBack(t, `The owner reviewed your work and asks for changes. Do only this, then run the check again.\n${note}`, (to) => `Changes asked after review: back to ${EXECUTOR_NAMES[to]} once (from ${t.branch}).`);
      applyDecision(t, decision, by, at, { note });
    } else {
      applyDecision(t, decision, by, at, { ...(o.prNumber ? { prNumber: o.prNumber } : {}) });
      if (decision === "rejected") this.lines.remove(id);
    }
    await this.save();
    return t;
  }

  /**
   * Hands a task to another executor ("Who does it", and the quota card's "move to the local model" / "give back to
   * Claude"): it goes back in the queue for the new one, and its board item is opened again for it. A running task is
   * refused (the caller asks the user, then stops it first); a finished one only with `again` (the user said yes).
   *
   * @param id - The task.
   * @param to - The local model (self-work, through the board), Claude's Opus agent, or Antigravity (waits for Run).
   * @param o.again - Run a finished task again with the new executor (the user confirmed).
   */
  async reassign(id: string, to: "local" | "opus" | "antigravity" | "gemini" | "opencode" | "ghostcli" | "gemini-code" | "claude" | "codex", o: { again?: boolean } = {}): Promise<InboxTaskView> {
    await this.current();
    const t = this.find(id);
    if (t.status === "running" || t.status === "needs-approval") throw fail("Stop it first.", 409);
    if (t.status === "held") throw fail(HELD_FIRST, 409);
    if ((t.status === "done" || t.status === "partial") && !o.again) throw fail("It is done.", 409);
    if (to === "gemini" && t.kind !== "research") throw fail("Free Gemini does only research tasks.", 409);
    if (to === "opencode" && t.kind === "research") throw fail("OpenCode Go does only code tasks.", 409);
    // GhostCLI (Roee, 26.11): only tasks without sensitive content.
    if (to === "ghostcli") {
      const safe = safeForRelay(t);
      if (!safe.ok) throw fail(`Not for GhostCLI: ${safe.why}`, 409);
    }
    // Gemini code: only S/M code tasks without sensitive content (the free tier may train on prompts).
    if (to === "gemini-code") {
      if (t.kind === "research") throw fail("Gemini code does only code tasks.", 409);
      const safe = safeForTrainingProvider({ ...t, size: taskSize(t) }, GEMINI_CODE_SIZES);
      if (!safe.ok) throw fail(`Not for Gemini code: ${safe.why}`, 409);
    }
    if (to === "claude" && t.kind === "research") throw fail("Claude Code here does only code tasks.", 409);
    // Codex (ChatGPT Plus trial): only code tasks a relay and a service that may train may get (any size the setting allows).
    if (to === "codex") {
      if (!this.d.codex) throw fail("Codex is not available in this KesherAI.", 409);
      const may = codexMayTake(t, this.cx.takeHeavy);
      if (!may.ok) throw fail(`Not for Codex: ${may.why}`, 409);
    }
    this.lines.remove(id);
    delete t.unqueued;
    this.assignTo(t, to);
    await this.openBoardFor(t, to);
    await this.save();
    if (to === "antigravity") void this.pumpAntigravity().catch(() => undefined);
    // Antigravity asks "Run this?" on the PC and the phone, as for a new task.
    if (to === "antigravity" || (to === "claude" && this.cs.askRun)) this.makeAsk(t);
    if (to === "claude" && !this.cs.askRun) void this.pumpClaude().catch(() => undefined);
    if (to === "gemini") void this.pumpGemini().catch(() => undefined);
    if (to === "opencode") void this.pumpOpencode().catch(() => undefined);
    if (to === "ghostcli") void this.pumpGhostcli().catch(() => undefined);
    if (to === "gemini-code") void this.pumpGeminiCode().catch(() => undefined);
    if (to === "codex") void this.pumpCodex().catch(() => undefined);
    return t;
  }

  /** What "Who does it" changes on a task (its checks are {@link reassign}'s). */
  private assignTo(t: InboxTaskView, to: InboxTaskView["runBy"] & Parameters<TaskInbox["reassign"]>[1]): void {
    delete t.boardState;
    t.runBy = to;
    t.executor = to;
    // The user's own choice starts the count of quota moves again.
    delete t.moves;
    if (t.model && !this.offersModel(to, t.model)) delete t.model;
    delete t.retryAt;
    clearPrivacyBlock(t, to);
    t.status = to === "antigravity" || to === "gemini" || to === "opencode" || to === "ghostcli" || to === "gemini-code" || to === "claude" || to === "codex" ? "waiting" : "queued";
    // A partial attempt's branch stays: the next attempt continues from it (resumeRef).
    if (!(t.headSha && t.branch.endsWith("-partial") && (to === "opencode" || to === "ghostcli" || to === "gemini-code" || to === "antigravity" || to === "claude" || to === "codex"))) t.branch = branchFor(t, to);
    delete t.endedAt;
    delete t.runAsk;
    t.resultWritten = false;
    t.note = to === "ghostcli" ? "Runs on GhostCLI (its models, no sensitive content)." : to === "gemini-code" ? GEMINI_CODE_NOTE : to === "codex" ? CODEX_NOTE : to === "claude" ? this.claudeNote() : to === "opencode" ? opencodeNote(t, this.oc, false) : to === "gemini" ? "Runs by itself with the free Gemini key." : to === "local" ? "Self-work takes it from the task board." : to === "opus" ? OPUS_WAIT_NOTE : "Antigravity runs it after your Run.";
  }

  /** Opens the task's board item again, for its new executor. */
  private async openBoardFor(t: InboxTaskView, to: InboxTaskView["runBy"]): Promise<void> {
    if (t.boardId) await this.d.board?.change("roee", [{ op: "reopen", id: t.boardId }, { op: "edit", id: t.boardId, size: to === "local" ? "small" : "big", forKesher: to === "local" }]).catch(() => undefined);
  }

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
  async handToChat(id: string, who: string, open: () => Promise<string>): Promise<string> {
    await this.current();
    const t = this.find(id);
    if (t.status === "running" || t.status === "needs-approval") throw fail("Stop it first.", 409);
    const { status, startedAt } = t;
    let before: InboxTaskView | undefined;
    const undo = () => {
      if (!before) return;
      for (const k of Object.keys(t)) delete (t as unknown as Record<string, unknown>)[k];
      Object.assign(t, before);
    };
    try {
      await this.underLock(() => {
        if (!this.saved.tasks.includes(t) || t.status !== status || t.startedAt !== startedAt || t.note === MOVING_NOTE) return;
        before = structuredClone(t);
        Object.assign(t, { status: "skipped" as InboxStatus, endedAt: this.now(), note: MOVING_NOTE });
        delete t.runAsk;
      });
    } catch (e) {
      undo();
      throw e;
    }
    if (!before) throw fail("This task changed just now and was not moved.", 409);
    let chat: string;
    try {
      chat = await open();
    } catch (e) {
      undo();
      await this.save();
      throw e;
    }
    this.lines.remove(id);
    t.note = `Moved: to ${who} in the chat "${chat}"`.slice(0, 300);
    if (t.boardId) await this.d.board?.change("roee", [{ op: "block", id: t.boardId, result: t.note }]).catch(() => undefined);
    await this.save();
    return chat;
  }
}

/** How long OpenCode Go waits after a 429 that does not say (its plan's shortest window is 5 hours). */
/** The question a research run asks (Gemini's and GhostCLI's): the handoff note when it continues another agent's work, the title, the goal, the acceptance and what is out of scope. */
const researchQuestion = (t: Pick<InboxTaskSpec, "title" | "goal" | "acceptance" | "outOfScope"> & { handoff?: Pick<InboxHandoff, "note" | "branch"> }): string => (t.handoff ? handoffPromptHead(t.handoff) : "") + [t.title, t.goal, t.acceptance ? `Acceptance:\n${t.acceptance}` : "", t.outOfScope ? `Out of scope:\n${t.outOfScope}` : ""].filter(Boolean).join("\n\n");

/** A task's model, as shown on its card: GhostCLI's or the free service's name, else OpenCode Go. */
/** "HH:MM UTC" of a time, for notes written on the PC (the pages show their own local time from the number). */
const hhmmUtc = (ms: number): string => `${new Date(ms).toISOString().slice(11, 16)} UTC`;
/** The note of a task given to Gemini code. */
/** The note of a task that waits for Codex. */
const CODEX_NOTE = "Runs by itself with Codex on this PC (your ChatGPT plan; code tasks without sensitive content).";

/**
 * Whether Codex may take a task (the ChatGPT Plus trial, 14.12; the plan may train on what it is sent): a code task a
 * relay may get (`safeForRelay`: not high-risk, a path limit away from security areas, not marked sensitive) whose
 * paths and marks also pass the training-service rule (`safeForTrainingProvider`, any risk below high), small or
 * medium, or large too with "take heavy tasks".
 *
 * @param t - The task.
 * @param takeHeavy - Settings › Task inbox › Codex › take heavy tasks.
 * @returns `ok`, or `why` (English) and `sizeOnly` when only its size keeps it off (it then goes to Claude).
 */
export function codexMayTake(t: Pick<InboxTaskView, "kind" | "risk" | "allowedPaths" | "title" | "goal" | "check" | "maxFiles" | "size" | "sensitivity"> & Partial<Pick<InboxTaskView, "acceptance" | "forbiddenPaths">>, takeHeavy: boolean): { ok: true } | { ok: false; why: string; sizeOnly?: boolean } {
  if (t.kind === "research") return { ok: false, why: "Codex here does only code tasks" };
  const relay = safeForRelay(t);
  if (!relay.ok) return { ok: false, why: relay.why ?? "not safe for a relay" };
  if (touchesSecurity(t)) return { ok: false, why: "it touches security" };
  const size = taskSize(t);
  const train = safeForTrainingProvider({ ...t, risk: "low", size }, ["S", "M", "L"]);
  if (!train.ok) return { ok: false, why: train.why ?? "not safe for a service that may train" };
  if (size === "L" && !takeHeavy) return { ok: false, why: "a large task (Codex takes heavy tasks only when that setting is on)", sizeOnly: true };
  return { ok: true };
}

const GEMINI_CODE_NOTE = "Runs by itself with your free Gemini key (S/M code tasks, no sensitive content).";
const modelLabel = (model: string): string => `${relayProviderOf(model)?.name ?? freeProviderOf(model)?.name ?? "OpenCode Go"} · ${opencodeModelName(model).replace(/^ghostcli\//, "")}`;

/** How often the work loop runs the worktree sweep (session-worktrees.ts `sweepWorktrees`). */
const SWEEP_EVERY_MS = 3 * 3_600_000;
const GB = 1024 ** 3;
/**
 * Under this much free on the work folders' drive a cleanup starts (every few minutes and before a task), and idle
 * folders lose their packages: well before full, since parallel tasks each take several GB.
 */
export const TASK_CLEAN_BELOW = 60 * GB;
/** Under this much (after the cleanup) a task waits: a checkout, its packages and a build need it. */
export const TASK_MIN_FREE = 10 * GB;
const SPACE_CLEAN_GAP_MS = 10 * 60_000;
const SPACE_TICK_MS = 5 * 60_000;
/** A failure caused by a full drive (git, npm, cargo, Windows). */
const NO_SPACE = /ENOSPC|No space left on device|not enough space on the disk|\(os error 112\)/i;

/** Said while the cleanup is paused after drive errors. */
const CLEANUP_PAUSED_NOTE = "Cleanup paused after a drive error; it resumes by itself. Check the drive. / הניקוי בהשהיה אחרי תקלה בכונן, ויחזור לבד. כדאי לבדוק את הכונן.";

/**
 * The note of a task waiting for room on the work folders' drive: what the last cleanup freed and what is still there.
 *
 * @param free - The free bytes now.
 * @param o - `freed`: bytes the last cleanup freed; `folders`: work folders on the disk; `game`: a game runs.
 */
function taskSpaceNote(free: number, o: { freed: number; folders: number; game: boolean }): string {
  const gb = Math.floor(free / GB);
  const need = TASK_MIN_FREE / GB;
  const head = `Waiting for disk space: ${gb} GB free on the work folders' drive, ${need} GB needed.`;
  const headHe = `ממתינה למקום בדיסק: ${gb} GB פנויים בכונן של תיקיות העבודה, צריך ${need} GB.`;
  if (driveStopped()) return `${head} ${CLEANUP_PAUSED_NOTE}`;
  if (o.game) return `${head} Nothing is deleted while a game runs; the cleanup runs after it. / ${headHe} בזמן משחק לא נמחק כלום, הניקוי ירוץ אחריו.`;
  const freed = (o.freed / GB).toFixed(1);
  return `${head} The last cleanup freed ${freed} GB. Still on the drive: ${o.folders} work folders (running tasks, work not yet safe elsewhere, or recent ones) and files KesherAI does not delete. It starts by itself. / ${headHe} הניקוי האחרון פינה ${freed} GB. עדיין בכונן: ${o.folders} תיקיות עבודה (משימות שרצות, עבודה שעוד לא שמורה במקום אחר, או חדשות) וקבצים ש-KesherAI לא מוחק. המשימה תתחיל לבד.`;
}

/** A sync or loop look in flight longer than this is considered stuck and let go (its pumps are woken by the next tick). */
const STALE_SYNC_MS = 10 * 60_000;
/** A stop entry without a running task must stay so this long (over two looks) before the night check frees it. */
const ORPHAN_GRACE_MS = 5 * 60_000;

/** How many times one pump pass may pick the same task (a 429 sends it on to the next model, which is a new try). */
const MAX_TRIES_PER_PASS = 8;

/** Counts how often a pass picked each task, so one that cannot start stops being picked and the others get their turn. */
export class TryCounter {
  private readonly n = new Map<string, number>();

  /** @param max - The tries one task may have in a pass. */
  constructor(private readonly max: number) {}

  /** Counts one try of a task. @param id - The task id. */
  add(id: string): void {
    this.n.set(id, (this.n.get(id) ?? 0) + 1);
  }

  /** Whether the task has used all its tries. @param id - The task id. */
  spent(id: string): boolean {
    return (this.n.get(id) ?? 0) >= this.max;
  }
}

export const OPENCODE_LIMIT_MS = 5 * 3_600_000;

/** A run's note when the user stopped it: such a run is never handed to another agent. */
const USER_STOP = "Stopped by you.";

/** Suggest the other CLI for a failed task or one parked with Opus after a limit. */
export function codingAlternate(t: Pick<InboxTaskView, "codingRuns" | "runBy" | "status" | "movedFrom">): "claude" | "codex" | undefined {
  const last = t.codingRuns?.at(-1);
  if (!last || last.stopped || (last.status !== "failed" && last.status !== "deferred-quota")) return;
  const parked = t.runBy === "opus" && t.status === "waiting" && last.limited && t.movedFrom?.from === last.agent;
  if (!parked && (t.runBy !== last.agent || t.status !== last.status)) return;
  return last.agent === "codex" ? "claude" : "codex";
}

/** An OpenCode Go task's end, in Hebrew, for the notification. */
const OPENCODE_END_HE: Partial<Record<InboxStatus, string>> = { done: "סיים משימה", partial: "סיים חלקית", failed: "נכשל", "deferred-quota": "הגיע למגבלה" };

/** The same ends in English (ui-lang.ts). */
const OPENCODE_END_EN: Partial<Record<InboxStatus, string>> = { done: "finished a task", partial: "partly finished", failed: "failed", "deferred-quota": "reached its limit" };

/**
 * A task's request budget: the setting for a small task, half again for a medium one and twice for a large one (found
 * 25.11: medium tasks spent all 80 requests reading before their first edit, so nothing was saved).
 *
 * @param t - The task (its size).
 * @param base - The setting (default 80).
 * @returns The budget.
 */
export function requestBudget(t: { size?: string }, base = 80): number {
  return Math.round(base * (t.size === "L" ? 2 : t.size === "M" ? 1.5 : 1));
}

/**
 * Whether a new file is an agent's scratch output rather than work: a log or text dump at the top of the repo, or a file
 * named like one (`*-out.txt`, `*.log`, `*.tmp`, `output.txt`).
 *
 * @param path - The file, relative to the repo.
 */
export function isScratchFile(path: string): boolean {
  const name = path.split("/").pop() ?? "";
  // A file a broken shell redirect made (11.12: a PowerShell one-liner left "!hk.has(k)).sort()" at the top of the repo
  // and the whole run's work was lost): a name with code punctuation is never a real file of the project.
  if (/[()!|<>;&`$={}"']/.test(name)) return true;
  if (/\.(log|tmp|out|bak|orig|old)$/i.test(name) || /([-_.]out|output|stdout|stderr)\.txt$/i.test(name)) return true;
  // A copy an agent kept of a file it changed (26.11: "prev_llamacpp.test.ts" at the top blocked a whole task).
  if (/^(prev|old|orig|backup|bak|copy)[_-]|[_.-](prev|old|orig|backup|bak|copy)(\.[\w]+)?$/i.test(name.replace(/\.(test|spec)(?=\.[\w]+$)/i, ""))) return true;
  return !path.includes("/") && /\.txt$/i.test(name) && !/^(license|notice|readme|changelog|requirements|robots)/i.test(name);
}

/** How often the relay gets its small "are you there" message. */
const RELAY_PROBE_MS = 15 * 60_000;
/** A run's note or summary when the service refused the key (see {@link TaskInbox.requeueKeyRefused}). */
const KEY_REFUSED = /\b401\b|missing authorization|refused the key|unauthori[sz]ed/i;
/** The service's answer to a request that carried no key at all. */
const KEY_MISSING = /missing authorization/i;
/** How long GhostCLI rests after such an answer. */
const KEY_MISSING_REST_MS = 30 * 60_000;
/** How long a connection's model list / usage reading is reused (the page polls state()). */
const CONN_CACHE_MS = 30_000;
/** How long Claude Code's and Codex's install and sign-in check counts (ms). */
const PROGRAM_CHECK_MS = 10 * 60_000;
/** How often Antigravity's quota is read on the PC (a local request; the watchers poll every 1-5 minutes). */
const AG_QUOTA_MS = 5 * 60_000;
/** The shortest gap between two quota readings when Roee taps "Refresh now" (no powershell storm from taps). */
const AG_QUOTA_FRESH_MS = 20_000;

/**
 * The words of a task's end notice: "reached its limit" only when it was a limit; a task put off by an error (a free
 * model's 400, 25.11) says it was put off (the reason follows in the body).
 *
 * @param t - The task (its note).
 * @param status - How it ended.
 */
const endWord = (t: { note?: string }, status: InboxStatus): string =>
  status === "deferred-quota" && !/limit|quota|429|rate|too many/i.test(t.note ?? "") ? fromHe("נדחתה", "was put off") : fromHe(OPENCODE_END_HE[status] ?? status, OPENCODE_END_EN[status] ?? status);

/** How many times a failed task goes back to the queue by itself. */
const AUTO_RETRIES = 2;

/**
 * Whether a failure may be tried again by itself: not when a safety rule stopped it.
 *
 * @param note - Why it failed.
 */
export function retryable(note?: string): boolean {
  // "sign in again": the user has to sign in first (Codex, 14.12); a retry would only fail the same way.
  return !(note ?? "").startsWith(OWNER_HELD) && !RULE_STOP.test(note ?? "");
}

/** How long a research whose web search found nothing waits before its one retry (the engines' block cooldown). */
export const SEARCH_RETRY_MS = 30 * 60_000;
/** How many times a research whose web search found nothing waits and tries again before it fails. */
export const MAX_SEARCH_TRIES = 3;

/**
 * The wait before a research's next search try: 30 minutes, then 60, then 120.
 *
 * @param tries - How many times the search came back empty so far (1 = the first).
 */
export function searchBackoffMs(tries: number): number {
  return SEARCH_RETRY_MS * 2 ** Math.max(0, Math.min(tries, MAX_SEARCH_TRIES) - 1);
}

/**
 * Whether a research run's failure is only "the web search found nothing" and its one search retry is still unused.
 *
 * @param msg - The run's error (or the task's note).
 * @param searchRetry - The task's {@link InboxTaskView.searchRetry}.
 */
export function searchRetryDue(msg: string | undefined, searchRetry: InboxTaskView["searchRetry"]): boolean {
  return !searchRetry && !!msg?.includes(NO_SEARCH_START);
}

/**
 * Research tasks that failed only because the web search found nothing, before the search retry existed (0.6.496
 * and older), go back once: deferred, due at once, with their search retry marked as waiting. Called when the queue
 * is read, so such tasks rerun by themselves after an update.
 *
 * @param tasks - The queue's tasks.
 * @param now - The time (ms).
 * @returns The ids put back.
 */
export function requeueSearchFailures(tasks: InboxTaskView[], now: number): string[] {
  const back: string[] = [];
  for (const t of tasks) {
    if (t.status !== "failed" || (t.runBy !== "gemini" && t.runBy !== "ghostcli") || !searchRetryDue(t.note, t.searchRetry)) continue;
    Object.assign(t, { status: "deferred-quota" as InboxStatus, searchRetry: "waiting" as const, retryAt: now, resultWritten: false });
    t.note = `Back in the queue once: ${(t.note ?? "").slice(0, 300)} (the web search, not the model).`;
    delete t.endedAt;
    back.push(t.id);
  }
  return back;
}

/** The git error of a start that failed on a branch left by an earlier run (fixed in createSessionWorktree, 2026-11-30). */
const BRANCH_EXISTS = /a branch named '[^']+' already exists/;

/**
 * Tasks whose start failed only because their branch was left by an earlier run (2026-11-30: "fatal: a branch named
 * 'agy/…' already exists"): back to waiting once, marked so this happens only once. The caller puts them in their line.
 *
 * @param tasks - The saved tasks (changed in place).
 * @returns The ids put back.
 */
export function requeueBranchFailures(tasks: InboxTaskView[]): string[] {
  const back: string[] = [];
  for (const t of tasks) {
    if (t.branchRetried || !BRANCH_EXISTS.test(t.note ?? "") || !RUNNABLE.has(t.status)) continue;
    if (t.status === "failed") t.status = "waiting";
    t.branchRetried = true;
    t.resultWritten = false;
    delete t.endedAt;
    t.note = "Back in the queue once: its start failed on a branch left by an earlier run (fixed).";
    back.push(t.id);
  }
  return back;
}

/** The icon of a task's end notice. */
/** Which notification switch a run's end belongs to: a success is "done"; every other end (failed, partial, out of quota) is a failure. */
const endKind = (status: InboxStatus): RunNoteKind => (status === "done" ? "run-done" : "run-failed");

/**
 * The notification kind for a task run's end. A GhostCLI task always tells when it ends, even with "run finished" off
 * (Roee, 29.11: from GhostCLI he wants only "started" and "finished", no availability notes); others follow the switches.
 */
const runEndKind = (t: { runBy?: string }, status: InboxStatus): ReturnType<typeof endKind> | undefined => (t.runBy === "ghostcli" ? undefined : endKind(status));

const endIcon = (status: InboxStatus): string => (status === "done" ? "✓" : status === "deferred-quota" ? "⏸" : status === "partial" ? "◐" : "✕");

/**
 * Which privacy rule kept a task from the relay, as a short mark for its note (` [rule: scan:email address]`): the rule's
 * name only, never the text that matched, so a false positive can be found and fixed. Empty when no rule is found.
 *
 * @param t - The task (its fields are checked by `safeForRelay`).
 * @param prompt - The text that would be sent (checked by the privacy scan).
 * @param me - This computer's user name and home folder.
 */
export function relayRuleMark(t: Parameters<typeof safeForRelay>[0], prompt: string, me: { username?: string; home?: string } = {}): string {
  const safe = safeForRelay(t);
  if (!safe.ok) {
    const why = safe.why ?? "";
    const id = /high-risk/.test(why) ? "high-risk" : /no path limit/.test(why) ? "no-path-limit" : /sensitive or unlimited/.test(why) ? "sensitive-path" : /marked sensitive \(private data\)/.test(why) ? "private-data" : /marked sensitive|security topic/.test(why) ? "security-words" : "relay";
    return ` [rule: relay:${id}]`;
  }
  const hit = scanDiff(prompt.split("\n").map((l) => `+${l}`).join("\n"), me)[0];
  return hit ? ` [rule: scan:${hit.kind.replace(/[^\w .:/-]/g, "").slice(0, 40)}]` : "";
}

/**
 * Clears an old block when a task gets a new executor (r-20261220-64: a privacy stop of GhostCLI or Codex stayed on the
 * card after the task was reassigned to Claude Code). The classified failure always goes (it belonged to the old run);
 * the "did not succeed" line goes too when it was a privacy stop and the new executor runs on this PC (Claude Code,
 * Claude's own agent, self-work), where the relay's rule does not apply. The task's sensitivity mark stays.
 *
 * @param t - The task being reassigned.
 * @param to - The new executor.
 */
export function clearPrivacyBlock(t: InboxTaskView, to: string): void {
  delete t.failure;
  const local = to === "claude" || to === "opus" || to === "local";
  if (local && t.lastFail && /not sent to \w|looks sensitive|privacy scan|privacy guard|\[rule: (?:relay|scan):/i.test(t.lastFail.note)) delete t.lastFail;
}

/** Adds one stop's reason to the task's history, unless the newest entry already says it (a move quoting the run's error). */
export function keepStop(t: InboxTaskView, at: number, note: string): void {
  const last = t.stops?.at(-1);
  if (last && note.includes(last.note.slice(0, 160))) return;
  t.stops = [...(t.stops ?? []), { at, by: t.runBy, note: note.slice(0, 400) }].slice(-STOPS_KEPT);
}

/** Keeps why a run did not succeed on the task (its box shows it even after it goes back to the queue); a done run clears it. */
export function rememberFail(t: InboxTaskView, status: InboxStatus, at: number): void {
  if (status === "done") {
    delete t.lastFail;
    delete t.failedOn;
  } else {
    t.lastFail = { at, status, note: (t.note ?? "").slice(0, 400) || status };
    keepStop(t, at, t.lastFail.note);
  }
  stampFailure(t, at);
  // The executors that failed this task (not the user's own stop), for "failed on most providers".
  const who = t.runBy ?? t.executor;
  if (status !== "done" && isFailureStatus(status) && t.failure?.side !== "user" && !t.failedOn?.includes(who)) t.failedOn = [...(t.failedOn ?? []), who].slice(-10);
}

/** How many different executors must fail a task for it to count as "failed on most providers". */
export const FAILED_ON_MOST = 3;

/** The last failure's reason in one short line for the channel: the classified detail or code, never the raw note (it may hold paths). */
export function failureReason(t: Pick<InboxTaskView, "failure" | "status">): string {
  const f = t.failure;
  return (f ? `${f.code}${f.detail ? ` - ${f.detail}` : ""}` : t.status).slice(0, 140);
}

/**
 * A task that failed on most providers (at least {@link FAILED_ON_MOST} different executors) and that nothing will
 * run again goes to the Claude channel alone, with its id, the executors and the last failure. Once per task.
 *
 * @param t - The task after its failed run (and after the automatic retry decision).
 * @param send - The channel (absent: nothing is sent).
 * @param asked - The ids already sent (updated here).
 * @returns Whether a message was sent.
 */
export function sendFailedOnMost(t: InboxTaskView, send: ((kind: string, text: string) => void) | undefined, asked: Set<string>): boolean {
  if (!send || asked.has(t.id) || t.status !== "failed" || t.retryAt || (t.failedOn?.length ?? 0) < FAILED_ON_MOST) return false;
  asked.add(t.id);
  send("failed-on-most-providers", `Task ${t.id} "${t.title.slice(0, 80)}" failed on ${t.failedOn!.length} executors (${t.failedOn!.join(", ")}) and nothing will run it again. Last: ${failureReason(t)}`);
  return true;
}

/**
 * The lead-channel message of the stale-Run chain's `claude` step: the task's id, title and size only (never its prompt
 * or note, which may hold paths). A private or security-restricted task is named by its id and size alone: its title
 * stays on this computer (the lead reads the task itself through the PC connector).
 *
 * @param t - The Antigravity task that waited too long for the Run tap.
 * @param hours - How long it waited (the setting).
 * @param restricted - The task is private or security-restricted.
 * @returns The text for `kesher_lead_inbox`.
 */
export function staleLeadText(t: Pick<InboxTaskView, "id" | "title" | "size">, hours: number, restricted = false): string {
  return `Task ${t.id}${restricted ? "" : ` "${t.title.slice(0, 80)}"`}${t.size ? ` (${t.size})` : ""} waited over ${hours} h for the Run tap in Antigravity and no backup agent could take it. Take it in a session, or tap Run.`;
}

/**
 * A task routed to Claude Code (too big or too sensitive for the other executors) that the quota guard holds back
 * (a usage limit the CLI reported, today's task cap or the 5-hour / weekly threshold: code 429) goes to the Claude
 * channel as `task-too-big`, once per task, so the Claude lead can take it in a session, split it or move it.
 * Other blocks (off, not installed, another task running) are not sent: they are not about the task's size.
 *
 * @param t - The task that waits for Claude Code.
 * @param no - Why it cannot start now ({@link InboxRunner} `claudeBlocked`).
 * @param send - The channel (absent: nothing is sent).
 * @param asked - The keys already sent (updated here; shared with {@link sendFailedOnMost}, prefixed `big:`).
 * @returns Whether a message was sent.
 */
export function sendTooBigForClaude(t: Pick<InboxTaskView, "id" | "title" | "runBy" | "size">, no: { msg: string; code: number; until?: number } | undefined, send: ((kind: string, text: string) => void) | undefined, asked: Set<string>): boolean {
  const key = `big:${t.id}`;
  if (!send || !no || no.code !== 429 || t.runBy !== "claude" || asked.has(key)) return false;
  asked.add(key);
  const until = no.until ? ` It waits until ${new Date(no.until).toISOString().slice(0, 16).replace("T", " ")} UTC.` : "";
  send("task-too-big", `Task ${t.id} "${t.title.slice(0, 80)}"${t.size ? ` (${t.size})` : ""} is routed to Claude Code but the quota guard holds it: ${no.msg.slice(0, 160)}${until} Take it in a session, split it, or move it to another executor.`);
  return true;
}

/**
 * Where a task goes when its executor cannot take it (r-20261203-71): a task too large for its executor, or a Claude
 * Code task the quota guard holds (a usage limit, the 5-hour or weekly threshold: code 429), is handed to Claude instead
 * of failing or sitting deferred. A code task goes to Claude Code while nothing holds Claude Code (another task running
 * is not a hold); otherwise, and for research, it goes to Claude's own agent (`opus`, shown to the hub as executor
 * `claude`), which has no quota here. A task locked to "only this executor" and one already on Claude's own agent stay;
 * a Claude Code task stays for any block but the quota guard (off, not installed, not signed in: the user's to fix).
 *
 * @param t - The task (its kind, executor and lock).
 * @param hold - Why Claude Code cannot start a task now, ignoring another running task (undefined: it can).
 * @returns `claude` (Claude Code), `opus` (Claude's own agent), or undefined when the task stays.
 */
export function claudeHandoffTarget(t: Pick<InboxTaskView, "kind" | "runBy" | "onlyThis">, hold: { code: number } | undefined): "claude" | "opus" | undefined {
  if (t.onlyThis || t.runBy === "opus") return undefined;
  if (t.runBy === "claude") return hold?.code === 429 && (t.kind ?? "code") === "code" ? "opus" : undefined;
  return t.kind === "research" || hold ? "opus" : "claude";
}

/**
 * Records why a run did not succeed and on whose side (`t.failure`, task-failure.ts); a done run clears it. A failure
 * already recorded for this run is kept (a later note such as "Handed on from..." must not replace the real cause).
 *
 * @param t - The task, in its end status.
 * @param at - When it ended (ms).
 */
export function stampFailure(t: InboxTaskView, at: number): void {
  if (t.status === "done") {
    delete t.failure;
    return;
  }
  if (!isFailureStatus(t.status) || (t.failure && t.failure.at >= (t.startedAt ?? 0))) return;
  const f = classifyFailure({ status: t.status, runBy: t.runBy, ...(t.note ? { note: t.note } : {}), ...(t.stepLog ? { stepLog: t.stepLog } : {}), ...(t.checks ? { checks: t.checks } : {}), ...(t.files ? { files: t.files } : {}), ...(t.pushed !== undefined ? { pushed: t.pushed } : {}), ...(t.kind ? { kind: t.kind } : {}) }, at);
  if (f) t.failure = f;
}

/**
 * Classifies the failures of tasks saved before failures were tracked, once, from their saved notes.
 *
 * @param tasks - The saved tasks.
 * @param now - The time now (ms), for a task with no end time.
 * @returns How many tasks got a failure.
 */
export function backfillFailures(tasks: InboxTaskView[], now: number): number {
  let n = 0;
  for (const t of tasks) {
    if (t.failure || !isFailureStatus(t.status)) continue;
    stampFailure(t, t.endedAt ?? t.lastFail?.at ?? now);
    if (t.failure) n++;
  }
  return n;
}

/**
 * The body of a task's end notice: the task, its branch when pushed, and, when it did not finish, why (the note the
 * task card shows), so the phone never says less than the card (found on the phone: "reached its limit" with no reason).
 *
 * @param t - The task.
 * @param status - How it ended.
 * @returns The text.
 */
export function endBody(t: { title: string; pushed?: boolean; branch?: string; note?: string }, status: InboxStatus): string {
  const head = `${t.title}${t.pushed ? ` · ${t.branch}` : ""}`;
  const why = (status !== "done" || t.note?.startsWith("Done with a warning")) && t.note ? oneLanguage(t.note.replace(/\s+/g, " ").trim()) : "";
  return why ? `${head}\n${why.length > 160 ? `${why.slice(0, 159)}…` : why}` : head;
}

/**
 * The note an OpenCode Go task shows in the queue: the model it runs on, and why it went there.
 *
 * @param t - The task (its size and model).
 * @param oc - The OpenCode Go settings.
 * @param gap - It was routed there because Antigravity is out.
 */
export function opencodeNote(t: Pick<InboxTaskSpec, "size" | "model" | "maxFiles" | "risk">, oc: OpencodeSettings, gap: boolean): string {
  const name = opencodeModelName(opencodeModelFor({ ...t, size: taskSize(t) }, oc));
  return `Runs by itself on OpenCode Go · ${name}${gap ? " (Antigravity is out)" : ""}.`;
}

/** Whether a status is an end. */
function isEnded(s: InboxStatus): boolean {
  return s === "done" || s === "partial" || s === "failed" || s === "declined" || s === "deferred-quota" || s === "skipped";
}

/**
 * The second prompt to a research agent that ended without writing its report.
 *
 * @param report - The report's path in the worktree.
 */
export function researchNudge(report: string): string {
  return [
    `You ended without writing the report file ${report}. Write it now.`,
    "A refused step is not a reason to stop: use your file tools (read, list, search) and web search instead of shell commands.",
    "Write everything you found so far, mark the parts you could not finish as \"not done\", and save the file before you end.",
  ].join("\n");
}

/** The second prompt to a code agent that ended without changing any file. */
export function codeNudge(): string {
  return [
    "You ended without changing any file, so nothing was done. Continue the task now.",
    "A refused step is not a reason to stop: read and list files with your file tools (or Get-ChildItem / Get-Content without pipes), then write the changes the task asks for.",
    "End only when the files are changed, or explain in one line why the task cannot be done.",
  ].join("\n");
}

/**
 * Whether the agent changed anything in its worktree (tracked changes or new files); through the inbox's own git
 * runner (its line and light settings). A git error counts as a change (nothing is thrown away on a doubt).
 *
 * @param git - The inbox's git runner.
 * @param worktree - The task's folder.
 */
async function worktreeChanged(git: RunCmd, worktree: string): Promise<boolean> {
  const r = await git(worktree, ["status", "--porcelain"]).catch(() => ({ code: -1, out: "" }));
  return r.code !== 0 || r.out.trim().length > 0;
}

/** What counts as a change of a task for the connector's `since` (state, steps, executor, note, end). */
function changeSigOf(t: InboxTaskView): string {
  return `${t.status}|${t.steps ?? 0}|${t.runBy}|${t.note ?? ""}|${t.endedAt ?? 0}`;
}
