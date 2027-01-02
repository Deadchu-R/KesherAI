/**
 * Kesher Cloud hub, the PC side (docs/RESEARCH_LOG.md, "Kesher Cloud hub"). Off by default. When the user turns it on,
 * this PC pairs with the hub (a code approved on the hub page), then keeps one **outward** WebSocket: nothing listens
 * on the PC for the hub. It reports presence (busy, what it accepts, its agents), receives sealed tasks, puts each on
 * the existing task board (so the board and the bell notification are where the user sees them), acknowledges only
 * after that, and sends a short sealed result back when the board item is done or blocked.
 *
 * The hub never makes this PC run anything: a task becomes a board item like any other, under the board's own rules.
 * The device token and this PC's private key live in the encrypted config and are never logged or sent to a page.
 */
import { workLineReader } from "./one-list-inputs.js";
import { numberedTitle, promptOnlyRows, researchNumbers, type PromptInfo } from "./research-prompt-rows.js";
import { createHash } from "node:crypto";
import { hostname } from "node:os";
import WebSocket from "ws";
import {
  type ProviderQuota,
  cleanOptIn,
  connectorQueryStale,
  commandStale,
  type HubClaudeRunning,
  type HubClaudeSession,
  type ConnectorAnswer,
  type ConnectorQuery,
  estimateTaskSteps,
  packTimeLeft,
  type InboxEta,
  exportPrivateJwk,
  fitApprovals,
  HUB_LIMITS,
  partialPacer,
  packJson,
  OUTBOX_PARTS,
  type ResearchOutbox,
  generateHubKeys,
  importPrivateJwk,
  keyFingerprint,
  openEnvelope,
  ReplayGuard,
  packConnectorAnswer,
  sealMessage,
  syncPinger,
  workKindOf,
  type HubAgent,
  cleanAwayNote,
  cleanAblyKey,
  cleanHubProviders,
  cleanRelayKeys,
  type HubProvider,
  cleanSupabaseKey,
  cleanSupabaseUrl,
  configuredRelays,
  countUse,
  DEFAULT_OPT_IN,
  makeTransports,
  pairChannel,
  RelayRouter,
  useThisMonth,
  type BackupRelayKind,
  type RelayHealth,
  type RelayKeys,
  type RelayPath,
  type RelaySocket,
  type RelayTransport,
  type AwayNote,
  type AgentLabel,
  type AssignResult,
  type AssignTo,
  type HubCommandAction,
  type HubApproval,
  type HubAskNote,
  type HubBoardCommand,
  type HubCryptoKey,
  type DeviceFrame,
  type HubFrame,
  type HubInboxState,
  type HubInboxTask,
  type HubOptIn,
  type HubPresence,
  type InboxTaskView,
  type SealedBody,
  type SealedEnvelope,
  type TailscaleDirect,
  type TaskChatAnswer,
  type TaskChatAsk,
  unpackGeminiSubmission,
  researchIndexTitles,
  type CodeSubmission,
  type DesignSubmission,
  type ResearchSubmission,
} from "@kesher/shared";
import { CommandMemory } from "./hub-command-memory.js";
import { inboxRunId, type ActivityBatch, type AgentActivity } from "./agent-activity.js";
import type { KesherConfig } from "./config.js";
import { hubBoardSnapshot } from "./hub-board.js";
import { ConnectorDesk, type ConnectorDeps } from "./hub-connector.js";
import { TaskChatDesk, boardTasksOf, quotaLineOf, type TaskChatDeps } from "./hub-task-chat.js";
import { LeadDesk } from "./lead-chat.js";
import { parseHubDiag, type HubDiagSnapshot } from "./hub-diag.js";
import { pickRelay, relayList, type RelayProvider } from "./relay.js";
import type { TaskBoard } from "./task-board.js";

/** The hub part of KesherAI's config. */
export type HubSettings = KesherConfig["hub"];

/** A socket as this client uses it (the `ws` package in the app, a fake in tests). */
export interface HubSocket {
  send(text: string): void;
  close(): void;
  /** Drops a dead link at once, without the closing handshake (the watchdog); `close` when missing. */
  kill?(): void;
}

/** Callbacks a socket calls. */
export interface HubSocketEvents {
  open(): void;
  message(text: string): void;
  close(): void;
  /** Why the link failed (before `close`), e.g. "Unexpected server response: 401". */
  error?(message: string): void;
}

/** An approval waiting in a chat on this PC (sent to the phone through the relay). */
export interface PendingApproval {
  conversationId: string;
  requestId: string;
  title: string;
  tool: string;
  preview: string;
  reason: string;
  /** Who asks: a helper (sub-agent) by its task, or "Antigravity"; none for the chat's own agent. */
  who?: string;
  /** `run`: an "Run this task in Antigravity?" ask (one press, one run); otherwise an agent's step. */
  kind?: "tool" | "run";
  /** Whether the hub page may offer "Allow for a while" (the PC checks again when the answer comes). */
  forWhile?: boolean;
  /** Only the user may allow it, never a connected app (hub-approvals.ts `userOnlyApproval`); stays on this PC. */
  userOnly?: boolean;
  /** A background task's command step the owner may Edit before allowing it (the answer then carries `edited`). */
  editable?: boolean;
  /** The field a chat card's Edit answer may change (control-edit.ts), for the connector's `approve` `edit`. */
  editField?: string;
  /** When it was asked (ISO time). */
  at?: string;
  /** When the ask ends (ISO time); otherwise 30 minutes after `at` (the life of a sealed answer). */
  until?: string;
}

/** What the client needs from the app. */
export interface HubClientDeps {
  /** The cloud providers (with keys) this PC may lend the phone; sent sealed only when `hub.sendProviders` is on. */
  providers?: () => HubProvider[];
  /** A life sign of the lead session working through the cloud connector (hub-connector.ts). */
  leadSeen?: () => void;
  /** The live config section (changed in place, then saved with `persist`). */
  settings: () => HubSettings;
  persist: () => Promise<void>;
  board?: TaskBoard;
  /** A task for Antigravity also goes to the task inbox, where it waits for the user's Run (never started from here). */
  inbox?: (t: { taskId: string; title: string; spec: string }, boardId: string | undefined) => Promise<void>;
  /** Shows a notification on this PC (and its phone), like the rest of the app. */
  notify?: (title: string, body: string) => void;
  version: string;
  /** Whether this PC is busy now (self-work running, a heavy job). */
  busy?: () => boolean;
  /** The agents this PC has (a loaded model, Antigravity, a vendor session link). */
  agents?: () => HubAgent[];
  /** Approvals waiting in chats, and how to answer one. */
  approvals?: {
    pending(): PendingApproval[];
    /**
     * `from`: the device whose signed, sealed message carried the answer, and its kind as the hub lists it.
     * `forMinutes`: "Allow for a while" from the hub page (the app decides whether it applies; otherwise once).
     * `edited`: the owner's edited command for an editable step (checked again by the app's own policy).
     */
    answer(conversationId: string, requestId: string, decision: "allow" | "deny" | "clear", from?: { id: string; kind?: string }, forMinutes?: number, edited?: string): Promise<boolean>;
    /** A connected app's Edit of a chat's card: checked again by the gate, allowed once, or why not. */
    edit?(conversationId: string, requestId: string, edited: string): Promise<{ ok: boolean; text: string }>;
  };
  fetch?: typeof fetch;
  openSocket?: (url: string, on: HubSocketEvents) => HubSocket;
  /** The name shown on the hub until the user renames it. */
  deviceName?: string;
  /** Live agent activity (agent-activity.ts): Stop from the hub page reaches its runs, and it slows down when told to. */
  activity?: Pick<AgentActivity, "has" | "cancel" | "slowDown">;
  /** The task inbox's tasks (inbox-runner.ts), reported to the hub page's Tasks list as metadata. */
  inboxTasks?: () => Promise<InboxTaskView[]>;
  /** The Gemini reader's prompts (research-prompt-rows.ts): their numbers and rows go to the connector and the phone. */
  promptRows?: () => Promise<PromptInfo[]>;
  /** The night self-check's short summary (night-self-check.ts), returned by the connector's `kesher_night_report`. */
  nightReport?: () => Promise<string>;
  /**
   * Run or Cancel for a task-inbox task, pressed on the owner's paired phone or hub page (`from`: that verified
   * device). Returns whether it was done, or why not in a short line.
   */
  /** The inbox's "ask before the next task" settings per executor (reported with each task). */
  inboxAskNext?: () => { antigravity: boolean; local: boolean };
  /** `docs/WORK_LIST.md`, for the line of a task's work-list item on the phone's card. */
  workList?: () => Promise<string | undefined>;
  inboxCommand?: (action: HubCommandAction, taskId: string, from: { id: string; kind: string }, on?: boolean, note?: string) => Promise<{ ok: boolean; text: string }>;
  /** "Who does it" for a task or a work-list item, from the owner's phone or hub page (task-assign.ts). */
  assign?: (taskId: string, to: AssignTo, confirm: boolean) => Promise<AssignResult>;
  /** Sets a task's own model (the connector's `model` action). */
  setModel?: (taskId: string, model: string) => Promise<unknown>;
  /** The models Antigravity offers (names, inbox-models.ts `pickableModels`), sent with tasks that have not started. */
  inboxModels?: () => string[];
  /** Antigravity's quota on this PC now (antigravity-quota.ts), for its tasks' cards in the hub. */
  inboxAgQuota?: () => { left: number; resetAt?: number } | undefined;
  /** Picks the model of an Antigravity task ("" = the default for its kind), from the owner's phone or hub page. */
  inboxModel?: (taskId: string, model: string) => Promise<AssignResult>;
  /** Renames an agent run and sets its note, from the owner's phone or hub page (agent-labels.ts). */
  agentLabel?: (runId: string, label: AgentLabel, from: { id: string; kind: string }) => Promise<{ ok: boolean; text: string }>;
  /** Applies a board command (reopen, a higher priority, for self-work, a note) from the owner's phone or hub page (hub-board.ts). */
  boardCommand?: (taskId: string, cmd: HubBoardCommand) => Promise<{ ok: boolean; text: string }>;
  /** What is left of each provider this PC's agents use (provider-quotas.ts), for the hub page's Quotas section. */
  quotas?: () => Promise<ProviderQuota[]>;
  /** What Claude's helper agents did this week, from git (claude-work.ts), for the hub page's Agents' work list. */
  claudeWork?: () => Promise<{ sessions: HubClaudeSession[]; running?: HubClaudeRunning[] }>;
  /** Another device wrote to the owner's Google Drive (a bare `sync` ping): pull now (tasks-sync.ts). */
  onSync?: () => void;
  /**
   * "+ Task" for the Claude connector (inbox-runner.ts `add`): only reached while the `connector` opt-in is on
   * (hub-connector.ts).
   */
  addTask?: (t: { title: string; goal: string; executor: string; acceptance?: string; size?: string; kind?: string; risk?: string; check?: string; paths?: string[]; maxFiles?: number; priority?: string }) => Promise<InboxTaskView>;
  /** The task inbox settings' paths, for the connector's `kesher_add_code` (connector-code.ts). */
  codeLimits?: () => { allowedPaths: string[]; forbiddenPaths: string[] };
  /** The Designs tab's bulk copy for Gemini, for the connector's `kesher_batch_items` / `kesher_batch_plan` (gemini-batch.ts). */
  geminiBatch?: ConnectorDeps["geminiBatch"];
  /** The connector's research kinds, move and cancel (see {@link ConnectorDeps}). */
  researchModes?: ConnectorDeps["researchModes"];
  workItems?: ConnectorDeps["workItems"];
  planClaude?: ConnectorDeps["planClaude"];
  /** The time left and the deadline planner's data, as the task list carries them (for the hub page). */
  timeLeft?: () => Promise<InboxEta>;
  /** A task's review for `kesher_task` (read only; see {@link ConnectorDeps}). */
  review?: ConnectorDeps["review"];
  /** The "Model jobs" view (comfy-jobs.ts; see {@link ConnectorDeps}). */
  modelJobs?: ConnectorDeps["modelJobs"];
  /** KesherAI's tools for other apps (tool-exposure.ts; see {@link ConnectorDeps}). */
  tools?: ConnectorDeps["tools"];
  /** The PC's update for the connector's `kesher_updates` (connector-updates.ts). */
  updates?: ConnectorDeps["updates"];
  /** The connector's `kesher_ask`: one quick answer from a chat model (quick-ask.ts). */
  ask?: ConnectorDeps["ask"];
  /** `kesher_quick_large`: the one-off "large local model in the daytime" (ConnectorDeps.quickLarge). */
  quickLarge?: ConnectorDeps["quickLarge"];
  /** `kesher_usage_stop` (ConnectorDeps.usageStop). */
  usageStop?: ConnectorDeps["usageStop"];
  moveResearch?: ConnectorDeps["moveResearch"];
  cancelResearch?: ConnectorDeps["cancelResearch"];
  /** The connector's research queue entry (the Research tab's "New research"). */
  addResearch?: (r: { topic: string; ref?: string; deep: boolean }) => Promise<{ id: number; title: string; deep: boolean }>;
  /** The Task chat's other changes (hub-task-chat.ts): category, the weight in the order, bringing a skipped task back, and its action log file. */
  taskChatEdit?: Pick<TaskChatDeps, "setCategory" | "setPriority" | "unskip" | "logStore" | "addResearch" | "removeResearch" | "companion">;
  /**
   * The lead chat's context (lead-chat.ts): the project's docs (cached by the caller), the waiting research prompts and
   * the last Claude Code usage. Without it the lead chat still routes, with an empty context pack.
   */
  lead?: {
    docs?: () => Promise<{ handoff?: string; workList?: string; researchIndex?: string }>;
    research?: () => Promise<string[]>;
    claudeQuota?: () => Promise<import("@kesher/shared").ClaudeQuota | undefined>;
    /** Puts a request in the "for Claude" queue (lead-inbox.ts). */
    forClaude?: (kind: string, text: string) => void;
  };
  /**
   * The hub's Task chat (hub-task-chat.ts): a completion on the CPU pool's `chat` role, and whether that model is on
   * this PC. Without it the chat answers "no small chat model on this PC".
   */
  taskChat?: {
    complete: (messages: Array<{ role: "system" | "user" | "assistant"; content: string }>, o: { maxTokens: number; temperature: number; schema?: Record<string, unknown>; onText?: (soFar: string) => void; signal?: AbortSignal }) => Promise<string>;
    hasModel?: () => boolean;
  } & Pick<TaskChatDeps, "modelOffer" | "downloadModel">;
  /** Whether connected apps may answer approval cards (`mcpServer.allowApprovals`): the connector's `approve` needs it too. */
  allowApprovals?: () => boolean;
  /** One line to the app's log (the Claude connector notes each request here: op, task id, outcome). */
  log?: (line: string) => void;
  /**
   * A research result Gemini sent through the hub's submit-only connector (docs/GEMINI_MCP.md), put together and
   * checked again: it goes through the Gemini reader's save pipeline (gemini-reader.ts `submitted`). Untrusted text.
   */
  research?: (sub: ResearchSubmission) => Promise<unknown>;
  /**
   * A screen design Gemini sent with `kesher_submit_design` (docs/GEMINI_MCP.md, "Designs"), put together, checked and
   * sanitized again: saved under the data folder's design-proposals/ and rendered for review (design-proposals.ts).
   */
  design?: (d: DesignSubmission) => Promise<unknown>;
  /**
   * A diff a Gemini chat agent sent with `kesher_submit_code` (docs/GEMINI_MCP.md, "Code"): checked, applied on a `gem/*`
   * branch and pushed by the task inbox. It answers when the diff is taken in (the checks run on afterwards), so the hub
   * message is acked at once and a diff refused later comes back through the outbox as a retry.
   */
  code?: (c: CodeSubmission) => Promise<unknown>;
  /**
   * The research agents (docs/GEMINI_MCP.md, "Research agents"): `outbox` builds what the hub may hand out (the Gemini
   * reader's `researchOutbox`), `leases` takes the hub's lease events (its `leaseEvents`).
   */
  researchAgents?: { outbox: () => Promise<ResearchOutbox>; leases: (events: unknown) => Promise<unknown> };
  /**
   * The hub's diagnostics (`GET /api/diag`), fetched after a failed connect and every 10 minutes while connected;
   * the app saves them to `logs/hub-diag.json` and the newest error to `main.log` (hub-diag.ts).
   */
  saveDiag?: (snap: HubDiagSnapshot, reason: string) => void;
  /**
   * This PC's tailnet-only addresses (tailscale-watch.ts), sent in the hello so the owner's phones can reach the PC
   * directly when the hub is down (direct-path.ts). Undefined without Tailscale.
   */
  direct?: () => TailscaleDirect | undefined;
  /** The PC's last downtime (pc-alive.ts), told in the hello so the phone and the hub page show "the PC was down". */
  downtime?: () => import("@kesher/shared").DowntimeRecord | undefined;
  /** The quiet hours (and the clock's offset), told in the hello so the hub never sends its "PC offline" note inside them. */
  quiet?: () => import("@kesher/shared").QuietHint | undefined;
  /** Opens a backup relay's WebSocket (relay-transport.ts); by default the `ws` package. A fake in tests. */
  openRelaySocket?: (url: string) => RelaySocket;
  /** The clock for the relay failover (a fake in tests). */
  now?: () => number;
  /** Where the ids of phone commands already taken are kept across restarts. */
  commandsFile?: string;
}

/**
 * Why the link is not up, as a code the settings card words in Hebrew and English:
 * - `unreachable`: the hub did not answer (no internet, a wrong address, the hub is down).
 * - `refused`: the hub no longer knows this PC (removed on the hub page, or its token is gone): pair again.
 * - `socket`: the hub answered, but the live link (WebSocket) did not open or was cut; it retries by itself.
 * - `rate-limited`: too many tries for now; it retries by itself.
 * - `hub-error`: the hub answered with an error; it retries by itself.
 * - `dropped`: a message could not be opened and was dropped (the link itself is fine).
 * - `hub-limit`: the hub used up Cloudflare's daily storage quota; it tries again after 00:00 UTC (not every few minutes).
 */
export type HubErrorCode = "unreachable" | "refused" | "socket" | "rate-limited" | "hub-error" | "dropped" | "hub-limit";

/**
 * When to try again after the hub's daily quota ran out: a few minutes after the next 00:00 UTC (spread, so devices
 * do not all come at once).
 *
 * @param now - The time in ms.
 * @param jitter - 0..1 (default random).
 * @returns The time in ms.
 */
export function afterUtcMidnight(now: number, jitter = Math.random()): number {
  const next = new Date(now);
  next.setUTCHours(24, 0, 0, 0);
  return next.getTime() + 60_000 + Math.floor(jitter * 4 * 60_000);
}

/** What the settings card shows (never the token or the key). */
export interface HubStatus {
  enabled: boolean;
  url?: string;
  paired: boolean;
  connected: boolean;
  paused: boolean;
  optIn: HubOptIn;
  /** `hub.sendProviders`: whether this PC sends its cloud providers (with keys), sealed, to the owner's phones. */
  sendProviders: boolean;
  /** While pairing: the code to approve on the hub page, and this PC's key fingerprint to compare. */
  pairing?: { code: string; fingerprint: string; expiresAt: string };
  /** The other devices as the hub shows them (names and on/off). */
  devices: Array<{ id: string; name: string; kind: string; online: boolean }>;
  /** The last problem in English (kept for older pages), and its code for the card's own words. */
  lastError?: string;
  errorCode?: HubErrorCode;
  /** ISO times: when the live link last opened, and when the next try is (while it is down). */
  lastConnectedAt?: string;
  nextRetryAt?: string;
  /** The backup relays (Settings › Kesher Cloud › Backup relays): which have keys (never the keys themselves). */
  relays: { ably: boolean; supabase: boolean; supabaseUrl?: string };
  /**
   * Where this PC's sealed messages go now (relay-failover.ts), each backup relay's health, and this month's messages
   * per relay (counted here, for the 80% rule).
   */
  path: RelayPath;
  relayHealth: Partial<Record<BackupRelayKind, RelayHealth>>;
  relayUse: { month: string; ably: number; supabase: number };
}

/**
 * A change to the backup relays' keys from Settings: a text sets a field, "" or null clears it, a missing field stays.
 */
export interface RelayKeysChange {
  ablyKey?: string | null;
  supabaseUrl?: string | null;
  supabaseKey?: string | null;
}

const BEAT_MS = 45_000;
/** A ping every 30 s (the hub answers it without waking up); a link that heard nothing for 100 s is dead. */
const PING_MS = 30_000;
const DEAD_MS = 100_000;
/** How often the approvals waiting on this PC are compared with the last snapshot sent (in memory; sent only on change). */
const APPROVALS_MS = 3000;
/** The quotas snapshot (provider-quotas.ts) is read and, when it changed, sent at most this often. */
export const QUOTAS_MS = 2 * 60_000;
/** The agents' work list is read (a cheap cached git call) this often, and sent to phones when it changed or a phone came on. */
const CLAUDE_WORK_MS = 5 * 60_000;
/** An unchanged quotas snapshot is sent again after this, so the page's "read N min ago" stays true. */
const QUOTAS_REFRESH_MS = 10 * 60_000;
/** The hub's diagnostics are read this often while connected, and never more often than {@link DIAG_GAP_MS} after a failure. */
const DIAG_MS = 10 * 60_000;
const DIAG_GAP_MS = 60_000;
const MARK = /hub-task:([\w-]{1,64}):([\w-]{1,64})/;

/** How many of the newest inbox tasks are reported (older ones were reported when they changed). */
const INBOX_REPORTED = 40;

const INBOX_STATE: Record<InboxTaskView["status"], HubInboxState> = {
  waiting: "waiting",
  queued: "waiting",
  // Held (made from the work list): waits for Release on the PC.
  held: "waiting",
  // A free-Gemini task deferred by its quota is mapped to "deferred" in hubInboxTask; Antigravity's waits for Run.
  "deferred-quota": "waiting-run",
  running: "running",
  "needs-approval": "running",
  done: "done",
  partial: "partial",
  failed: "failed",
  declined: "failed",
  skipped: "failed",
  // In a provider's batch (batch-runner.ts): waiting, with "Waiting for the Batch API …" as its line (an older page knows "waiting").
  "waiting-batch": "waiting",
};

/**
 * A task-inbox task as the hub page lists it: metadata only (title, state, executor, branch, a short result), never
 * the task's text. Tasks that came from the hub are left out (the page that sent them already lists them).
 *
 * @param t - The task as the inbox keeps it.
 * @param now - The report time (ms).
 * @param order - Where it stands in the queue: its board item's priority (lower is more urgent) and its place among
 *   the waiting tasks (1 = next). Both optional; an older page ignores them.
 * @returns The report, or undefined when it is not reported.
 */
export function hubInboxTask(t: InboxTaskView, now: number, order: { priority?: number; queuePos?: number; askNext?: { antigravity: boolean; local: boolean }; models?: string[]; agQuota?: { left: number; resetAt?: number }; workItem?: string } = {}): HubInboxTask | undefined {
  if (t.from === "hub" || !/^[\w-]{1,64}$/.test(t.id)) return undefined;
  let state = INBOX_STATE[t.status];
  // An Antigravity task waiting on the PC waits for the user's Run; a local one waits for self-work.
  if (state === "waiting" && t.runBy === "antigravity") state = "waiting-run";
  // Only the Gemini route has its own "deferred" state (it retries by itself at the reset); other routes keep the old
  // mapping so a page that does not know it yet still lists the task.
  if (t.status === "deferred-quota" && t.runBy === "gemini") state = "deferred";
  // A local task the local agent has claimed on the board is running (the queue keeps it "queued" until it ends).
  if (state === "waiting" && t.runBy === "local" && t.boardState === "claimed") state = "running";
  const ended = state === "done" || state === "partial" || state === "failed";
  const result = (ended ? (t.status === "skipped" ? "Skipped." : t.status === "declined" || t.built ? t.note : (t.summary ?? t.note)) : t.status === "needs-approval" ? "Waits for an approval on the PC or the phone." : t.note)?.replace(/\s+/g, " ").trim().slice(0, 300);
  const going = (t.runBy === "antigravity" && (state === "running" || state === "waiting-run")) || ((t.runBy === "opencode" || t.runBy === "ghostcli" || t.runBy === "gemini-code" || t.runBy === "codex") && state === "running");
  return {
    taskId: t.id,
    title: (t.title || t.id).slice(0, 200),
    state,
    // GhostCLI is its own executor (27.11), so it shows as its own worker in the hub's agents list.
    executor: t.runBy === "opus" ? "claude" : t.runBy,
    from: t.from === "roee" || t.from === "self-work" ? t.from : "claude",
    // The branch shows once there is work on it (a started or ended run), never a planned name.
    ...(t.branch && (t.startedAt || ended) && t.status !== "declined" ? { branch: t.branch } : {}),
    ...(result ? { result } : {}),
    estSteps: estimateTaskSteps(t),
    ...(state === "running" && t.steps ? { steps: t.steps } : {}),
    ...(state === "running" && t.stepLog?.length ? { now: t.stepLog[t.stepLog.length - 1] } : {}),
    ...(state === "deferred" && t.retryAt ? { retryAt: t.retryAt } : {}),
    ...(going ? { runId: inboxRunId(t.id) } : {}),
    // The hub's "who works on what": the model, the board item and its priority, the queue place, what it is, when it
    // started and ended, and the one-line cause of a stop (never the task's text).
    ...(t.modelUsed || t.model ? { model: (t.modelUsed || t.model)!.slice(0, 60) } : {}),
    ...(t.boardId && /^[\w-]{1,64}$/.test(t.boardId) ? { boardId: t.boardId } : {}),
    ...(order.priority !== undefined ? { priority: order.priority } : {}),
    ...(order.queuePos && (state === "waiting" || state === "waiting-run") ? { queuePos: order.queuePos } : {}),
    ...(t.queued ? { lineAt: t.queued } : {}),
    ...(order.workItem ? { workItem: order.workItem.slice(0, 160) } : {}),
    ...(t.standing ? { standing: true } : {}),
    // The model picker's choices, only for an Antigravity task that has not started (a running one keeps its model).
    ...(order.models?.length && t.runBy === "antigravity" && ["waiting", "queued", "deferred-quota", "failed", "partial"].includes(t.status) ? { models: order.models.slice(0, 12) } : {}),
    ...(order.askNext && (t.runBy === "antigravity" || t.runBy === "local") ? { askNext: order.askNext[t.runBy] } : {}),
    // Rounded to 5%, so a small change does not send every card again.
    ...(order.agQuota && t.runBy === "antigravity" && !ended ? { agQuota: { left: Math.round(order.agQuota.left * 20) / 20, ...(order.agQuota.resetAt ? { resetAt: order.agQuota.resetAt } : {}) } } : {}),
    kind: workKindOf({ kind: t.kind, title: t.title, goal: t.goal }),
    ...(t.startedAt ? { startedAt: t.startedAt } : {}),
    ...(ended && t.endedAt ? { endedAt: t.endedAt } : {}),
    ...((state === "failed" || state === "deferred" || state === "partial") && result ? { cause: result.slice(0, 160) } : {}),
    at: now,
  };
}

/**
 * Checks a hub address: https, or http only for this computer (a local test hub).
 *
 * @param url - What the user typed.
 * @returns The address without a trailing slash, or undefined when it is not allowed.
 */
export function cleanHubUrl(url: string): string | undefined {
  try {
    const u = new URL(url.trim());
    const local = u.hostname === "localhost" || u.hostname === "127.0.0.1";
    if (u.protocol !== "https:" && !(u.protocol === "http:" && local)) return undefined;
    if (u.username || u.password || u.search || u.hash) return undefined;
    return `${u.origin}${u.pathname.replace(/\/+$/, "")}`;
  } catch {
    return undefined;
  }
}

/** The default socket: the `ws` package, outward only. */
function wsSocket(url: string, on: HubSocketEvents): HubSocket {
  const ws = new WebSocket(url, { handshakeTimeout: 15_000, maxPayload: 64 * 1024 });
  ws.on("open", () => on.open());
  ws.on("message", (data) => on.message(String(data)));
  ws.on("close", () => on.close());
  // A refused upgrade (a 500 from the hub, say): its status and the start of its body say why, instead of a bare status.
  ws.on("unexpected-response", (_req, res) => {
    let body = "";
    res.on("data", (c: Buffer) => {
      if (body.length < 300) body += c.toString("utf8");
    });
    const done = () => {
      on.error?.(`Unexpected server response: ${res.statusCode} ${body.replace(/\s+/g, " ").slice(0, 160)}`.trim());
      ws.terminate();
    };
    res.on("end", done);
    res.on("error", done);
  });
  ws.on("error", (e) => on.error?.(e.message));
  return { send: (t) => ws.send(t), close: () => ws.close(), kill: () => ws.terminate() };
}

/** The PC's link to the cloud hub. */
export class HubClient {
  private socket?: HubSocket;
  private connected = false;
  private stopped = true;
  private paused = false;
  private retry = 0;
  private retryTimer?: NodeJS.Timeout;
  private beatTimer?: NodeJS.Timeout;
  private diagTimer?: NodeJS.Timeout;
  private diagAt = 0;
  private pingTimer?: NodeJS.Timeout;
  private pollTimer?: NodeJS.Timeout;
  private approvalsTimer?: NodeJS.Timeout;
  /** When the hub was last heard from on the open link, when it last opened, and when the next try is. */
  private heardAt = 0;
  private connectedAt?: number;
  private retryAt?: number;
  private errorCode?: HubErrorCode;
  /** A ticket is being fetched (one try at a time), and which link is current (an old link's events are ignored). */
  private connecting = false;
  private gen = 0;
  private presence: HubPresence[] = [];
  private hubKey = "";
  private key?: Promise<{ privateKey: HubCryptoKey; publicKey: string }>;
  private readonly replay = new ReplayGuard();
  /** The phone commands taken, kept across restarts (see hub-command-memory.ts). */
  private readonly commands: CommandMemory;
  /**
   * Research parts waiting for the rest of their submission, by `subId`. Their envelopes are acked only once the whole
   * submission is saved: a PC that stops halfway gets every part again from the hub's queue when it reconnects.
   */
  private readonly researchParts = new Map<string, { parts: string[]; ids: string[]; at: number }>();
  /** The failover between the hub and the backup relays (relay-failover.ts). */
  private readonly router: RelayRouter;
  /** The backup relays' transports (one per configured relay, in failover order) and the keys they were made with. */
  private transports: RelayTransport[] = [];
  private transportsKey = "";
  /** Each paired phone's channel on the backup relays, and back (a channel only carries its own pair's messages). */
  private channelOf = new Map<string, string>();
  private peerOf = new Map<string, string>();
  private relaySyncing?: Promise<void>;
  /** When the relay use was last saved (it is counted on every message, saved at most every few minutes). */
  private useSavedAt = 0;
  /** The hash of the relay keys last sent to each phone (in memory: each phone gets them again after a restart). */
  private readonly relaysSent = new Map<string, string>();
  /** The providers snapshot each phone has had (a hash; the keys are not kept here). */
  private readonly providersSent = new Map<string, string>();
  /** The `hub.sendProviders` value the last send used (a change is noticed on the next beat). */
  private providersOn?: boolean;
  /** The last approvals snapshot sent (its request ids), and the online phones it went to. */
  private approvalsKey = "";
  private approvalsTo = new Set<string>();
  /** The last board snapshot sent (a hash of it) and the online phones it went to; the board is reported on change only. */
  private boardKey = "";
  private boardTo = new Set<string>();
  /** A hub that refused the board snapshot (an older hub) is not sent it again on this connection. */
  private boardOff = false;
  private boardSentAt = 0;
  private boardTimer?: NodeJS.Timeout;
  private boardRun?: Promise<void>;
  private boardAgain = false;
  /** The last quotas snapshot sent to all online phones (a hash without its read times), when, and to which phones. */
  private quotasKey = "";
  private quotasSentAt = 0;
  private quotasTo = new Set<string>();
  /** A hub that refused the quotas snapshot (an older hub) is not sent it again on this connection. */
  private quotasOff = false;
  private quotasTriedAt = 0;
  private quotasRun?: Promise<void>;
  private quotasAgain = false;
  private quotasTimer?: NodeJS.Timeout;
  /** The agents' work snapshot last sent (a hash), to which phones, and when. */
  private workKey = "";
  private workTo = new Set<string>();
  private workSentAt = 0;
  private workTimer?: NodeJS.Timeout;
  private pairing?: { code: string; fingerprint: string; expiresAt: number };
  private lastError?: string;
  private readonly fetch: typeof fetch;
  /** Relays that failed since the last good link (relay.ts): the next one in priority order is tried. */
  private readonly relayFailed = new Set<string>();
  /** `sync` pings, at most one per 5 seconds (the last one held back, never lost). */
  private readonly syncPings = syncPinger(() => {
    if (this.connected) this.send({ t: "sync" });
  });

  /** @param deps - Config, board, notifications and the outside calls. */
  constructor(private readonly deps: HubClientDeps) {
    this.router = new RelayRouter(deps.now ?? Date.now);
    this.commands = new CommandMemory(deps.commandsFile, deps.now ?? Date.now);
    this.fetch = deps.fetch ?? fetch;
    this.desk = new ConnectorDesk(
      {
        ...(deps.leadSeen ? { leadSeen: deps.leadSeen } : {}),
        ...(deps.inboxTasks ? { inboxTasks: deps.inboxTasks } : {}),
        ...(deps.promptRows ? { promptRows: deps.promptRows } : {}),
        ...(deps.nightReport ? { nightReport: deps.nightReport } : {}),
        ...(deps.quotas ? { quotas: deps.quotas } : {}),
        ...(deps.agents ? { agents: deps.agents } : {}),
        ...(deps.inboxCommand ? { inboxCommand: deps.inboxCommand } : {}),
        ...(deps.assign ? { assign: deps.assign } : {}),
        ...(deps.setModel ? { setModel: deps.setModel } : {}),
        ...(deps.addTask ? { addTask: deps.addTask } : {}),
        ...(deps.codeLimits ? { codeLimits: deps.codeLimits } : {}),
        ...(deps.addResearch ? { addResearch: deps.addResearch } : {}),
        ...(deps.geminiBatch ? { geminiBatch: deps.geminiBatch } : {}),
        ...(deps.researchModes ? { researchModes: deps.researchModes } : {}),
        ...(deps.workItems ? { workItems: deps.workItems } : {}),
        ...(deps.planClaude ? { planClaude: deps.planClaude } : {}),
        ...(deps.review ? { review: deps.review } : {}),
        ...(deps.moveResearch ? { moveResearch: deps.moveResearch } : {}),
        ...(deps.cancelResearch ? { cancelResearch: deps.cancelResearch } : {}),
        ...(deps.modelJobs ? { modelJobs: deps.modelJobs } : {}),
        ...(deps.tools ? { tools: deps.tools } : {}),
        ...(deps.updates ? { updates: deps.updates } : {}),
        ...(deps.ask ? { ask: deps.ask } : {}),
        ...(deps.quickLarge ? { quickLarge: deps.quickLarge } : {}),
        ...(deps.usageStop ? { usageStop: deps.usageStop } : {}),
        ...(deps.approvals ? { approvals: { pending: () => deps.approvals!.pending(), answer: (c, r, d, from, m) => deps.approvals!.answer(c, r, d, from, m), ...(deps.approvals.edit ? { edit: (c, r, e) => deps.approvals!.edit!(c, r, e) } : {}) } } : {}),
        ...(deps.allowApprovals ? { allowApprovals: deps.allowApprovals } : {}),
        ...(deps.log ? { log: deps.log } : {}),
      },
      deps.now ?? Date.now,
    );
    this.chat = new TaskChatDesk(
      {
        ...(deps.inboxTasks ? { inboxTasks: deps.inboxTasks } : {}),
        ...(deps.taskChat ? { complete: deps.taskChat.complete, ...(deps.taskChat.hasModel ? { hasModel: deps.taskChat.hasModel } : {}) } : {}),
        ...(deps.addTask ? { addTask: deps.addTask } : {}),
        ...(deps.assign ? { assign: deps.assign } : {}),
        ...(deps.inboxCommand ? { inboxCommand: deps.inboxCommand } : {}),
        ...(deps.taskChat?.modelOffer ? { modelOffer: deps.taskChat.modelOffer } : {}),
        ...(deps.taskChat?.downloadModel ? { downloadModel: deps.taskChat.downloadModel } : {}),
        ...deps.taskChatEdit,
        ...(deps.quotas ? { quotas: async () => (await deps.quotas!()).map(quotaLineOf) } : {}),
        ...(deps.log ? { log: deps.log } : {}),
      },
      deps.now ?? Date.now,
    );
    this.lead = new LeadDesk(
      {
        tasks: this.chat,
        gather: async () => {
          const [docs, research, quotas, tasks] = await Promise.all([deps.lead?.docs?.().catch((): { handoff?: string; workList?: string; researchIndex?: string } => ({})), deps.lead?.research?.().catch(() => []), deps.quotas?.().catch(() => []), deps.inboxTasks?.().catch(() => [])]);
          return { ...(docs?.handoff ? { handoff: docs.handoff } : {}), ...(docs?.workList ? { workList: docs.workList } : {}), ...(docs?.researchIndex ? { researchIndex: researchIndexTitles(docs.researchIndex) } : {}), tasks: boardTasksOf(tasks ?? []), research: research ?? [], quotas: (quotas ?? []).map(quotaLineOf) };
        },
        ...(deps.lead?.claudeQuota ? { claudeQuota: deps.lead.claudeQuota } : {}),
        ...(deps.lead?.forClaude ? { forClaude: deps.lead.forClaude } : {}),
        ...(deps.taskChat ? { complete: deps.taskChat.complete, ...(deps.taskChat.hasModel ? { hasModel: deps.taskChat.hasModel } : {}) } : {}),
        ...(deps.log ? { log: deps.log } : {}),
      },
      deps.now ?? Date.now,
    );
  }

  /** The lead chat (lead-chat.ts): the task chat plus routing to research, design, code and the Companion. */
  private readonly lead: LeadDesk;

  /** The hub's Task chat (hub-task-chat.ts): sealed from the owner's page, answered with the CPU pool's chat model. */
  private readonly chat: TaskChatDesk;

  /**
   * The same Task chat for KesherAI's own Tasks page (the dispatcher chat, WORK_LIST D5): the caller is the app itself
   * or a paired remote device, already checked by the server's auth. Same gates as from the hub (old asks, rate, one
   * model call at a time), same proposals and Apply.
   *
   * @param ask - The page's ask (checked with `parseTaskChatAsk`).
   * @param onPartial - Gets the model's reply so far while it writes (the page's "Writing…" bubble; task-chat-stream.ts).
   * @param signal - Aborted when the page closed: the CPU model stops writing.
   * @returns The answer.
   */
  taskChat(ask: TaskChatAsk, onPartial?: (text: string) => void, signal?: AbortSignal): Promise<TaskChatAnswer> {
    return this.chat.handle(ask, onPartial, signal);
  }

  /**
   * The lead chat "🧭 שיחת ניהול" for KesherAI's own page and a paired remote device: the same gates and confirm cards as
   * {@link HubClient.taskChat}, with each message routed to who should do it (lead-chat.ts).
   *
   * @param ask - The page's ask (checked with `parseTaskChatAsk`).
   * @param onPartial - Gets a model reply so far while it writes (the page's "Writing…" bubble; task-chat-stream.ts).
   * @param signal - Aborted when the page closed: the CPU model stops writing.
   * @returns The answer.
   */
  leadChat(ask: TaskChatAsk, onPartial?: (text: string) => void, signal?: AbortSignal): Promise<TaskChatAnswer> {
    return this.lead.handle(ask, onPartial, signal);
  }

  /**
   * One question of the Claude connector asked on this PC itself (KesherAI's own MCP server, for the Claude Desktop
   * extension): the same desk, allow-list, opt-in and rate limit as the hub's questions.
   *
   * @param q - The query (checked by parseConnectorQuery).
   * @returns The answer.
   */
  askConnector(q: ConnectorQuery): Promise<ConnectorAnswer> {
    return this.desk.answer(q, cleanOptIn(this.s.optIn).connector);
  }

  /** Whether "Claude connector may read and run" is on (the lead chat's channel to Claude uses the same switch). */
  connectorOn(): boolean {
    return !!cleanOptIn(this.s.optIn).connector;
  }

  /** The Claude connector's questions (hub-connector.ts): answered only while the `connector` opt-in is on. */
  private readonly desk: ConnectorDesk;

  /**
   * Tells the owner's other devices that this PC wrote to Google Drive, so they pull now instead of waiting for
   * their timers. Carries nothing; skipped while the link is down (the others' timers pull anyway).
   */
  pingSync(): void {
    if (this.connected) this.syncPings.ping();
  }

  private get s(): HubSettings {
    return this.deps.settings();
  }

  /** The backup relays' settings (filled in for a config saved before they existed). */
  private get relaysCfg(): HubSettings["relays"] {
    return (this.s.relays ??= {});
  }

  /** The relay in use now: the first in priority order that has not failed (today the one hub). */
  private get relay(): RelayProvider | undefined {
    return pickRelay(relayList(this.s), this.relayFailed);
  }

  /** The current relay's address (the hub address while there is only one). */
  private get relayUrl(): string | undefined {
    return this.relay?.url ?? this.s.url;
  }

  /** Marks the current relay as failed, so the next connect tries the next one (none yet: the same hub again). */
  private relayDown(): void {
    const r = this.relay;
    if (r && relayList(this.s).length > 1) this.relayFailed.add(r.id);
  }

  /**
   * Sends the hello again on an open link (this PC's Tailscale address changed), so the phones learn it now.
   */
  sayHello(): void {
    if (this.connected) this.send(this.helloFrame());
  }

  private helloFrame(): DeviceFrame {
    const direct = this.deps.direct?.();
    const down = this.deps.downtime?.();
    const quiet = this.deps.quiet?.();
    return { t: "hello", version: this.deps.version, platform: process.platform, busy: this.deps.busy?.() ?? false, optIn: cleanOptIn(this.s.optIn), agents: this.agents(), ...(direct ? { direct } : {}), ...(down ? { down } : {}), ...(quiet ? { quiet } : {}) };
  }

  /** @returns What the settings card shows (no secrets). */
  status(): HubStatus {
    const s = this.s;
    return {
      enabled: s.enabled,
      ...(s.url ? { url: s.url } : {}),
      paired: !!(s.token && s.deviceId),
      connected: this.connected,
      paused: this.paused,
      optIn: cleanOptIn(s.optIn),
      sendProviders: !!s.sendProviders,
      ...(this.pairing ? { pairing: { code: this.pairing.code, fingerprint: this.pairing.fingerprint, expiresAt: new Date(this.pairing.expiresAt).toISOString() } } : {}),
      devices: this.presence.filter((d) => d.id !== s.deviceId).map((d) => ({ id: d.id, name: d.name, kind: d.kind, online: d.online })),
      ...(this.lastError ? { lastError: this.lastError } : {}),
      ...(this.errorCode ? { errorCode: this.errorCode } : {}),
      ...(this.connectedAt ? { lastConnectedAt: new Date(this.connectedAt).toISOString() } : {}),
      ...(!this.connected && !this.stopped && this.retryAt ? { nextRetryAt: new Date(this.retryAt).toISOString() } : {}),
      path: this.relayOrder()[0] ?? "hub",
      relayHealth: Object.fromEntries(this.transports.map((t) => [t.kind, t.health()])),
      relayUse: useThisMonth(this.s.relayUse, this.now()),
      relays: { ably: !!this.relaysCfg.ablyKey, supabase: !!(this.relaysCfg.supabaseUrl && this.relaysCfg.supabaseKey), ...(this.relaysCfg.supabaseUrl ? { supabaseUrl: this.relaysCfg.supabaseUrl } : {}) },
    };
  }

  /** Records a problem (English for the log-free status, a code for the card's Hebrew and English). */
  private fail(code: HubErrorCode, text: string): void {
    this.errorCode = code;
    this.lastError = text;
  }

  // ---- settings ----

  /**
   * Sets the hub address. A different hub forgets the old pairing (its token belongs to the old hub).
   *
   * @param url - The address.
   */
  async setUrl(url: string): Promise<void> {
    const clean = cleanHubUrl(url);
    if (!clean) throw new Error("The hub address must start with https://");
    if (clean !== this.s.url) {
      this.stop();
      this.s.url = clean;
      delete this.s.token;
      delete this.s.deviceId;
      this.s.reported = [];
      await this.deps.persist();
    }
  }

  /**
   * Turns the hub link on or off.
   *
   * @param on - On or off.
   */
  async setEnabled(on: boolean): Promise<void> {
    this.s.enabled = on;
    await this.deps.persist();
    if (on) this.start();
    else this.stop();
  }

  /**
   * Changes what this PC accepts (tasks, local-model tasks, Antigravity tasks, vendor links) and tells the hub.
   *
   * @param change - The fields to change.
   */
  async setOptIn(change: Partial<HubOptIn>): Promise<void> {
    this.s.optIn = cleanOptIn({ ...this.s.optIn, ...change });
    await this.deps.persist();
    this.beat();
  }

  /**
   * Turns "send my cloud providers (with keys) to my paired phones" on or off. Off sends the empty list, so the
   * phones erase them (an offline phone gets it when it next appears).
   *
   * @param on - The new value.
   */
  async setSendProviders(on: boolean): Promise<void> {
    this.s.sendProviders = on;
    if (on) {
      // The owner turned it on: the phones they see now are the approved recipients (id and public key).
      const marked = (this.s.providerPhones ??= []);
      for (const d of this.presence) {
        if (d.kind !== "phone" || d.id === this.s.deviceId || !d.publicKey) continue;
        // The same id with a new key (a reinstall): keys never went there on their own; turning the switch off and on is
        // the owner's go-ahead, so the stale marker goes and the current key is recorded.
        const stale = marked.findIndex((m) => m.id === d.id && m.publicKey !== d.publicKey);
        if (stale >= 0) {
          marked.splice(stale, 1);
          this.providersSent.delete(d.id);
        }
        if (!marked.some((m) => m.id === d.id) && marked.length < 20) marked.push({ id: d.id, publicKey: d.publicKey });
      }
    }
    await this.deps.persist();
    void this.sendProviders().catch(() => undefined);
  }

  /**
   * Sets or clears the backup relays' keys (checked first; a bad one is refused with a short reason and nothing is
   * saved), then sends them sealed to the owner's phones, so they can use the same relays.
   *
   * @param change - The fields to set ("" or null clears one).
   */
  async setRelays(change: RelayKeysChange): Promise<void> {
    const next = { ...this.relaysCfg };
    const field = (name: keyof RelayKeysChange, clean: (v: unknown) => string | undefined, what: string) => {
      const v = change[name];
      if (v === undefined) return;
      if (v === null || v.trim() === "") return void delete next[name];
      const c = clean(v);
      if (!c) throw new Error(`That is not ${what}.`);
      next[name] = c;
    };
    field("ablyKey", cleanAblyKey, "an Ably API key (app.key:secret)");
    field("supabaseUrl", cleanSupabaseUrl, "a Supabase project URL (https://<project>.supabase.co)");
    field("supabaseKey", cleanSupabaseKey, "a Supabase anon key");
    this.s.relays = next;
    await this.deps.persist();
    this.relaysSent.clear();
    void this.sendRelays(true).catch(() => undefined);
    await this.syncRelays();
  }

  /** The backup relays' keys as the transports and the phones use them (only complete, well-formed ones). */
  relayKeys(): RelayKeys {
    const r = this.relaysCfg;
    return cleanRelayKeys({ ably: { key: r.ablyKey }, supabase: { url: r.supabaseUrl, anonKey: r.supabaseKey } });
  }

  /**
   * Sends the backup relays' keys, sealed, to each of the owner's online phones that has not had these keys yet (the hub
   * relays the envelope without being able to read it). Never to other kinds of device. Without keys nothing goes,
   * unless `force` (the keys were just cleared: the phones forget theirs).
   *
   * @param force - Send even when there are no keys.
   */
  async sendRelays(force = false): Promise<void> {
    if (!this.connected || !this.s.deviceId) return;
    const keys = this.relayKeys();
    if (!force && !Object.keys(keys).length) return;
    const hash = createHash("sha256").update(JSON.stringify(keys)).digest("base64url").slice(0, 16);
    const phones = this.presence.filter((d) => d.kind === "phone" && d.online && d.id !== this.s.deviceId && this.relaysSent.get(d.id) !== hash);
    for (const p of phones) if (await this.sendSealed(p.id, "relays", { type: "relays", keys, at: Date.now() }, HUB_LIMITS.approvalTtl)) this.relaysSent.set(p.id, hash);
  }

  /**
   * Sends the PC's cloud providers, sealed, to each online phone that has not had this snapshot yet. Only when the owner
   * turned on `hub.sendProviders`; turning it off sends an empty list so the phones forget them. Never to other kinds
   * of device, and never in the status or a log.
   *
   * The phones that ever received keys are kept in `hub.providerPhones` (device id and public key, never a key), so an
   * empty list also reaches a phone that was offline when the switch went off, or after this PC restarted: it is sent
   * when the phone next appears in presence, and the marker is dropped once it went. A phone no longer in presence was
   * unpaired or revoked on the hub (the hub cannot deliver to it), so its marker is dropped too.
   *
   * Pin: recipient public keys come from hub-supplied presence, and the pairing keeps no key of its own to compare
   * with, so the phones present when the owner turns the switch on are recorded with their key (a marker is not dropped
   * when the phone merely leaves presence), and sends (keys or forget) go only to presence that still shows that same
   * key. A hub that swaps a phone's key, or adds a phone later, gets nothing. `hub.providersPinOnFirstSend` restores the
   * old fallback (the first presence seen is trusted); it is off by default (see docs/WORK_LIST.md).
   */
  async sendProviders(only?: string, forget = false): Promise<void> {
    if (!this.connected || !this.s.deviceId || !this.deps.providers) return;
    const on = !!this.s.sendProviders && !forget;
    if (!forget) this.providersOn = on;
    const marked = (this.s.providerPhones ??= []);
    let changed = false;
    const items = on ? cleanHubProviders(this.deps.providers()) : [];
    const hash = createHash("sha256").update(JSON.stringify(items)).digest("base64url").slice(0, 16);
    const phones = this.presence.filter((d) => d.kind === "phone" && d.online && d.id !== this.s.deviceId && (!only || d.id === only) && this.providersSent.get(d.id) !== hash);
    for (const p of phones) {
      const mark = marked.find((m) => m.id === p.id);
      if (mark && mark.publicKey !== p.publicKey) continue;
      if (!items.length && !mark) continue;
      // Stricter default: keys go only to a phone whose key the owner approved (setSendProviders(true) records the phones
      // then in presence). The old trust-the-first-presence behaviour is behind `hub.providersPinOnFirstSend`.
      if (items.length && !mark && !this.s.providersPinOnFirstSend) continue;
      if (!(await this.sendSealed(p.id, "providers", { type: "providers", items, at: Date.now() }, HUB_LIMITS.approvalTtl))) continue;
      this.providersSent.set(p.id, hash);
      if (items.length && !mark) {
        marked.push({ id: p.id, publicKey: p.publicKey });
        changed = true;
      } else if (!items.length && mark) {
        marked.splice(marked.indexOf(mark), 1);
        changed = true;
      }
    }
    if (changed) await this.deps.persist().catch(() => undefined);
  }

  /**
   * Tells one phone to forget the providers it was sent (the owner unpaired it from here): at once when it is online,
   * otherwise its marker stays and the empty list goes when it next appears.
   *
   * @param id - The phone's device id.
   */
  async forgetPhone(id: string): Promise<void> {
    this.providersSent.delete(id);
    await this.sendProviders(id, true);
  }

  // ---- backup relays (relay-transport.ts, relay-failover.ts) ----

  private now(): number {
    return (this.deps.now ?? Date.now)();
  }

  /** Whether sealed messages can go out now: the hub's live link, or a healthy backup relay. */
  private get linked(): boolean {
    return this.connected || this.transports.some((t) => t.health().healthy);
  }

  /**
   * The devices to send to: the hub's presence while it is up; while it is down, the paired phones kept from it
   * (their keys), counted as on (the backup relays do not know who is on).
   */
  private get devices(): HubPresence[] {
    if (this.connected || this.presence.length) return this.presence;
    return (this.s.peers ?? []).map((p) => ({ id: p.id, name: "", kind: p.kind === "pc" ? "pc" : "phone", publicKey: p.publicKey, online: true, busy: false, agents: [], optIn: DEFAULT_OPT_IN }) as HubPresence);
  }

  /** The paths to try for the next message, best first. */
  private relayOrder(): RelayPath[] {
    return this.router.order(this.transports.map((t) => ({ kind: t.kind, healthy: t.health().healthy })), this.s.relayUse);
  }

  /** Counts messages on a backup relay (for the 80% rule) and saves the count at most every 5 minutes. */
  private countRelay(kind: BackupRelayKind, n: number): void {
    this.s.relayUse = countUse(this.s.relayUse, kind, n, this.now());
    if (this.now() - this.useSavedAt > 5 * 60_000) {
      this.useSavedAt = this.now();
      void this.deps.persist().catch(() => undefined);
    }
  }

  /**
   * Brings the backup relays in line with the settings and the paired phones: makes (or closes) the transports when
   * the keys change, keeps the phones' keys for a start while the hub is down, and listens on each pair's channel.
   * Runs once at a time; a call while it runs runs it again after.
   */
  syncRelays(): Promise<void> {
    const run = async () => {
      const keys = this.relayKeys();
      const on = !this.stopped && this.s.enabled && !!this.s.deviceId && configuredRelays(keys).length > 0;
      const key = on ? createHash("sha256").update(JSON.stringify(keys)).digest("base64url") : "";
      if (key !== this.transportsKey) {
        for (const t of this.transports) t.close();
        this.transports = [];
        this.transportsKey = key;
        if (on) {
          const openSocket = this.deps.openRelaySocket ?? ((url: string) => new WebSocket(url, { handshakeTimeout: 15_000, maxPayload: 128 * 1024 }) as unknown as RelaySocket);
          this.transports = makeTransports(keys, { openSocket, fetch: this.fetch, now: () => this.now() });
          for (const t of this.transports) t.onEnvelope((env, channel) => void this.fromRelay(t.kind, env, channel).catch(() => undefined));
        }
      }
      if (!on) return;
      // The phones' keys, kept while the hub lists them (not secret), so a start while the hub is down still works.
      if (this.presence.length) {
        const peers = this.presence.filter((d) => d.kind === "phone" && d.id !== this.s.deviceId).slice(0, 20).map((d) => ({ id: d.id, kind: d.kind, publicKey: d.publicKey }));
        if (JSON.stringify(peers) !== JSON.stringify(this.s.peers ?? [])) {
          this.s.peers = peers;
          await this.deps.persist();
        }
      }
      const own = (await this.ownKey()).privateKey;
      const channelOf = new Map<string, string>();
      for (const p of this.devices.filter((d) => d.kind === "phone" && d.id !== this.s.deviceId)) channelOf.set(p.id, this.channelOf.get(p.id) ?? (await pairChannel(own, p.publicKey)));
      this.channelOf = channelOf;
      this.peerOf = new Map([...channelOf].map(([id, ch]) => [ch, id]));
      for (const t of this.transports) {
        t.setChannels([...channelOf.values()]);
        t.connect();
      }
    };
    const next = (this.relaySyncing ?? Promise.resolve()).then(run, run);
    this.relaySyncing = next.catch(() => undefined);
    return next;
  }

  /**
   * An envelope from a backup relay: only one addressed to this PC, from the phone the channel belongs to, is opened
   * (and dropped by its id when the same one already came through another path).
   */
  private async fromRelay(kind: BackupRelayKind, env: SealedEnvelope, channel: string): Promise<void> {
    if (env.to !== this.s.deviceId || this.peerOf.get(channel) !== env.from) return;
    this.countRelay(kind, 1);
    await this.onEnvelope(env, false);
  }

  /**
   * Sends one sealed envelope on the best path now: the hub's live link, or a backup relay (the next one when a
   * publish fails).
   *
   * @param env - The envelope.
   * @returns The path it went on, or undefined when nothing took it.
   */
  private async route(env: SealedEnvelope): Promise<RelayPath | undefined> {
    for (const path of this.relayOrder()) {
      if (path === "hub") {
        if (!this.socket) continue;
        this.send({ t: "send", env });
        return "hub";
      }
      const t = this.transports.find((x) => x.kind === path);
      const channel = this.channelOf.get(env.to);
      if (!t || !channel) continue;
      // The ask note rides in the hub's Web Push only; the relays carry the envelope itself.
      const { note: _note, waiting: _waiting, ...plain } = env;
      if (await t.publish(channel, plain)) {
        this.countRelay(path, 2);
        return path;
      }
    }
    return undefined;
  }

  /** Forgets the pairing, the token and this PC's key (the device should also be revoked on the hub page). */
  async forget(): Promise<void> {
    // The phones that were sent providers are told to forget them while the link is still up (an offline one cannot be).
    if (this.s.providerPhones?.length) {
      this.providersSent.clear();
      await this.sendProviders(undefined, true).catch(() => undefined);
      this.s.providerPhones = [];
    }
    this.stop();
    delete this.s.token;
    delete this.s.deviceId;
    delete this.s.key;
    this.s.reported = [];
    this.s.enabled = false;
    this.key = undefined;
    this.pairing = undefined;
    await this.deps.persist();
  }

  // ---- keys and pairing ----

  /** This PC's key pair: made once and kept (encrypted) in the config. */
  private ownKey(): Promise<{ privateKey: HubCryptoKey; publicKey: string }> {
    this.key ??= (async () => {
      if (this.s.key) return importPrivateJwk(this.s.key);
      const k = await generateHubKeys(true);
      this.s.key = await exportPrivateJwk(k.privateKey);
      await this.deps.persist();
      return importPrivateJwk(this.s.key);
    })();
    return this.key;
  }

  /**
   * Leaves this computer's sealed address on the hub for one phone's topic (the address finder, link-beacon.ts;
   * Roee 12.12 "hub route"): the phone reads it there first, ntfy.sh only without a hub.
   *
   * @param topic - The phone's 40-hex topic (`kai…`, from beaconTopic).
   * @param sealed - The sealed address (sealLink).
   * @returns true when the hub kept it; false when there is no paired hub or it refused.
   */
  async postBeacon(topic: string, sealed: string): Promise<boolean> {
    if (!this.s.token || !this.relayUrl) return false;
    const r = await this.post("/api/beacon", { topic, sealed }, this.s.token).catch(() => undefined);
    return r?.status === 200;
  }

  private async post(path: string, body: unknown, token?: string): Promise<{ status: number; data: Record<string, unknown>; note?: string }> {
    const r = await this.fetch(`${this.relayUrl}${path}`, {
      method: "POST",
      headers: { "content-type": "application/json", ...(token ? { authorization: `Bearer ${token}` } : {}) },
      body: JSON.stringify(body ?? {}),
      signal: AbortSignal.timeout(15_000),
    });
    const text = await r.text().catch(() => "");
    try {
      return { status: r.status, data: (JSON.parse(text) ?? {}) as Record<string, unknown> };
    } catch {
      // Not JSON (Cloudflare's own error page, say): its first words go into the error text.
      return { status: r.status, data: {}, ...(text ? { note: text.replace(/<[^>]*>/g, " ").replace(/\s+/g, " ").trim().slice(0, 100) } : {}) };
    }
  }

  /**
   * The exact failing step as the error text: `ticket 503 hub-storage-limit`, `ticket 500 hub-unavailable: <message>`.
   *
   * @param step - What was being done (`ticket`, `rotate`, `ticket after rotate`).
   * @param r - The answer.
   * @returns The text.
   */
  private stepText(step: string, r: { status: number; data: Record<string, unknown>; note?: string }): string {
    const code = typeof r.data.error === "string" ? r.data.error.slice(0, 80) : "";
    const message = typeof r.data.message === "string" && !code.startsWith("hub-storage") ? r.data.message : (r.note ?? "");
    return `${step} ${r.status}${code ? ` ${code}` : ""}${message ? `: ${message.slice(0, 160)}` : ""}`;
  }

  /**
   * Fetches the hub's diagnostics (`GET /api/diag`) and hands them to the app to save. Quiet on any failure; after a
   * failed connect it runs at most once a minute (the hub limits it too).
   *
   * @param reason - Why now (`ticket 500 …`, `every 10 minutes`).
   * @param force - Skip the one-a-minute gap (the 10-minute timer).
   */
  private async fetchDiag(reason: string, force = false): Promise<void> {
    if (!this.deps.saveDiag || !this.s.token || !this.s.url) return;
    if (!force && Date.now() - this.diagAt < DIAG_GAP_MS) return;
    this.diagAt = Date.now();
    try {
      const r = await this.fetch(`${this.relayUrl}/api/diag`, { headers: { authorization: `Bearer ${this.s.token}` }, signal: AbortSignal.timeout(15_000) });
      if (r.status !== 200) return;
      const snap = parseHubDiag(await r.json().catch(() => undefined));
      if (snap) this.deps.saveDiag(snap, reason);
    } catch {
      // The hub is not answering: the failure itself is in lastError.
    }
  }

  /**
   * Starts pairing: the hub gives a code to approve on its page; this PC then polls until it is approved.
   *
   * @returns The code, this PC's key fingerprint (to compare on the hub page) and when the code expires.
   */
  async pair(): Promise<{ code: string; fingerprint: string; expiresAt: string }> {
    if (!this.s.url) throw new Error("Set the hub address first.");
    const key = await this.ownKey();
    const name = (this.deps.deviceName ?? hostname()).slice(0, 60) || "PC";
    const r = await this.post("/api/pair/start", { publicKey: key.publicKey, kind: "pc", name });
    if (r.status !== 200 || typeof r.data.code !== "string" || typeof r.data.pollSecret !== "string") throw new Error(typeof r.data.error === "string" ? r.data.error : "The hub did not start pairing.");
    const expiresAt = Date.now() + Number(r.data.expiresIn ?? 300) * 1000;
    this.pairing = { code: r.data.code, fingerprint: await keyFingerprint(key.publicKey), expiresAt };
    this.pollPairing(r.data.pollSecret, expiresAt);
    return { code: this.pairing.code, fingerprint: this.pairing.fingerprint, expiresAt: new Date(expiresAt).toISOString() };
  }

  private pollPairing(pollSecret: string, until: number): void {
    clearTimeout(this.pollTimer);
    const tick = async (): Promise<void> => {
      if (Date.now() > until) {
        this.pairing = undefined;
        return;
      }
      try {
        const r = await this.post("/api/pair/poll", { pollSecret });
        if (r.data.status === "paired" && typeof r.data.token === "string" && typeof r.data.deviceId === "string") {
          this.s.token = r.data.token;
          this.s.deviceId = r.data.deviceId;
          this.s.reported = [];
          this.pairing = undefined;
          this.lastError = undefined;
          this.errorCode = undefined;
          // Pairing is the user's "yes": the link turns on and connects now (it used to wait for the On switch,
          // so a freshly paired PC showed Off on the hub page).
          this.s.enabled = true;
          await this.deps.persist();
          this.start();
          return;
        }
        if (r.status >= 400 && r.status !== 429) {
          this.pairing = undefined;
          this.fail("hub-error", typeof r.data.error === "string" ? r.data.error : "Pairing ended.");
          return;
        }
      } catch {
        // The hub did not answer: try again on the next tick.
      }
      this.pollTimer = setTimeout(() => void tick(), 3000);
      this.pollTimer.unref?.();
    };
    void tick();
  }

  // ---- connection ----

  /**
   * Connects when it is on and paired (called when the app starts, after pairing and by the On switch). Already
   * running but waiting to retry: tries again now, from a short backoff.
   */
  start(): void {
    if (!this.s.enabled || !this.s.token || !this.s.url) return;
    if (!this.stopped) {
      if (this.connected || this.connecting || this.socket) return;
      clearTimeout(this.retryTimer);
      this.retry = 0;
      void this.connect();
      return;
    }
    this.stopped = false;
    void this.connect();
    void this.syncRelays().catch(() => undefined);
  }

  /** Disconnects and stops reconnecting. */
  stop(): void {
    this.stopped = true;
    this.gen++;
    clearTimeout(this.retryTimer);
    clearInterval(this.beatTimer);
    clearInterval(this.diagTimer);
    clearInterval(this.pingTimer);
    clearInterval(this.approvalsTimer);
    clearInterval(this.quotasTimer);
    clearTimeout(this.boardTimer);
    this.boardTimer = undefined;
    clearTimeout(this.inboxTimer);
    this.inboxTimer = undefined;
    clearTimeout(this.pollTimer);
    this.syncPings.cancel();
    this.socket?.close();
    this.socket = undefined;
    this.connected = false;
    this.router.hubClosed();
    this.retryAt = undefined;
    void this.syncRelays().catch(() => undefined);
  }

  /** Reconnects later: 1 s doubling to 5 minutes, with jitter. */
  private later(): void {
    if (this.stopped) return;
    clearTimeout(this.retryTimer);
    const base = Math.min(300_000, 1000 * 2 ** Math.min(this.retry++, 20));
    const wait = base / 2 + Math.random() * (base / 2);
    this.retryAt = Date.now() + wait;
    this.retryTimer = setTimeout(() => void this.connect(), wait);
    this.retryTimer.unref?.();
  }

  /** Reconnects at a set time (after the hub's daily quota resets); the backoff starts over then. */
  private laterAt(at: number): void {
    if (this.stopped) return;
    clearTimeout(this.retryTimer);
    this.retry = 0;
    this.retryAt = at;
    this.retryTimer = setTimeout(() => void this.connect(), Math.max(1000, at - Date.now()));
    this.retryTimer.unref?.();
  }

  /** Gets a one-use ticket (rotating the token when due), then opens the socket. */
  async connect(): Promise<void> {
    if (this.stopped || !this.s.token || !this.s.url || this.connecting || this.socket) return;
    this.connecting = true;
    try {
      await this.openLink();
    } finally {
      this.connecting = false;
    }
  }

  private async openLink(): Promise<void> {
    if (!this.s.token || !this.s.url) return;
    let ticket: string;
    try {
      let r = await this.post("/api/ticket", {}, this.s.token);
      if (this.stopped) return;
      if (r.status === 401 || r.status === 403) return this.lost("The hub no longer knows this PC. Pair it again.");
      if (r.status === 503 && r.data.error === "hub-storage-limit") {
        this.relayDown();
        this.router.hubFailed();
        this.fail("hub-limit", this.stepText("ticket", r));
        void this.fetchDiag(this.stepText("ticket", r));
        // The limit resets at 00:00 UTC, but the hub can still answer "limit" for a few minutes after it (2026-11-23:
        // a try at 00:02 waited a whole day). In the first hour after midnight, try again every 15 minutes instead.
        const now = Date.now();
        // Decided by the clock (not the jittered reset), so 01:00–01:05 UTC is never mistaken for the first hour.
        const firstHour = new Date(now).getUTCHours() === 0;
        return this.laterAt(firstHour ? now + 15 * 60_000 : afterUtcMidnight(now));
      }
      if (r.status === 503 && (r.data.error === "hub-storage-error" || r.data.error === "hub-unavailable")) {
        this.fail("hub-error", this.stepText("ticket", r));
        void this.fetchDiag(this.stepText("ticket", r));
        return this.later();
      }
      if (r.status === 503) {
        this.paused = true;
        return this.later();
      }
      if (r.status === 429) {
        this.fail("rate-limited", "Too many tries; trying again soon.");
        return this.later();
      }
      if (r.status !== 200 || typeof r.data.ticket !== "string") {
        // Cloudflare's 1101 (the Worker threw): fail over to the backup relays at once.
        if (/\b1101\b/.test(this.stepText("ticket", r))) this.router.hubFailed();
        this.fail("hub-error", this.stepText("ticket", r));
        void this.fetchDiag(this.stepText("ticket", r));
        return this.later();
      }
      if (r.data.rotateDue === true) {
        const rot = await this.post("/api/rotate", {}, this.s.token);
        if (rot.status === 200 && typeof rot.data.token === "string") {
          this.s.token = rot.data.token;
          await this.deps.persist();
          r = await this.post("/api/ticket", {}, this.s.token);
          if (r.status !== 200 || typeof r.data.ticket !== "string") {
            this.fail("hub-error", this.stepText("ticket after rotate", r));
            void this.fetchDiag(this.stepText("ticket after rotate", r));
            return this.later();
          }
        }
      }
      ticket = String(r.data.ticket);
    } catch {
      this.fail("unreachable", "The hub did not answer.");
      this.relayDown();
      return this.later();
    }
    if (this.stopped) return;
    const ws = `${(this.relayUrl ?? this.s.url).replace(/^http/, "ws")}/ws/device?ticket=${encodeURIComponent(ticket)}`;
    const open = this.deps.openSocket ?? wsSocket;
    let opened = false;
    const gen = ++this.gen;
    this.socket = open(ws, {
      open: () => {
        if (this.gen !== gen) return;
        opened = true;
        this.connected = true;
        this.paused = false;
        this.retry = 0;
        this.retryAt = undefined;
        this.lastError = undefined;
        this.errorCode = undefined;
        this.connectedAt = this.heardAt = Date.now();
        this.relayFailed.clear();
        this.router.hubOpen();
        this.send(this.helloFrame());
        clearInterval(this.beatTimer);
        this.beatTimer = setInterval(() => this.beat(), BEAT_MS);
        this.beatTimer.unref?.();
        // The hub's own problem log, read every 10 minutes while connected.
        clearInterval(this.diagTimer);
        this.diagTimer = setInterval(() => void this.fetchDiag("every 10 minutes", true), DIAG_MS);
        this.diagTimer.unref?.();
        clearInterval(this.pingTimer);
        this.pingTimer = setInterval(() => this.ping(), PING_MS);
        this.pingTimer.unref?.();
        // New approvals reach the hub page within seconds (compared in memory; a snapshot goes only when they change).
        this.approvalsKey = "";
        this.approvalsTo.clear();
        this.boardKey = "";
        this.boardTo.clear();
        this.boardOff = false;
        this.timeOff = false;
        this.timeKey = "";
        this.timeTo.clear();
        this.quotasKey = "";
        this.quotasSentAt = 0;
        this.quotasTo.clear();
        this.quotasOff = false;
        clearInterval(this.quotasTimer);
        this.quotasTimer = setInterval(() => {
          void this.reportQuotas().catch(() => undefined);
          void this.reportTimeLeft().catch(() => undefined);
        }, QUOTAS_MS);
        this.quotasTimer.unref?.();
        this.workKey = "";
        this.workTo.clear();
        clearInterval(this.workTimer);
        this.workTimer = setInterval(() => void this.reportClaudeWork().catch(() => undefined), CLAUDE_WORK_MS);
        this.workTimer.unref?.();
        clearInterval(this.approvalsTimer);
        this.approvalsTimer = setInterval(() => void this.sendApprovals().catch(() => undefined), APPROVALS_MS);
        this.approvalsTimer.unref?.();
      },
      message: (text) => {
        this.heardAt = Date.now();
        this.router.hubHeard();
        void this.onMessage(text).catch(() => undefined);
      },
      error: (message) => {
        if (opened) return;
        // "Unexpected server response: 500 {…}" is the upgrade being refused: name the step and the status.
        const m = /^Unexpected server response: (\d{3})\s*(.*)$/.exec(message);
        const text = m ? `socket upgrade ${m[1]}${m[2] ? `: ${m[2]}` : ""}` : `socket open failed: ${message.slice(0, 120)}`;
        this.fail("socket", text.slice(0, 220));
        void this.fetchDiag(text);
      },
      close: () => {
        if (this.gen !== gen) return;
        if (opened && !this.errorCode) this.fail("socket", "The live link was cut; reconnecting.");
        else if (!opened && !this.errorCode) {
          this.fail("socket", "socket closed before it opened");
          void this.fetchDiag("socket closed before it opened");
        }
        this.connected = false;
        this.router.hubClosed();
        clearInterval(this.beatTimer);
        clearInterval(this.diagTimer);
        clearInterval(this.pingTimer);
        clearInterval(this.approvalsTimer);
        clearInterval(this.quotasTimer);
        clearInterval(this.workTimer);
        clearTimeout(this.boardTimer);
        this.boardTimer = undefined;
        this.socket = undefined;
        this.later();
      },
    });
  }

  /**
   * Keeps the link honest: a ping the hub answers without waking up, and a link that heard nothing for a while (the
   * laptop slept, the network changed) is dropped so the reconnect starts, instead of looking connected forever while
   * the hub shows this PC as off.
   */
  private ping(): void {
    if (!this.connected || !this.socket) return;
    if (Date.now() - this.heardAt > DEAD_MS) {
      this.fail("socket", "The hub stopped answering on the live link; reconnecting.");
      const s = this.socket;
      (s.kill ?? s.close).call(s);
      return;
    }
    this.send({ t: "ping" });
  }

  /** The hub refused this PC: forget the token and stop. */
  private async lost(why: string): Promise<void> {
    this.stop();
    this.fail("refused", why);
    delete this.s.token;
    delete this.s.deviceId;
    await this.deps.persist();
  }

  private send(frame: unknown): void {
    try {
      this.socket?.send(JSON.stringify(frame));
    } catch {
      // Closing: the next connection sends again.
    }
  }

  private agents(): HubAgent[] {
    const all = this.deps.agents?.() ?? [];
    return this.s.optIn.reportLinks ? all : all.map(({ link: _link, ...a }) => a);
  }

  /**
   * Tells the hub this PC is going to sleep or shutting down (with what was running), or is back, so the phone
   * shows "the PC went to sleep" at once instead of waiting for a timeout. Sent only on a live link, and quick.
   * An older hub refuses the frame; that changes nothing.
   *
   * @param state - "asleep" or "awake".
   * @param note - What was running (counts only).
   */
  announceAway(state: "asleep" | "awake", note: AwayNote = {}): void {
    if (this.connected) this.send({ t: "away", state, note: cleanAwayNote(note) });
  }

  /**
   * The PC woke up (from the desktop app's resume): report back to the hub at once instead of waiting for the next
   * ping to find the old link dead. A link that heard nothing for longer than a ping slept with the PC: it is closed
   * and reconnected from the shortest backoff (the hub's "hello" clears the away mark and tells the phone). A link
   * waiting to retry tries now; a live one sends a heartbeat.
   */
  woke(): void {
    if (this.stopped) return;
    if (this.connected && this.socket && Date.now() - this.heardAt > PING_MS + 5000) {
      this.retry = 0;
      const s = this.socket;
      (s.kill ?? s.close).call(s);
      return;
    }
    if (this.connected) this.beat();
    else this.start();
  }

  /** The heartbeat: presence, then results and approvals to send. */
  beat(): void {
    if (!this.connected) return;
    if (this.providersOn !== undefined && this.providersOn !== !!this.s.sendProviders) void this.sendProviders().catch(() => undefined);
    this.send({ t: "beat", busy: this.deps.busy?.() ?? false, optIn: cleanOptIn(this.s.optIn), agents: this.agents() });
    void this.reportResults().catch(() => undefined);
    void this.sendApprovals().catch(() => undefined);
    void this.reportInbox().catch(() => undefined);
  }

  // ---- messages ----

  /**
   * One frame from the hub.
   *
   * @param text - The frame as received.
   */
  async onMessage(text: string): Promise<void> {
    let f: HubFrame;
    try {
      f = JSON.parse(text) as HubFrame;
    } catch {
      return;
    }
    switch (f.t) {
      case "welcome":
        this.hubKey = typeof f.hubKey === "string" ? f.hubKey : "";
        this.presence = Array.isArray(f.presence) ? f.presence : [];
        this.paused = f.paused === true;
        void this.reportInbox().catch(() => undefined);
        void this.reportBoard().catch(() => undefined);
        void this.reportQuotas().catch(() => undefined);
        void this.reportTimeLeft().catch(() => undefined);
        void this.reportClaudeWork().catch(() => undefined);
        // The hub may have restarted or the outbox changed while away: publish it again.
        void this.pushResearchOutbox(true).catch(() => undefined);
        // Each new link sends the relay keys again to the phones that are on (in case one lost its storage).
        this.relaysSent.clear();
        this.providersSent.clear();
        void this.sendRelays().catch(() => undefined);
        void this.sendProviders().catch(() => undefined);
        void this.syncRelays().catch(() => undefined);
        return;
      case "presence":
        this.presence = Array.isArray(f.presence) ? f.presence : [];
        // A phone that just paired gets the inbox's tasks too, and a phone that came on the approvals waiting now.
        void this.reportInbox().catch(() => undefined);
        void this.sendApprovals().catch(() => undefined);
        void this.reportBoard().catch(() => undefined);
        void this.reportQuotas().catch(() => undefined);
        void this.reportTimeLeft().catch(() => undefined);
        void this.reportClaudeWork().catch(() => undefined);
        void this.sendRelays().catch(() => undefined);
        void this.sendProviders().catch(() => undefined);
        void this.syncRelays().catch(() => undefined);
        return;
      case "pause":
        this.paused = f.paused === true;
        return;
      case "revoked":
        return this.lost("This PC was removed from the hub.");
      case "deliver":
        return this.onEnvelope(f.env);
      case "sync":
        return this.deps.onSync?.();
      case "refused":
        // Over the hub's rate (or the free plan's quota): live activity goes every 10 seconds for a while.
        if (f.code === "rate-limited") this.deps.activity?.slowDown();
        // An older hub does not know the board snapshot (it cannot read the frame): the board is not sent again on this link.
        if (f.code === "bad-frame" && Date.now() - this.boardSentAt < 10_000) this.boardOff = true;
        if (f.code === "bad-frame" && Date.now() - this.quotasTriedAt < 10_000) this.quotasOff = true;
        if (f.code === "bad-frame" && Date.now() - this.timeSentAt < 10_000) this.timeOff = true;
        return;
      default:
        return;
    }
  }

  /**
   * Seals live agent activity to every paired phone (the hub page and the phone's Cloud tab are phones) and sends it
   * in as few `agents` frames as fit. Only when this PC's opt-in reports activity; nothing is queued when offline
   * (the next batch carries the whole state again).
   *
   * @param batches - One batch per run, from {@link AgentActivity}.
   */
  async sendActivity(batches: ActivityBatch[]): Promise<void> {
    if (!this.connected || !this.s.deviceId || !cleanOptIn(this.s.optIn).reportActivity) return;
    const viewers = this.presence.filter((d) => d.kind === "phone" && d.id !== this.s.deviceId);
    if (!viewers.length || !batches.length) return;
    const key = (await this.ownKey()).privateKey;
    let envs: SealedEnvelope[] = [];
    let size = 0;
    const flush = () => {
      if (envs.length) this.send({ t: "agents", envs });
      envs = [];
      size = 0;
    };
    for (const b of batches) {
      for (const v of viewers) {
        const env = { ...(await sealMessage({ from: this.s.deviceId, to: v.id, kind: "agent_event", ttl: 3600 }, { type: "agent_event", runId: b.runId, state: b.state, events: b.events }, key, v.publicKey)), run: b.runId, n: b.events.length };
        const chars = JSON.stringify(env).length;
        if (chars > HUB_LIMITS.ctChars) continue;
        if (envs.length >= HUB_LIMITS.agentFrameEnvs || size + chars > HUB_LIMITS.frameChars - 500) flush();
        envs.push(env);
        size += chars;
      }
    }
    flush();
  }

  /** The sender's public key (a paired device, or the hub itself). */
  private senderKey(from: string): string | undefined {
    if (from === "hub") return this.hubKey || undefined;
    return this.devices.find((d) => d.id === from)?.publicKey;
  }

  /** Seals and sends a message to a device. */
  private async sendSealed(to: string, kind: SealedEnvelope["kind"], body: SealedBody, ttl?: number, waiting?: number, note?: HubAskNote, compress?: boolean): Promise<boolean> {
    const pub = this.senderKey(to);
    if (!pub || !this.s.deviceId) return false;
    const own = (await this.ownKey()).privateKey;
    const env = await sealMessage({ from: this.s.deviceId, to, kind, ...(ttl ? { ttl } : {}), ...(compress ? { compress } : {}) }, body, own, pub);
    // `approvals` only: the count in clear, for the hub's "N waiting for you" push (see SealedEnvelope.waiting).
    if (waiting !== undefined) env.waiting = waiting;
    // `approvals` only: the newest ask sealed to the same phone, for its notification with buttons (the hub copies
    // it into the push unread).
    if (note) env.note = await sealMessage({ from: this.s.deviceId, to, kind: "ask_note", ttl: HUB_LIMITS.approvalTtl }, { type: "ask_note", ask: note, waiting: waiting ?? 1 }, own, pub);
    return (await this.route(env)) !== undefined;
  }

  /**
   * One sealed envelope for this PC, from the hub or a backup relay.
   *
   * @param env - The envelope.
   * @param fromHub - It came from the hub (which waits for an ack); a relay's needs none.
   */
  private async onEnvelope(env: SealedEnvelope, fromHub = true): Promise<void> {
    if (!env || typeof env.id !== "string") return;
    const ack = () => {
      if (fromHub) this.send({ t: "ack", id: env.id });
    };
    const pub = this.senderKey(env.from);
    let body: SealedBody;
    try {
      if (!pub) throw new Error("unknown sender");
      body = await openEnvelope(env, (await this.ownKey()).privateKey, pub);
    } catch {
      // Not for this PC, changed on the way, or from a device the hub no longer lists: dropped (acked so it is not
      // sent again), never acted on.
      this.fail("dropped", "A message from the hub could not be opened and was dropped.");
      return ack();
    }
    // A research part seen before was not acked yet (see takeResearchPart): taken again, so a submission whose save
    // failed is put together and tried again when the hub sends it again. Its save is deduplicated by the reader.
    if (!this.replay.first(env.id, env.ttl) && body.type !== "research_part") return ack();
    if (body.type === "approval_answer" || body.type === "command" || body.type === "cancel") {
      const why = await this.refusal(env.id, body);
      if (why === "seen") return ack();
      if (why) {
        this.fail("dropped", `A command from the phone was not carried out. ${why}`);
        // The phone is told which one, by what it knows it as: the command, the approval asked, or the run stopped.
        const [commandId, taskId] = body.type === "command" ? [body.commandId, body.taskId] : body.type === "approval_answer" ? [body.requestId, body.conversationId] : [body.taskId, body.taskId];
        if (this.devices.find((d) => d.id === env.from)?.kind === "phone") await this.sendSealed(env.from, "command_result", { type: "command_result", commandId, taskId, ok: false, text: `Not done: ${why}` }, HUB_LIMITS.approvalTtl);
        return ack();
      }
    }
    switch (body.type) {
      case "task":
        await this.takeTask(env.from, body);
        return ack();
      case "cancel":
        // Stop on an agent card (a run of this PC), or a hub task's cancel (its board item).
        if (this.deps.activity?.has(body.taskId)) await this.deps.activity.cancel(body.taskId);
        else await this.cancelTask(env.from, body.taskId);
        return ack();
      case "approval_answer": {
        // The envelope opened with the sender's own key, so `from` is that paired device. Only the owner's phones (the
        // phone app and the hub page, both paired by a code the signed-in owner approved) answer approvals.
        const kind = this.devices.find((d) => d.id === env.from)?.kind;
        if (kind === "phone") await this.deps.approvals?.answer(body.conversationId, body.requestId, body.decision, { id: env.from, kind }, body.forMinutes, body.edited).catch(() => false);
        // The answered approval leaves the snapshot at once (not at the next check).
        void this.sendApprovals().catch(() => undefined);
        return ack();
      }
      case "research_part":
        // Only the hub seals these (the Gemini connector); a relay never carries them.
        if (env.from !== "hub" || !fromHub) return ack();
        return this.takeResearchPart(env.id, body);
      case "research_lease":
        // The research agents' lease events, from the hub only (research-agents.ts).
        if (env.from !== "hub" || !fromHub) return ack();
        await this.deps.researchAgents?.leases(body.events).catch(() => undefined);
        return ack();
      case "connector_query": {
        // Only the hub's own key opens this kind, and only through the hub's socket (a relay never carries it). The
        // desk refuses it while "Claude connector may read and run" is off; the answer goes to the hub only.
        if (env.from !== "hub" || !fromHub) return ack();
        const { type: _type, ...q } = body;
        // A query from long ago (replayed after a restart cleared the replay memory) is refused, never acted on.
        const stale = connectorQueryStale(q, (this.deps.now ?? Date.now)());
        // A quick answer (kesher_ask) may take up to 90 s: the envelope is acknowledged first, so the hub never holds it as undelivered.
        if (q.op === "ask") ack();
        const a = stale ? this.desk.refuse(q, stale) : await this.desk.answer(q, cleanOptIn(this.s.optIn).connector);
        const packed = await packConnectorAnswer(a);
        await this.sendSealed("hub", "connector_answer", packed.body, 60, undefined, undefined, packed.compress);
        if (q.op !== "ask") ack();
        return;
      }
      case "taskchat": {
        // The owner's paired phone or hub page only; the answer is sealed back to that device.
        const kind = this.devices.find((d) => d.id === env.from)?.kind;
        ack();
        if (kind !== "phone") return;
        const { type: _type, ...q } = body;
        // The model's reply so far goes to the same page while it writes (paced; live only, the answer replaces it).
        const pace = partialPacer(this.deps.now ?? Date.now);
        const from = env.from;
        const a = await this.lead.handle(q, (soFar) => {
          const text = pace(soFar);
          if (text) void this.sendSealed(from, "taskchat_partial", { type: "taskchat_partial", chatId: q.chatId, text }, 60).catch(() => undefined);
        });
        await this.sendSealed(env.from, "taskchat_answer", { type: "taskchat_answer", ...a }, HUB_LIMITS.approvalTtl);
        return;
      }
      case "command": {
        // Run / Cancel from the owner's paired phone or hub page only (the same check as an approval answer).
        const kind = this.devices.find((d) => d.id === env.from)?.kind;
        const failed = (e: Error) => ({ ok: false, text: e.message || "It did not work." });
        const r: AssignResult =
          kind !== "phone"
            ? { ok: false, text: "Only your phone or the hub page can do this." }
            : body.action === "assign" && body.model !== undefined
              ? !this.deps.inboxModel
                ? { ok: false, text: "This PC cannot pick a model from here yet." }
                : await this.deps.inboxModel(body.taskId, body.model).catch(failed)
            : body.action === "assign"
              ? !this.deps.assign || !body.to
                ? { ok: false, text: "This PC cannot give tasks to others yet." }
                : await this.deps.assign(body.taskId, body.to, body.confirm === true).catch(failed)
            : body.action === "board"
              ? !this.deps.boardCommand || !body.board
                ? { ok: false, text: "This PC cannot change its board from here yet." }
                : await this.deps.boardCommand(body.taskId, body.board).catch(failed)
            : body.action === "agent-label"
              ? !this.deps.agentLabel
                ? { ok: false, text: "This PC cannot name agents yet." }
                : await this.deps.agentLabel(body.taskId, body.label ?? {}, { id: env.from, kind }).catch(failed)
              : !this.deps.inboxCommand
                ? { ok: false, text: "This PC has no task inbox." }
                : await this.deps.inboxCommand(body.action, body.taskId, { id: env.from, kind }, body.on === true, body.note).catch(failed);
        if (kind === "phone") await this.sendSealed(env.from, "command_result", { type: "command_result", commandId: body.commandId, taskId: body.taskId, ok: r.ok, text: r.text.slice(0, 300), ...(r.ask ? { ask: r.ask } : {}) }, HUB_LIMITS.approvalTtl);
        return ack();
      }
      default:
        return ack();
    }
  }

  /**
   * Why a phone command is not carried out: `seen` (taken before; nothing to say), a line for the phone, or "" to
   * carry it out. The phone seals its send time with a command: one too old, or from too far ahead, is refused. A
   * deny or a stop is carried out even when it could not be written down.
   */
  private async refusal(id: string, body: Extract<SealedBody, { type: "approval_answer" | "command" | "cancel" }>): Promise<string> {
    const stale = "this was sent too long ago, or the phone's and PC's clocks differ. Check both clocks and try again.";
    if (commandStale(body.at, (this.deps.now ?? Date.now)())) return stale;
    const taken = await this.commands.take(id, body.at);
    if (taken === "seen") return "seen";
    if (taken === "old") return stale;
    const stops = body.type === "cancel" || (body.type === "approval_answer" && body.decision !== "allow");
    return taken === "unsaved" && !stops ? "the PC could not save it. Check the PC's disk and try again." : "";
  }

  /**
   * One part of a Gemini submission (research or a design). When the last part arrives the parts are put together, checked again
   * and handed to {@link HubClientDeps.research} or {@link HubClientDeps.design}; then all their envelopes are acked. A broken submission is dropped
   * (acked, logged), never acted on.
   */
  private async takeResearchPart(envId: string, p: { subId: string; part: number; parts: number; data: string }): Promise<void> {
    const t = (this.deps.now ?? Date.now)();
    // Halves older than 8 days (past the hub's 7-day queue) and more than 8 waiting submissions are dropped.
    for (const [k, v] of this.researchParts) if (t - v.at > 8 * 86_400_000) this.researchParts.delete(k);
    let entry = this.researchParts.get(p.subId);
    if (!entry || entry.parts.length !== p.parts) {
      if (!entry && this.researchParts.size >= 8) this.researchParts.delete(this.researchParts.keys().next().value!);
      entry = { parts: new Array<string>(p.parts).fill(""), ids: [], at: t };
      this.researchParts.set(p.subId, entry);
    }
    entry.parts[p.part] = p.data;
    if (!entry.ids.includes(envId)) entry.ids.push(envId);
    if (entry.parts.some((x) => !x)) return;
    this.researchParts.delete(p.subId);
    // Research and designs share the parts; the packed JSON says which it is (design-submit.ts).
    const sub = await unpackGeminiSubmission(entry.parts);
    if (!sub) this.deps.log?.("hub: a Gemini submission could not be read and was dropped");
    else {
      try {
        if (sub.kind === "design") await this.deps.design?.(sub.value);
        else if (sub.kind === "code") await this.deps.code?.(sub.value);
        else await this.deps.research?.(sub.value);
      } catch (e) {
        // Not acked: the hub sends it again on the next connect.
        this.deps.log?.(`hub: saving a Gemini ${sub.kind} submission failed: ${(e as Error).message}`);
        return;
      }
    }
    for (const id of entry.ids) this.send({ t: "ack", id });
  }

  /**
   * The hub's address while this PC is paired, for the Gemini batch copies that go by connector or by link
   * (gemini-batch-remote.ts); undefined when there is no paired hub (the batch then pastes the whole text).
   */
  batchLinkBase(): string | undefined {
    return this.s.url && this.s.token && this.s.deviceId ? this.s.url : undefined;
  }

  /**
   * Makes, revokes or reads this PC's Gemini connector on the hub (Settings › Kesher Cloud › "Connect Gemini").
   *
   * @param action - create (a new address; the old one stops), revoke, or status.
   * @returns The status; after create also the address to paste into Gemini (shown once). An error in words when the
   *   PC is not paired or the hub refused.
   */
  async geminiConnector(action: "create" | "revoke" | "status"): Promise<{ on: boolean; mine: boolean; createdAt?: number; lastAt?: number; submissions: number; url?: string; trace?: GeminiTraceRow[] } | { error: string }> {
    if (!this.s.token || !this.s.url) return { error: "Pair this PC with Kesher Cloud first." };
    const r = await this.post("/api/gemini-connector", { action }, this.s.token).catch((e: Error) => ({ status: 0, data: { error: e.message } as Record<string, unknown> }));
    if (r.status !== 200) return { error: typeof r.data.error === "string" ? r.data.error.slice(0, 200) : `The hub answered ${r.status}.` };
    const d = r.data;
    const num = (v: unknown) => (typeof v === "number" && Number.isFinite(v) ? v : undefined);
    const url = typeof d.url === "string" && /^https:\/\/[^\s]+\/mcp\/gemini\/[\w-]+$/.test(d.url) ? d.url : undefined;
    const trace = geminiTrace(d.trace);
    return { on: d.on === true, mine: d.mine === true, ...(num(d.createdAt) ? { createdAt: num(d.createdAt) } : {}), ...(num(d.lastAt) ? { lastAt: num(d.lastAt) } : {}), submissions: num(d.submissions) ?? 0, ...(url ? { url } : {}), ...(trace ? { trace } : {}) };
  }

  /** The last outbox published (its content without rev and time), so an unchanged one is not sent again. */
  private outboxSent = "";

  /**
   * Publishes the research agents' outbox to the hub (docs/GEMINI_MCP.md, "Research agents"): packed and cut like a
   * Gemini submission, each part sealed to the hub's own key (the hub hands the prompts out, so it opens them). Sent
   * only when it changed since the last one, unless `force` (a new link). The hub takes it only from the PC that made
   * the Gemini connector.
   *
   * @param force - Send even when it did not change.
   * @returns Whether it was sent.
   */
  async pushResearchOutbox(force = false): Promise<boolean> {
    const make = this.deps.researchAgents?.outbox;
    if (!make || !this.hubKey || !this.s.deviceId) return false;
    const ob = await make();
    const { rev: _rev, at: _at, ...content } = ob;
    const sig = JSON.stringify(content);
    if (!force && sig === this.outboxSent) return false;
    const parts = await packJson(ob);
    if (!parts || parts.length > OUTBOX_PARTS) return false;
    let ok = true;
    for (const [part, data] of parts.entries()) ok = (await this.sendSealed("hub", "research_outbox", { type: "research_outbox", rev: ob.rev, part, parts: parts.length, data }, 600)) && ok;
    if (ok) this.outboxSent = sig;
    return ok;
  }

  /** A task from the hub becomes a board item (once per task id), stored before the ack. */
  private async takeTask(from: string, t: Extract<SealedBody, { type: "task" }>): Promise<void> {
    const o = cleanOptIn(this.s.optIn);
    const allowed = o.acceptTasks && (t.executor !== "pc-local" || o.acceptLocal) && (t.executor !== "pc-antigravity" || o.acceptAntigravity);
    if (!allowed || !this.deps.board) {
      await this.sendSealed(from, "result", { type: "result", taskId: t.taskId, status: "blocked", text: "This PC does not take this kind of task (Settings > Cloud hub)." });
      return;
    }
    const board = await this.deps.board.read();
    const existing = board.tasks.find((x) => MARK.exec(x.details ?? "")?.[1] === t.taskId);
    let boardId = existing?.id;
    if (!existing) {
      const details = [t.spec, "", `Executor: ${t.executor}${t.executor === "pc-antigravity" ? " (waits for Run by hand)" : ""}`, `From the cloud hub: hub-task:${t.taskId}:${from}`].join("\n");
      const after = await this.deps.board.change("roee", [{ op: "add", title: t.title, details, size: t.executor === "pc-local" ? "small" : "big" }]);
      boardId = after.tasks.at(-1)?.id;
      this.deps.notify?.("A task from the cloud hub", t.title);
      if (t.executor === "pc-antigravity") await this.deps.inbox?.({ taskId: t.taskId, title: t.title, spec: t.spec }, boardId).catch(() => undefined);
    }
    await this.sendSealed(from, "progress", { type: "progress", taskId: t.taskId, line: `On this PC's task board as ${boardId ?? "?"}` });
  }

  /** A cancel from the phone: the board item is blocked (if it is not done yet). */
  private async cancelTask(from: string, taskId: string): Promise<void> {
    const board = this.deps.board;
    if (!board) return;
    const item = (await board.read()).tasks.find((x) => MARK.exec(x.details ?? "")?.[1] === taskId);
    if (!item || item.status === "done" || item.status === "blocked") return;
    await board.change("roee", [{ op: "block", id: item.id, result: "Cancelled from the cloud hub." }]);
    this.s.reported = [...this.s.reported, taskId].slice(-200);
    await this.deps.persist();
    await this.sendSealed(from, "result", { type: "result", taskId, status: "cancelled", text: "Cancelled." });
  }

  /** Sends back the result of hub tasks whose board item is now done or blocked (once each). */
  async reportResults(): Promise<void> {
    if (!this.deps.board || !this.linked) return;
    const reported = new Set(this.s.reported);
    let changed = false;
    for (const t of (await this.deps.board.read()).tasks) {
      const m = MARK.exec(t.details ?? "");
      if (!m || reported.has(m[1]!) || (t.status !== "done" && t.status !== "blocked")) continue;
      const sent = await this.sendSealed(m[2]!, "result", { type: "result", taskId: m[1]!, status: t.status, text: (t.result ?? "").slice(0, 4000) });
      if (!sent) continue;
      reported.add(m[1]!);
      changed = true;
    }
    if (changed) {
      this.s.reported = [...reported].slice(-200);
      await this.deps.persist();
    }
  }

  /**
   * Reports the task inbox to the owner's phones and the hub page (the Tasks list, marked "from Claude"): each task's
   * state, executor, branch and short result, sealed to each phone. Only what changed since the last report is sent;
   * a phone that is off gets it from the hub's queue when it comes on.
   */
  async reportInbox(): Promise<void> {
    // One report at a time; a call during one runs once more after it (so no change is missed or sent twice).
    if (this.inboxRun) {
      this.inboxAgain = true;
      return this.inboxRun;
    }
    this.inboxRun = (async () => {
      try {
        do {
          this.inboxAgain = false;
          await this.reportInboxOnce();
        } while (this.inboxAgain);
      } finally {
        this.inboxRun = undefined;
      }
    })();
    return this.inboxRun;
  }

  private inboxRun?: Promise<void>;
  private inboxTimer?: NodeJS.Timeout;

  /**
   * The task inbox changed (a task started, queued, ended, asked or lost its "Run this?" ask): reports the tasks and
   * the open asks to the phones and the hub page within a moment (changes in a row make one send, at most 250 ms
   * later), so a card never keeps offering Run after the task has started.
   */
  scheduleInbox(): void {
    if (this.inboxTimer) return;
    this.inboxTimer = setTimeout(() => {
      this.inboxTimer = undefined;
      void this.reportInbox().catch(() => undefined);
      void this.sendApprovals().catch(() => undefined);
    }, 250);
    this.inboxTimer.unref?.();
  }
  private inboxAgain = false;
  private workLines?: ReturnType<typeof workLineReader>;

  private async reportInboxOnce(): Promise<void> {
    if (!this.deps.inboxTasks || !this.linked || !this.s.deviceId) return;
    const phones = this.devices.filter((d) => d.kind === "phone" && d.id !== this.s.deviceId);
    if (!phones.length) return;
    const now = Date.now();
    const all = await this.deps.inboxTasks();
    const tasks = all.slice(-INBOX_REPORTED);
    const prompts = (await this.deps.promptRows?.().catch(() => undefined)) ?? [];
    const numbers = researchNumbers(prompts);
    // The board's priorities, and the queue order of the tasks that wait (the inbox lists them oldest first).
    const prio = new Map((await this.deps.board?.read().catch(() => undefined))?.tasks.map((b) => [b.id, b.priority]) ?? []);
    let place = 0;
    const sent = { ...this.s.inboxSent };
    let changed = false;
    // Read once for the whole report, not once per task (up to INBOX_REPORTED times, each a walk over the queue).
    const askNext = this.deps.inboxAskNext?.();
    this.workLines ??= this.deps.workList ? workLineReader(this.deps.workList) : undefined;
    const lineOf = this.workLines?.(tasks);
    const models = this.deps.inboxModels?.();
    const agQuota = this.deps.inboxAgQuota?.();
    let n = 0;
    for (const task of tasks) {
      const t = numbers.has(task.id) ? { ...task, title: numberedTitle(task.title || task.id, numbers.get(task.id)) } : task;
      // Let the connector's answers and the pages in between: a long report must not hold the loop for its whole length.
      if (++n % 25 === 0) await new Promise<void>((r) => setImmediate(r));
      const base = hubInboxTask(t, now);
      const waits = base?.state === "waiting" || base?.state === "waiting-run";
      const workItem = lineOf?.(t);
      const report = base && hubInboxTask(t, now, { ...(workItem ? { workItem } : {}), ...(agQuota ? { agQuota } : {}), ...(askNext ? { askNext } : {}), ...(models?.length ? { models } : {}), ...(t.boardId && prio.has(t.boardId) ? { priority: prio.get(t.boardId)! } : {}), ...(waits ? { queuePos: t.order?.rank ?? ++place } : {}) });
      if (!report) continue;
      const { at: _at, ...shape } = report;
      const hash = createHash("sha256").update(JSON.stringify(shape)).digest("base64url").slice(0, 16);
      for (const p of phones) {
        const key = `${p.id}/${report.taskId}`;
        if (sent[key] === hash) continue;
        if (!(await this.sendSealed(p.id, "inbox_task", { type: "inbox_task", ...report }, HUB_LIMITS.maxTtl))) continue;
        delete sent[key];
        sent[key] = hash;
        changed = true;
      }
    }
    const cancelled = new Set(prompts.filter((p) => p.cancelled).map((p) => `research-${p.id}`));
    // A prompt with no task of its own. A finished or cancelled one is sent only to end the card the phone has, or when
    // it finished in the last week.
    const researchRows = [...promptOnlyRows(prompts, new Set(all.map((t) => t.id))), ...[...cancelled].map((id) => ({ id, n: Number(id.slice(9)), title: `#${id.slice(9)}`, state: "cancelled" as const, deep: false, at: now, doneAt: undefined }))];
    for (const r of researchRows) {
      const report: HubInboxTask = { taskId: r.id, title: r.title.slice(0, 200), state: r.state === "cancelled" ? "done" : r.state, executor: "gemini", from: "claude", ...(r.state === "cancelled" ? { result: "Cancelled." } : r.chat ? { result: `Gemini: ${r.chat}`.slice(0, 300) } : {}), at: now };
      const { at: _at, ...shape } = report;
      const hash = createHash("sha256").update(JSON.stringify(shape)).digest("base64url").slice(0, 16);
      for (const p of phones) {
        const key = `${p.id}/${report.taskId}`;
        const recent = r.state === "done" && now - (r.doneAt ?? 0) < 7 * 86_400_000;
        if (sent[key] === hash || (report.state === "done" && !recent && !sent[key])) continue;
        if (!(await this.sendSealed(p.id, "inbox_task", { type: "inbox_task", ...report }, HUB_LIMITS.maxTtl))) continue;
        delete sent[key];
        sent[key] = hash;
        changed = true;
      }
    }
    if (changed) {
      // The newest 600 entries are kept (insertion order).
      this.s.inboxSent = Object.fromEntries(Object.entries(sent).slice(-600));
      await this.deps.persist();
    }
  }

  /**
   * Schedules a board report a moment from now (the board changed; several changes in a row make one report).
   * Called by the board's change listener: the board is never polled.
   */
  scheduleBoard(): void {
    if (this.boardTimer || !this.linked) return;
    this.boardTimer = setTimeout(() => {
      this.boardTimer = undefined;
      void this.reportBoard().catch(() => undefined);
    }, 1500);
    this.boardTimer.unref?.();
  }

  /**
   * Reports the shared task board to the owner's online phones and hub pages: one sealed snapshot (metadata only,
   * capped, see hub-board.ts) that replaces the last, sent when it changed and to a phone that just came on. Offline
   * phones get nothing (it would only queue on the hub); they get the current board when they come on.
   */
  async reportBoard(): Promise<void> {
    // One report at a time; a call during one runs once more after it.
    if (this.boardRun) {
      this.boardAgain = true;
      return this.boardRun;
    }
    this.boardRun = (async () => {
      try {
        do {
          this.boardAgain = false;
          await this.reportBoardOnce();
        } while (this.boardAgain);
      } finally {
        this.boardRun = undefined;
      }
    })();
    return this.boardRun;
  }

  private async reportBoardOnce(): Promise<void> {
    if (!this.deps.board || !this.linked || !this.s.deviceId || this.boardOff) return;
    const phones = this.devices.filter((d) => d.kind === "phone" && d.online && d.id !== this.s.deviceId);
    if (!phones.length) {
      this.boardTo.clear();
      return;
    }
    const board = await this.deps.board.read();
    const snap = hubBoardSnapshot(board);
    const key = createHash("sha256").update(JSON.stringify(snap)).digest("base64url").slice(0, 16);
    const changed = key !== this.boardKey;
    const to = changed ? phones : phones.filter((p) => !this.boardTo.has(p.id));
    this.boardKey = key;
    this.boardTo = new Set(phones.map((p) => p.id));
    if (!to.length) return;
    const at = Date.now();
    this.boardSentAt = at;
    for (const p of to) await this.sendSealed(p.id, "board", { type: "board", rev: board.rev, ...snap, at }, HUB_LIMITS.approvalTtl);
  }

  /**
   * Sends the time left to the owner's online phones and hub pages: when it changed (at most every 5 minutes), and at
   * once to a phone that just came on.
   */
  async reportTimeLeft(): Promise<void> {
    if (!this.deps.timeLeft || !this.linked || !this.s.deviceId || this.timeOff || this.timeBusy) return;
    const phones = this.devices.filter((d) => d.kind === "phone" && d.online && d.id !== this.s.deviceId);
    for (const id of this.timeTo) if (!phones.some((p) => p.id === id)) this.timeTo.delete(id);
    const fresh = phones.filter((p) => !this.timeTo.has(p.id));
    if (!phones.length || (!fresh.length && Date.now() - this.timeSentAt < 5 * 60_000)) return;
    this.timeBusy = true;
    try {
      const eta = await this.deps.timeLeft();
      if (!eta.rollup) return;
      const snap = packTimeLeft(eta.rollup, eta.plan);
      const at = Date.now();
      // Clock times and the reading's time move every minute and are not a change.
      const key = createHash("sha256").update(JSON.stringify(snap, (k, v: unknown) => (k === "etaAt" || k === "at" ? 0 : v))).digest("base64url").slice(0, 16);
      const to = key !== this.timeKey ? phones : fresh;
      this.timeKey = key;
      for (const p of phones) this.timeTo.add(p.id);
      if (!to.length) return;
      this.timeSentAt = at;
      for (const p of to) await this.sendSealed(p.id, "time_left", { type: "time_left", ...snap, at }, HUB_LIMITS.approvalTtl);
    } finally {
      this.timeBusy = false;
    }
  }

  private timeOff = false;
  private timeBusy = false;
  private timeKey = "";
  private timeSentAt = 0;
  private timeTo = new Set<string>();

  /**
   * Reports what is left of each provider (provider-quotas.ts) to the owner's online phones and hub pages: one sealed
   * snapshot that replaces the last. It is read every {@link QUOTAS_MS} while connected and sent to every online phone
   * when it changed (its read times aside) or every 10 minutes unchanged; a phone that just came on gets it at once.
   * Offline phones get nothing (they get the current one when they come on).
   */
  async reportQuotas(): Promise<void> {
    // One report at a time; a call during one runs once more after it (a phone that came on meanwhile is not missed).
    if (this.quotasRun) {
      this.quotasAgain = true;
      return this.quotasRun;
    }
    this.quotasRun = (async () => {
      try {
        do {
          this.quotasAgain = false;
          await this.reportQuotasOnce();
        } while (this.quotasAgain);
      } finally {
        this.quotasRun = undefined;
      }
    })();
    return this.quotasRun;
  }

  /**
   * Sends the agents' work list (what Claude's helpers committed this week) to the owner's online phones and hub pages:
   * one sealed snapshot that replaces the last. It goes when the list changed, every 10 minutes unchanged, and at once to
   * a phone that just came on. Offline phones get the current one when they come on.
   */
  async reportClaudeWork(): Promise<void> {
    if (!this.deps.claudeWork || !this.linked || !this.s.deviceId) return;
    const phones = this.devices.filter((d) => d.kind === "phone" && d.online && d.id !== this.s.deviceId);
    const online = new Set(phones.map((p) => p.id));
    for (const id of this.workTo) if (!online.has(id)) this.workTo.delete(id);
    if (!phones.length) return;
    const { sessions, running = [] } = await this.deps.claudeWork();
    const key = createHash("sha256").update(JSON.stringify([sessions, running])).digest("base64url").slice(0, 16);
    const now = Date.now();
    const all = key !== this.workKey || now - this.workSentAt >= 2 * CLAUDE_WORK_MS;
    const to = all ? phones : phones.filter((p) => !this.workTo.has(p.id));
    if (!to.length) return;
    if (all) {
      this.workKey = key;
      this.workSentAt = now;
      this.workTo = new Set(online);
    } else for (const p of to) this.workTo.add(p.id);
    for (const p of to) await this.sendSealed(p.id, "claude_work", { type: "claude_work", sessions, running, at: now }, HUB_LIMITS.approvalTtl);
  }

  private async reportQuotasOnce(): Promise<void> {
    if (!this.deps.quotas || !this.linked || !this.s.deviceId || this.quotasOff) return;
    const phones = this.devices.filter((d) => d.kind === "phone" && d.online && d.id !== this.s.deviceId);
    if (!phones.length) {
      this.quotasTo.clear();
      return;
    }
    const now = Date.now();
    // The 2-minute timer may fire a little early; a few seconds of slack keep it from skipping a round.
    const due = now - this.quotasSentAt >= QUOTAS_MS - 5_000;
    const fresh = phones.filter((p) => !this.quotasTo.has(p.id));
    if (!due && !fresh.length) return;
    const items = await this.deps.quotas();
    const key = createHash("sha256").update(JSON.stringify(items.map(({ readAt: _r, ...q }) => q))).digest("base64url").slice(0, 16);
    const all = due && (key !== this.quotasKey || now - this.quotasSentAt >= QUOTAS_REFRESH_MS);
    const to = all ? phones : fresh;
    if (!to.length) return;
    const online = new Set(phones.map((p) => p.id));
    if (all) {
      this.quotasKey = key;
      this.quotasSentAt = now;
      this.quotasTo = new Set(online);
    } else for (const p of to) this.quotasTo.add(p.id);
    for (const id of this.quotasTo) if (!online.has(id)) this.quotasTo.delete(id);
    this.quotasTriedAt = now;
    for (const p of to) await this.sendSealed(p.id, "quotas", { type: "quotas", items, at: now }, HUB_LIMITS.approvalTtl);
  }

  /**
   * Sends everything waiting for approval on this PC (chats, their sub-agents, Antigravity's Run asks) to the owner's
   * online phones and hub pages, as one sealed snapshot that replaces the last: when the set changes, and to a phone
   * that just came on. The hub only relays it (it cannot read it). When the set changes, the owner's phones that are
   * off get it too (queued for 30 minutes): its clear `waiting` count is how the hub knows to push "N waiting for you"
   * to a phone whose page is closed.
   */
  async sendApprovals(): Promise<void> {
    if (!this.deps.approvals || !this.linked || !this.s.deviceId) return;
    const allPhones = this.devices.filter((d) => d.kind === "phone" && d.id !== this.s.deviceId);
    const phones = allPhones.filter((d) => d.online);
    const pending = this.deps.approvals.pending();
    const items = fitApprovals(pending.map(toHubApproval));
    const key = items.map((a) => a.requestId).join(",");
    const changed = key !== this.approvalsKey;
    const to = changed ? allPhones : phones.filter((p) => !this.approvalsTo.has(p.id));
    this.approvalsKey = key;
    this.approvalsTo = new Set(phones.map((p) => p.id));
    if (!to.length || (!items.length && !changed)) return;
    const at = Date.now();
    const note = askNoteOf(pending, at);
    for (const p of to) await this.sendSealed(p.id, "approvals", { type: "approvals", items, at }, HUB_LIMITS.approvalTtl, Math.min(pending.length, 999), note);
  }
}

/**
 * The newest ask waiting on this PC, as the phone's notification shows it (with Run / Not now or Approve / Deny).
 * Its expiry is the ask's own, or 30 minutes after it was asked (an answer lives no longer on the hub).
 *
 * @param pending - What waits, as the app lists it.
 * @param now - The time now (ms), for an ask with no time.
 * @returns The note, or undefined when nothing waits (or the newest ask has already ended).
 */
export function askNoteOf(pending: readonly PendingApproval[], now: number): HubAskNote | undefined {
  const time = (s: string | undefined) => (s ? Date.parse(s) : NaN);
  let newest: PendingApproval | undefined;
  for (const a of pending) if (!newest || (time(a.at) || 0) >= (time(newest.at) || 0)) newest = a;
  if (!newest) return undefined;
  const at = Number.isFinite(time(newest.at)) ? time(newest.at) : now;
  const until = Number.isFinite(time(newest.until)) ? time(newest.until) : at + HUB_LIMITS.approvalTtl * 1000;
  if (until <= now) return undefined;
  const title = (newest.kind === "run" ? newest.title.replace(/^Run in Antigravity\? /, "") : newest.title || newest.tool).slice(0, HUB_LIMITS.noteTitleChars);
  return { requestId: newest.requestId, conversationId: newest.conversationId, kind: newest.kind ?? "tool", title, until };
}

/**
 * One approval as the hub page lists it (the PC's words, capped by {@link fitApprovals}).
 *
 * @param a - The approval as the app lists it.
 * @returns The hub's shape.
 */
export function toHubApproval(a: PendingApproval): HubApproval {
  const at = a.at ? Date.parse(a.at) : NaN;
  return { requestId: a.requestId, conversationId: a.conversationId, title: a.title, tool: a.tool, ...(a.who ? { who: a.who } : {}), reason: a.reason, preview: a.preview, kind: a.kind ?? "tool", forWhile: a.forWhile === true, ...(a.editable ? { editable: true } : {}), at: Number.isFinite(at) ? at : 0 };
}

/** One of Gemini's last connection attempts as the hub traced it (apps/hub/src/gemini-trace.ts): shapes only. */
export type GeminiTraceRow = Record<string, string | number | boolean>;

/**
 * Checks the hub's Gemini trace before it is shown: at most 30 rows, plain fields only, short texts.
 *
 * @param v - The hub's `trace` field.
 * @returns The rows, or undefined when there is none.
 */
export function geminiTrace(v: unknown): GeminiTraceRow[] | undefined {
  if (!Array.isArray(v)) return undefined;
  const rows: GeminiTraceRow[] = [];
  for (const x of v.slice(-30)) {
    if (!x || typeof x !== "object") continue;
    const row: GeminiTraceRow = {};
    for (const [k, val] of Object.entries(x as Record<string, unknown>).slice(0, 30)) {
      if (!/^[a-zA-Z]{1,20}$/.test(k)) continue;
      if (typeof val === "string") row[k] = val.slice(0, 200);
      else if ((typeof val === "number" && Number.isFinite(val)) || typeof val === "boolean") row[k] = val;
    }
    rows.push(row);
  }
  return rows;
}
