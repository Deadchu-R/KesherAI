/**
 * Kesher Cloud hub: the wire protocol between the hub (a Cloudflare Worker) and the paired devices (PCs, the phone).
 * The hub is a thin relay (docs/RESEARCH_LOG.md, "Kesher Cloud hub" and its addendum): it sees presence and routing
 * metadata only; every task, result and approval travels as a {@link SealedEnvelope} the hub cannot read. The one
 * exception is a message sealed to the hub itself (`to: "hub"`, kind `cloud`) for the Claude cloud path.
 *
 * Everything here is plain data and small validators, with no Node or browser API, so the Worker, the PC (core) and
 * the phone page share one copy.
 */
import { cleanTimeLeft } from "./hub-time.js";
import { cleanAgentLabel, type AgentLabel } from "./agent-label.js";
import { cleanBuiltNote } from "./built-note.js";
import { parseAssignTo, type AssignTo } from "./task-assign.js";
import { cleanAwayNote, type AwayNote } from "./device-status.js";
import { cleanDowntime, cleanQuietHint, type DowntimeRecord, type QuietHint } from "./pc-downtime.js";
import { cleanTailscaleDirect, type TailscaleDirect } from "./direct-path.js";
import { cleanRelayKeys, type RelayKeys } from "./relay-keys.js";
import { cleanProviderQuotas, type ProviderQuota } from "./provider-quotas.js";
import { parseTaskChatAnswer, parseTaskChatAsk, parseTaskChatPartial, type TaskChatAnswer, type TaskChatAsk, type TaskChatPartial } from "./hub-task-chat.js";
import { RESEARCH_LIMITS } from "./research-submit.js";
import { cleanStepEdit } from "./step-tiers.js";
import { parseCompanionCmd, parseCompanionResult, type CompanionCmd, type CompanionResult } from "./companion-remote.js";
import { parseLeaseEvents, type LeaseEvent } from "./research-agents.js";

/** The most parts one research agents' outbox may take (research-agents.ts; 10 prompts fit in far fewer). */
export const OUTBOX_PARTS = 8;
import { parseConnectorAnswer, parseConnectorQuery, type ConnectorAnswer, type ConnectorQuery } from "./hub-connector.js";

/** The protocol version every frame and envelope carries. */
export const HUB_PROTOCOL = 1 as const;

/** Size and time limits shared by both sides. */
export const HUB_LIMITS = {
  /** Largest sealed ciphertext, in base64url characters (about 12 KB of plain text). */
  ctChars: 16 * 1024,
  /** Largest frame the hub reads from a socket or a request body, in characters. */
  frameChars: 20 * 1024,
  /** A task's spec. */
  specChars: 8000,
  /** A result's text. */
  resultChars: 4000,
  /** A task title, a device name. */
  titleChars: 200,
  nameChars: 60,
  /** A vendor session link. */
  linkChars: 500,
  /** Agents one device may report. */
  agents: 16,
  /** Default, longest and approval lifetimes of a queued message, in seconds. */
  defaultTtl: 24 * 3600,
  maxTtl: 7 * 24 * 3600,
  approvalTtl: 30 * 60,
  /** Live agent activity: events in one batch, runs in one `agents` frame, events the hub keeps per run and for how long. */
  agentBatchEvents: 20,
  agentFrameEnvs: 16,
  agentEventsPerRun: 50,
  /** Agent-event rows the hub keeps in all (oldest evicted first): bounds a misbehaving PC within the free plan's writes. */
  agentEventsTotal: 2000,
  agentKeepMs: 7 * 24 * 3600 * 1000,
  /** A running agent's heartbeat, and how long without one before a viewer shows it as stale (the Cursor freeze lesson). */
  agentBeatMs: 25_000,
  agentStaleMs: 90_000,
  /**
   * A Claude-chat run (`tools/hub-report`) has no heartbeat: the lead reports start and end only, and its helper
   * agents run for minutes, so it is shown as stale only after an hour without a report.
   */
  agentChatStaleMs: 3_600_000,
  /**
   * The content-free `sync` ping (a device wrote to Google Drive; the others pull now): one per device per this gap.
   * Devices hold back pings sent sooner ({@link syncPinger}); the hub drops what still comes faster.
   */
  syncPingMs: 5000,
  /** The approvals a PC lists for the hub page at once, and the plain text one snapshot may hold (to fit {@link ctChars}). */
  approvalItems: 8,
  approvalsChars: 10_000,
  /** The shared task board a PC reports: active items (open, taken, blocked), the newest done ones, and one snapshot's plain text. */
  boardActive: 60,
  boardDone: 20,
  boardChars: 10_000,
  /** A note from the hub page onto a board task, in characters. */
  boardNoteChars: 1000,
  /** The longest "Allow for a while" from the hub page, in minutes (a day, as on the PC's own card). */
  approvalForMaxMin: 24 * 60,
  /** The largest `ask_note` ciphertext (it rides in a Web Push payload, at most about 4 KB in all). */
  noteCtChars: 1500,
  /** An `ask_note`'s title, in characters (a notification line). */
  noteTitleChars: 80,
} as const;

/**
 * What a paired device is. `claude-chat` is the Claude chat that develops KesherAI (a cloud container running
 * `tools/hub-report`): it only reports its helper agents' activity; it never receives tasks or answers approvals.
 */
export type HubDeviceKind = "pc" | "phone" | "claude-chat" | "companion";

/**
 * The device kind a pairing request asks for (anything unknown is a PC, as before the kind existed).
 *
 * @param x - Untrusted input.
 * @returns The kind.
 */
export function cleanDeviceKind(x: unknown): HubDeviceKind {
  return x === "phone" || x === "claude-chat" || x === "companion" ? x : "pc";
}

/** What a sealed envelope carries (the hub routes by this; the content stays sealed). */
export type SealedKind = "task" | "progress" | "result" | "cancel" | "approval_request" | "approval_answer" | "cloud" | "cloud_started" | "agent_event" | "inbox_task" | "approvals" | "command" | "command_result" | "ask_note" | "board" | "time_left" | "relays" | "providers" | "quotas" | "claude_work" | "connector_query" | "connector_answer" | "taskchat" | "taskchat_answer" | "taskchat_partial" | "research_part" | "research_outbox" | "research_lease" | "companion_cmd" | "companion_result";

const SEALED_KINDS: readonly SealedKind[] = ["task", "progress", "result", "cancel", "approval_request", "approval_answer", "cloud", "cloud_started", "agent_event", "inbox_task", "approvals", "command", "command_result", "ask_note", "board", "time_left", "relays", "providers", "quotas", "claude_work", "connector_query", "connector_answer", "taskchat", "taskchat_answer", "taskchat_partial", "research_part", "research_outbox", "research_lease", "companion_cmd", "companion_result"];

/** A message the hub relays without reading: `ct` is AES-GCM under a key only the two devices can derive. */
export interface SealedEnvelope {
  v: typeof HUB_PROTOCOL;
  /** Unique message id (also the HKDF salt and part of the authenticated data). */
  id: string;
  /** Sender device id ("hub" for the hub's own replies). */
  from: string;
  /** Recipient device id, or "hub" for the Claude cloud path. */
  to: string;
  kind: SealedKind;
  /** Seconds the hub may keep it queued for an offline recipient. */
  ttl: number;
  /** AES-GCM nonce, base64url. */
  iv: string;
  /** Ciphertext with its tag, base64url. */
  ct: string;
  /** `agent_event` only: the run it belongs to (an opaque id; the hub keeps the last events of each run by it). */
  run?: string;
  /** `agent_event` only: how many events it carries (0 = a heartbeat that only refreshes the run's state). */
  n?: number;
  /** Set by the hub on an `agent_event` it delivers: its order number (for catch-up) and when it arrived (ms). */
  seq?: number;
  at?: number;
  /**
   * `approvals` only, in clear: how many things wait on the PC (the whole count, not only the listed ones). The one
   * plain fact the hub reads, to tell the owner's phone "2 waiting for you" by Web Push when its page is closed.
   */
  waiting?: number;
  /**
   * `approvals` only: a small `ask_note` envelope sealed from the same PC to the same phone (the newest ask: kind,
   * short title, request id, expiry). The hub cannot open it; it copies it into the Web Push payload, so the phone's
   * service worker can show the ask with its two buttons while the page is closed. Never relayed on its own.
   */
  note?: SealedEnvelope;
}

/**
 * Which work a PC takes from the hub (per-device opt-in, like Bionic's "each machine decides"). Defaults: it appears
 * in the hub, but accepts no tasks until Roee turns that on.
 */
export interface HubOptIn {
  /** Shown in the hub's device list (off: the PC stays connected only for its own results). */
  appear: boolean;
  /** Accepts tasks at all. */
  acceptTasks: boolean;
  /** Accepts tasks for its local model. */
  acceptLocal: boolean;
  /** Accepts Antigravity tasks (they still wait for Run by hand). */
  acceptAntigravity: boolean;
  /** Reports vendor session links (e.g. a Claude Remote Control URL) as presence metadata. */
  reportLinks: boolean;
  /** Sends live agent activity (sealed: titles, steps, tool names, counts) to the owner's phones and hub page. */
  reportActivity: boolean;
  /** With activity: also the names (relative paths) of files the agents touch, never their contents. */
  reportFileNames: boolean;
  /**
   * "Claude connector may read and run" (Roee, 27.11; off by default): the hub may ask this PC, sealed, for its tasks,
   * one task, its quotas and agents, add a task, and Run / queue / assign / stop one (hub-connector.ts). The PC checks
   * it again on every query; the hub reads it only to say "turn it on first".
   */
  connector: boolean;
}

/** The opt-in a new PC starts with. */
export const DEFAULT_OPT_IN: HubOptIn = { appear: true, acceptTasks: false, acceptLocal: false, acceptAntigravity: false, reportLinks: false, reportActivity: false, reportFileNames: false, connector: false };

/** An agent a device reports (a loaded local model, Antigravity, a vendor session such as Claude Remote Control). */
export interface HubAgent {
  /** e.g. "local-model", "antigravity", "claude-remote-control", "codex". */
  kind: string;
  state: "on" | "off" | "busy";
  /** Short label ("Qwen 3 8B"). */
  label?: string;
  /** A vendor session link (https only), shown as "Open in the app"; only when the PC's opt-in allows it. */
  link?: string;
}

/** One device as the hub shows it to the others (metadata only). */
export interface HubPresence {
  id: string;
  name: string;
  kind: HubDeviceKind;
  /** The device's ECDH P-256 public key (raw, base64url), to seal messages to it. */
  publicKey: string;
  online: boolean;
  /** ISO time it was last heard from. */
  lastSeen?: string;
  busy: boolean;
  optIn: HubOptIn;
  agents: HubAgent[];
  version?: string;
  /** It said it is going to sleep or shut down (ISO time) and what was running; gone when it is back. */
  away?: { at: string; note: AwayNote };
  /** The PC's last downtime (it was down, and why), told in its hello: "down 01:29 to 08:47, waited at sign-in". */
  down?: DowntimeRecord;
  /** A PC's tailnet-only addresses (direct-path.ts): the phone's backup path when the hub is down. Older hubs and PCs leave it out. */
  direct?: TailscaleDirect;
}

/** A frame a device sends the hub over its socket. */
export type DeviceFrame =
  | { t: "hello"; version: string; platform?: string; busy: boolean; optIn: HubOptIn; agents: HubAgent[]; direct?: TailscaleDirect; down?: DowntimeRecord; quiet?: QuietHint }
  | { t: "beat"; busy: boolean; optIn?: HubOptIn; agents: HubAgent[] }
  /** "Going to sleep or shutting down" (with what was running), or "back". An older hub refuses it (`bad-frame`) and nothing breaks. */
  | { t: "away"; state: "asleep" | "awake"; note: AwayNote }
  | { t: "send"; env: SealedEnvelope }
  /** Live agent activity: one sealed `agent_event` per (viewer, run), kept by the hub as a short ring, never queued. */
  | { t: "agents"; envs: SealedEnvelope[] }
  | { t: "ack"; id: string }
  /** Keeps the link alive (on Cloudflare the hub answers `{"t":"pong"}` without waking up). */
  | { t: "ping" }
  /** "I wrote to Google Drive": the hub passes it on to the owner's other devices, which pull now. Carries nothing. */
  | { t: "sync" };

/** Why the hub refused a frame (`storage-limit`: the recipient is off and the hub cannot keep the message today). */
export type HubRefusal = "bad-frame" | "rate-limited" | "paused" | "no-recipient" | "not-accepting" | "too-big" | "cloud-off" | "cloud-failed" | "not-allowed" | "storage-limit";

/** A frame the hub sends a device. */
export type HubFrame =
  | { t: "welcome"; deviceId: string; hubKey: string; presence: HubPresence[]; paused: boolean; rotateDue: boolean }
  | { t: "presence"; presence: HubPresence[] }
  | { t: "deliver"; env: SealedEnvelope }
  | { t: "sent"; id: string; queued: boolean }
  | { t: "refused"; id?: string; code: HubRefusal }
  | { t: "pause"; paused: boolean }
  | { t: "revoked" }
  | { t: "pong" }
  /** Another device wrote to Google Drive: pull now instead of waiting for the timer (no data, no sender). */
  | { t: "sync" };

/** Who runs a task. */
export type HubExecutor = "auto" | "claude-cloud" | "pc-local" | "pc-antigravity" | "pc-any";

const EXECUTORS: readonly HubExecutor[] = ["auto", "claude-cloud", "pc-local", "pc-antigravity", "pc-any"];

/** What to do when the task needs a PC and none is on. */
export type HubIfOffline = "wait" | "cloud";

/** The plain content inside a sealed envelope. */
export type SealedBody =
  | CompanionCmd
  | CompanionResult
  | { type: "task"; taskId: string; title: string; spec: string; executor: HubExecutor; ifOffline: HubIfOffline; createdAt: string }
  | { type: "progress"; taskId: string; line: string }
  | { type: "result"; taskId: string; status: "done" | "failed" | "blocked" | "cancelled"; text: string; branch?: string; link?: string }
  | { type: "cancel"; taskId: string; at?: number }
  | { type: "approval_request"; requestId: string; conversationId: string; title: string; tool: string; preview: string; reason: string }
  /**
   * The answer to an approval. `forMinutes` (allow only): "Allow for a while", a rule for that chat's tool that ends by
   * itself, as the PC's own card makes it; a PC that does not know it allows once. `edited` (allow only, an editable
   * step): the owner's one-line command to run instead (step-tiers.ts `cleanStepEdit`); the PC checks it again with the
   * same policy and tiers, and a PC that does not know it treats the answer as a plain deny, never as an allow.
   */
  | { type: "approval_answer"; requestId: string; conversationId: string; decision: "allow" | "deny" | "clear"; forMinutes?: number; edited?: string; at?: number }
  /** Everything waiting for the user's approval on a PC, whole (the newest snapshot replaces the last). */
  | { type: "approvals"; items: HubApproval[]; at: number }
  /**
   * The owner's press on the hub page or the phone, for a task of a PC's task inbox (see {@link HubCommandAction}).
   * `agent-label`: `taskId` is an agent run's id and `label` its new name and note (empty fields clear them).
   * `assign`: `taskId` is an inbox task (or its Drive record) or a work-list item, `to` who does it now, `confirm` the
   * user's yes to stopping a running task or running a finished one again (task-assign.ts). An `assign` with `model`
   * (to `antigravity`) only picks the model the task runs on ("" = the default for its kind; inbox-models.ts).
   */
  | { type: "command"; commandId: string; action: HubCommandAction; taskId: string; label?: AgentLabel; to?: AssignTo; confirm?: boolean; on?: boolean; board?: HubBoardCommand; model?: string; note?: string; at?: number }
  /** The PC's answer to a command: done, or why not (a short line); `ask`: an `assign` that needs the user's yes. */
  | { type: "command_result"; commandId: string; taskId: string; ok: boolean; text: string; ask?: "running" | "finished" }
  | { type: "cloud_started"; taskId: string; sessionUrl?: string; error?: string }
  /** One run's activity since the last batch, with its whole current state (so the newest batch alone draws the card). */
  | { type: "agent_event"; runId: string; state: AgentRunState; events: ActivityEvent[] }
  /** A task of the PC's task inbox (Claude's `kesher-inbox` branch) as the hub page lists it: metadata, never its text. */
  | ({ type: "inbox_task" } & HubInboxTask)
  /** The PC's shared task board, whole (the newest snapshot replaces the last; see {@link fitBoard}). */
  | { type: "board"; rev: number; items: HubBoardItem[]; doneTotal: number; at: number }
  /** The PC's time left (per category, with ranges) and what a typed deadline is planned from; see hub-time.ts. */
  | ({ type: "time_left"; at: number } & import("./hub-time.js").HubTimeLeft)
  /** The newest ask, for the phone's notification with buttons (see {@link SealedEnvelope.note}); `waiting`: the whole count. */
  | { type: "ask_note"; ask: HubAskNote; waiting: number }
  /**
   * PC to its owner's phones only: the backup relays' keys (relay-transport.ts), so the phone can listen and send
   * through Ably / Supabase when the hub is down. Sealed like everything else: the hub never sees the keys. An empty
   * `keys` tells the phone to forget them.
   */
  | { type: "relays"; keys: RelayKeys; at: number }
  /**
   * PC to its owner's phones only, and only when the owner turned it on (`hub.sendProviders`): the PC's cloud
   * providers with their API keys, so the phone can use them while the PC is off. Sealed: the hub never sees a key.
   * A whole snapshot that replaces the last; an empty list tells the phone to forget them.
   */
  | { type: "providers"; items: HubProvider[]; at: number }
  /**
   * PC to its owner's phones only: what is left of each provider its agents use (provider-quotas.ts; names, numbers
   * and times only), a whole snapshot that replaces the last. `at`: when the PC built it.
   */
  | { type: "quotas"; items: ProviderQuota[]; at: number }
  /**
   * PC to its owner's phones only: what Claude's helper agents did in the last 7 days, from the commits on main that carry
   * a `Claude-Session:` trailer (claude-work.ts). Titles, counts, times, release versions and GitHub commit links; a
   * whole snapshot that replaces the last. `at`: when the PC read it.
   */
  | { type: "claude_work"; sessions: HubClaudeSession[]; running?: HubClaudeRunning[]; at: number }
  /** Hub to a PC whose `connector` opt-in is on: one question of the Claude connector (hub-connector.ts). Never queued. */
  | ({ type: "connector_query" } & ConnectorQuery)
  /** That PC's answer, sealed to the hub; opened in memory for that one MCP call, never stored or logged. */
  | ({ type: "connector_answer" } & ConnectorAnswer)
  /** The owner's page to a PC: a message to the hub's task chat, or Apply / Cancel of a proposal (hub-task-chat.ts). Sealed; the hub never reads it. */
  | ({ type: "taskchat" } & TaskChatAsk)
  /** The PC's answer to the task chat (a reply with a proposal, the result of Apply, or why not), sealed to the page. */
  | ({ type: "taskchat_answer" } & TaskChatAnswer)
  /** The model's reply so far, while it writes (live only, never kept by the hub; the answer above replaces it). */
  | ({ type: "taskchat_partial" } & TaskChatPartial)
  /**
   * Hub to the PC that made the Gemini connector address: one part of a research submission (research-submit.ts),
   * packed and cut so each part fits one envelope. `subId` ties the parts together; `part` counts from 0.
   */
  | { type: "research_part"; subId: string; part: number; parts: number; data: string }
  /**
   * The PC that made the Gemini connector to the hub (sealed to the hub's own key): one part of its research agents'
   * outbox (research-agents.ts: the next prompts it chose to share, packed like `research_part`). `rev` ties the parts.
   */
  | { type: "research_outbox"; rev: string; part: number; parts: number; data: string }
  /** Hub to that PC: what the research agents did with the outbox (leased, expired, done, idle); queued while it is off. */
  | { type: "research_lease"; events: LeaseEvent[] };

/**
 * One ask as the phone's notification shows it, with the answer it needs: Run / Not now (`run`, an Antigravity Run
 * ask) or Approve / Deny (`tool`). `until` (ms since epoch): after it the phone refuses to answer and shows "expired".
 */
export interface HubAskNote {
  requestId: string;
  conversationId: string;
  kind: "tool" | "run";
  /** What: the task's or the chat's short title. */
  title: string;
  until: number;
}

/**
 * What the owner can press for a task of a PC's task inbox from another device: `inbox-run` runs a task that waits for
 * Run (as the PC's own Run button, one press one run, within the daily limit), `inbox-cancel` skips a waiting task or
 * stops a running one. The task is named by its inbox id or by its Google Drive record id. `agent-label` renames an
 * agent run and sets its note (agent-label.ts); the PC keeps the label and sends the run's state again. `assign` gives
 * a task or a work-list item to another executor ("Who does it", task-assign.ts). `inbox-ask` makes the PC ask again
 * "Run this task in Antigravity?" for a task whose earlier ask expired (one ask, nothing runs until Run is pressed).
 */
export type HubCommandAction = "inbox-run" | "inbox-cancel" | "inbox-ask" | "inbox-queue" | "inbox-unqueue" | "inbox-asknext" | "inbox-built" | "agent-label" | "assign" | "board";

/**
 * Queue commands (task-inbox queue per executor, inbox-queue.ts): `inbox-queue` adds a task to its executor's line,
 * `inbox-unqueue` takes it out; `inbox-asknext` sets "ask before the next task" for the executor named in `taskId`
 * (`antigravity` or `local`) to `on`. `inbox-built` marks a task "already built" (it ends as done without a run), with
 * an optional `note` (a commit or file, see `cleanBuiltNote`).
 */
export const HUB_COMMAND_ACTIONS: readonly HubCommandAction[] = ["inbox-run", "inbox-cancel", "inbox-ask", "inbox-queue", "inbox-unqueue", "inbox-asknext", "inbox-built", "agent-label", "assign", "board"];

/**
 * One approval waiting on a PC, as the hub page's "Waiting for you" shows it: what (the chat or task, the tool and a
 * short preview), who asks, and why. Sealed from the PC to the owner's phones and the hub page only.
 */
export interface HubApproval {
  requestId: string;
  conversationId: string;
  /** What: the chat's or the task's title. */
  title: string;
  /** The tool or the action ("run_command", "antigravity"). */
  tool: string;
  /** Who asks: a helper (sub-agent) by its task, or "Antigravity"; none for the chat's own agent. */
  who?: string;
  /** Why it needs approval (the guard's reason, or the agent's own words). */
  reason: string;
  /** What will happen, shortened (the command, the start of a diff). */
  preview: string;
  /** `tool`: a step of an agent; `run`: run a task in Antigravity (one press is one run). */
  kind: "tool" | "run";
  /** A `run` that is the "Next in line — Start?" ask after a task ended: Start / Skip (deny) / Clear the queue. */
  next?: boolean;
  /** Whether "Allow for a while" applies (a chat's own tool step that is not dangerous or limited to one site). */
  forWhile: boolean;
  /** A background task's command step at a Needs-approval gate that the owner may Edit before allowing it. */
  editable?: boolean;
  /** When it was asked (ms since epoch). */
  at: number;
}

/**
 * Fits a PC's approvals into one sealed snapshot: the newest {@link HUB_LIMITS.approvalItems}, fields capped, and
 * previews shortened until the whole is at most {@link HUB_LIMITS.approvalsChars} characters.
 *
 * @param items - Oldest first, as the PC lists them.
 * @returns The items to send, oldest first.
 */
export function fitApprovals(items: readonly HubApproval[]): HubApproval[] {
  const out = items.slice(-HUB_LIMITS.approvalItems).map((a) => cleanApproval(a)).filter((a): a is HubApproval => !!a);
  for (const max of [600, 300, 120, 0]) {
    const cut = out.map((a) => ({ ...a, preview: a.preview.slice(0, max) }));
    if (JSON.stringify(cut).length <= HUB_LIMITS.approvalsChars || max === 0) return cut;
  }
  return out;
}

/**
 * Checks one approval of a snapshot (after opening it, or before sealing it).
 *
 * @param x - Untrusted input.
 * @returns The approval, or null.
 */
export function cleanApproval(x: unknown): HubApproval | null {
  if (!x || typeof x !== "object") return null;
  const a = x as Record<string, unknown>;
  if (!isHubId(a.requestId) || !isHubId(a.conversationId)) return null;
  const kind = a.kind === "run" ? "run" : "tool";
  return {
    requestId: a.requestId,
    conversationId: a.conversationId,
    title: str(a.title, 160).trim(),
    tool: str(a.tool, 80),
    ...optStr("who", a.who, 80),
    reason: str(a.reason, 300),
    preview: str(a.preview, 600),
    kind,
    ...(kind === "run" && a.next === true ? { next: true } : {}),
    forWhile: kind === "tool" && a.forWhile === true,
    ...(kind === "tool" && a.editable === true ? { editable: true } : {}),
    at: num(a.at),
  };
}

/** Where a task-inbox task stands, as the hub page shows it. */
export type HubInboxState = "waiting" | "waiting-run" | "running" | "done" | "failed" | "partial" | "deferred";

/**
 * Who runs a task-inbox task: the PC's local model (self-work), Antigravity on the PC, Claude (its Opus agent) or the
 * free Gemini key (small research, by itself). A newer PC may report a name this build does not know: it is kept as
 * written (a short lowercase word) and shown as-is, so an old page never drops or mislabels the task.
 */
export type HubInboxExecutor = "local" | "antigravity" | "claude" | "gemini" | (string & Record<never, never>);

/** A task-inbox task's metadata, sealed by the PC to the owner's phones and the hub page. */
export interface HubInboxTask {
  /** The inbox id (`tasks/<id>.md`). */
  taskId: string;
  title: string;
  state: HubInboxState;
  executor: HubInboxExecutor;
  /** Who wrote it: Claude (the usual), Roee from the phone, or self-work. */
  from: "claude" | "roee" | "self-work";
  /** The work's branch (`agy/…`) once there is work on it. */
  branch?: string;
  /** A short result: the agent's report or why it failed (at most 300 characters). */
  result?: string;
  /** The step estimate made when the task was queued ("~N steps"; `estimateTaskSteps` in task-steps.ts). */
  estSteps?: number;
  /** The steps the agent has taken so far while it runs ("step X of ~N"). */
  steps?: number;
  /** The step it is on now, in short (task-steps.ts), while it runs. */
  now?: import("./task-steps.js").StepNote;
  /** An Antigravity task: Antigravity's quota on the PC now (the best model's share left, 0..1; the reset when all are used up). */
  agQuota?: { left: number; resetAt?: number };
  /** `deferred` only: when the quota resets and the task may try once more (ms since epoch). */
  retryAt?: number;
  /** The live agent run (the Agents tab's card), while it has one. */
  runId?: string;
  /**
   * The hub's "who works on what" (hub-work.ts), all optional so an older PC and an older page keep working: the
   * model that runs (or ran) it as the agent named it, the board item it sits on, that item's priority (lower is more
   * urgent) and its place in the queue (1 = next), what it is, when it started and ended (ms since epoch) and, for a
   * failed, declined, skipped or deferred task, the one-line cause.
   */
  model?: string;
  boardId?: string;
  priority?: number;
  queuePos?: number;
  /** The place in its executor's line while the user has it queued (1 = next), and that executor's "ask before the next task" setting. */
  lineAt?: number;
  /** The line of its work-list item (mark and first sentence), when the task names one. */
  workItem?: string;
  askNext?: boolean;
  /** An Antigravity task that has not started: the models the PC's Antigravity offers (names), for the model picker. */
  models?: string[];
  /** The standing "what to research next" task: last in the Antigravity curtain. */
  standing?: boolean;
  kind?: HubWorkKind;
  startedAt?: number;
  endedAt?: number;
  cause?: string;
  /** When this state was reported (ms since epoch). */
  at: number;
}

/** What a task is, for the hub's filter: a research report, a code change, or a version/engine conversion. */
export type HubWorkKind = "research" | "code" | "conversion";

/** The kinds a report may carry (anything else is dropped). */
export const HUB_WORK_KINDS: readonly HubWorkKind[] = ["research", "code", "conversion"];

// ---- live agent activity (docs/RESEARCH_LOG.md, "Live agent activity in the Kesher Cloud hub") ----

/** Where an agent run comes from. */
export type AgentSource = "chat-helper" | "inbox" | "antigravity" | "claude-cloud" | "claude-chat";

/** A run's state. `stale` is never sent: a viewer shows it when a going run's heartbeat stops for 90 seconds. */
export type AgentRunStateName = "queued" | "running" | "waiting" | "done" | "failed" | "cancelled" | "stale";

/** What a waiting run waits for, and how to answer it (the existing `approval_answer` with these two ids). */
export interface AgentWaiting {
  /** approval: a tool approval; ask: a yes/no question of the run; run-press: Antigravity waits for Run. */
  reason: "approval" | "ask" | "run-press";
  requestId: string;
  conversationId: string;
  /** Short text made by KesherAI (never the prompt or a file's text). */
  summary: string;
}

/** A file an agent touched: its path relative to the project, never its content. */
export interface AgentFile {
  path: string;
  op: "read" | "edit" | "create" | "delete";
}

/**
 * One event of a run. Metadata only (privacy rule of the research entry): titles, step numbers, tool names, relative
 * paths when the PC allows names, token counts. Never a prompt, a file's text, a diff or the model's output.
 */
export type ActivityEvent = { seq: number; t: number } & (
  | { type: "started"; title: string; source: AgentSource; model?: string }
  | { type: "step"; n: number; of?: number; label: string }
  | { type: "tool"; name: string; ok: boolean; ms?: number }
  | ({ type: "file" } & AgentFile)
  | { type: "usage"; tokensIn: number; tokensOut: number }
  | ({ type: "waiting" } & AgentWaiting)
  /** `summary`: a short result line the sender wrote itself (the Claude chat's report; at most 300 characters). */
  | { type: "done"; steps: number; branch?: string; link?: string; summary?: string }
  | { type: "failed"; reason: string }
  | { type: "cancelled" }
);

/** A run's whole current state, carried in every batch. */
export interface AgentRunState {
  runId: string;
  title: string;
  source: AgentSource;
  state: Exclude<AgentRunStateName, "stale">;
  model?: string;
  /** Steps done, the most allowed, and the current step's label (a tool name). */
  step: number;
  of?: number;
  label?: string;
  startedAt: number;
  lastEventAt: number;
  endedAt?: number;
  tokensIn?: number;
  tokensOut?: number;
  /** How many files it touched, and the last few names (only when the PC reports file names). */
  files: number;
  fileNames: string[];
  waiting?: AgentWaiting;
  branch?: string;
  link?: string;
  /** The ended run's short result line (from its `done` event). */
  summary?: string;
  /** The owner's name and note for the run, and when they were set (agent-label.ts; the newest `labelAt` wins). */
  name?: string;
  note?: string;
  labelAt?: number;
}

/** Which body type each envelope kind must hold (checked after opening, so a kind cannot be swapped). */
export const BODY_FOR_KIND: Record<SealedKind, SealedBody["type"]> = {
  task: "task",
  cloud: "task",
  progress: "progress",
  result: "result",
  cancel: "cancel",
  approval_request: "approval_request",
  approval_answer: "approval_answer",
  cloud_started: "cloud_started",
  agent_event: "agent_event",
  inbox_task: "inbox_task",
  approvals: "approvals",
  command: "command",
  command_result: "command_result",
  ask_note: "ask_note",
  board: "board",
  time_left: "time_left",
  relays: "relays",
  providers: "providers",
  quotas: "quotas",
  claude_work: "claude_work",
  connector_query: "connector_query",
  connector_answer: "connector_answer",
  taskchat: "taskchat",
  taskchat_answer: "taskchat_answer",
  taskchat_partial: "taskchat_partial",
  research_part: "research_part",
  research_outbox: "research_outbox",
  research_lease: "research_lease",
  companion_cmd: "companion_cmd",
  companion_result: "companion_result",
};

const ID = /^[\w-]{1,64}$/;
const B64URL = /^[A-Za-z0-9_-]+$/;

/** @returns Whether `s` is an id the protocol accepts (letters, digits, `_`, `-`; 1-64). */
export function isHubId(s: unknown): s is string {
  return typeof s === "string" && ID.test(s);
}

/**
 * Whether a link may be shown as a button: https only, no credentials in it, at most {@link HUB_LIMITS.linkChars}.
 *
 * @param s - The link.
 * @returns True when it is safe to show.
 */
export function isSafeLink(s: unknown): s is string {
  if (typeof s !== "string" || s.length > HUB_LIMITS.linkChars) return false;
  try {
    const u = new URL(s);
    return u.protocol === "https:" && !u.username && !u.password;
  } catch {
    return false;
  }
}

/** How far a phone's clock and the PC's may differ for the time on a command (ms). */
export const COMMAND_SKEW_MS = 5 * 60_000;

/**
 * Whether the time a phone put on a command (`approval_answer`, `command`, `cancel`) refuses it: older than the
 * command may wait at the hub ({@link HUB_LIMITS.approvalTtl}), or from the future, both with {@link COMMAND_SKEW_MS}
 * to spare. A command with no time comes from a phone app that sends none and is not refused for its age.
 *
 * @param at - When the phone sent it (ms); 0 when it sent something that is not a time.
 * @param now - The PC's clock (ms).
 * @returns True when it must be refused.
 */
export function commandStale(at: number | undefined, now: number): boolean {
  if (at === undefined) return false;
  return !(at > 0) || now - at > HUB_LIMITS.approvalTtl * 1000 + COMMAND_SKEW_MS || at - now > COMMAND_SKEW_MS;
}

/** A command body's time, kept only when the sender put one; anything that is not a time stays, as 0. */
const sentAt = (v: unknown): { at?: number } => (v === undefined ? {} : { at: num(v) });

const str = (v: unknown, max: number): string => (typeof v === "string" ? v : "").slice(0, max);
const bool = (v: unknown, dflt: boolean): boolean => (typeof v === "boolean" ? v : dflt);

/**
 * A clean opt-in from untrusted input (missing fields take the defaults).
 *
 * @param x - What the device sent.
 * @returns The opt-in.
 */
export function cleanOptIn(x: unknown): HubOptIn {
  const o = (x && typeof x === "object" ? x : {}) as Record<string, unknown>;
  return {
    appear: bool(o.appear, DEFAULT_OPT_IN.appear),
    acceptTasks: bool(o.acceptTasks, DEFAULT_OPT_IN.acceptTasks),
    acceptLocal: bool(o.acceptLocal, DEFAULT_OPT_IN.acceptLocal),
    acceptAntigravity: bool(o.acceptAntigravity, DEFAULT_OPT_IN.acceptAntigravity),
    reportLinks: bool(o.reportLinks, DEFAULT_OPT_IN.reportLinks),
    reportActivity: bool(o.reportActivity, DEFAULT_OPT_IN.reportActivity),
    reportFileNames: bool(o.reportFileNames, DEFAULT_OPT_IN.reportFileNames),
    connector: bool(o.connector, DEFAULT_OPT_IN.connector),
  };
}

/**
 * Clean agents from untrusted input: at most {@link HUB_LIMITS.agents}, short labels, and links only when they are
 * safe and the device's opt-in reports them.
 *
 * @param x - What the device sent.
 * @param reportLinks - The device's opt-in for vendor links.
 * @returns The agents.
 */
export function cleanAgents(x: unknown, reportLinks: boolean): HubAgent[] {
  if (!Array.isArray(x)) return [];
  const out: HubAgent[] = [];
  for (const a of x.slice(0, HUB_LIMITS.agents)) {
    if (!a || typeof a !== "object") continue;
    const r = a as Record<string, unknown>;
    const kind = str(r.kind, 40);
    if (!/^[a-z0-9-]{1,40}$/.test(kind)) continue;
    const state = r.state === "on" || r.state === "busy" ? r.state : "off";
    const label = str(r.label, HUB_LIMITS.nameChars);
    out.push({ kind, state, ...(label ? { label } : {}), ...(reportLinks && isSafeLink(r.link) ? { link: r.link } : {}) });
  }
  return out;
}

/**
 * How long the hub may keep a message: the asked ttl clamped to the kind's maximum (approvals 30 minutes).
 *
 * @param kind - The envelope kind.
 * @param asked - Seconds the sender asked for.
 * @returns Seconds, at least 60.
 */
export function ttlFor(kind: SealedKind, asked: unknown): number {
  const max = kind === "approval_request" || kind === "approval_answer" || kind === "approvals" || kind === "board" || kind === "command" || kind === "command_result" || kind === "ask_note" || kind === "relays" || kind === "providers" || kind === "quotas" || kind === "claude_work" || kind === "taskchat" || kind === "taskchat_answer" ? HUB_LIMITS.approvalTtl : kind === "connector_query" || kind === "connector_answer" || kind === "taskchat_partial" ? 60 : kind === "companion_cmd" || kind === "companion_result" ? 300 : HUB_LIMITS.maxTtl;
  const n = typeof asked === "number" && Number.isFinite(asked) ? Math.floor(asked) : HUB_LIMITS.defaultTtl;
  return Math.max(60, Math.min(max, n));
}

/**
 * Checks an envelope's shape (not its content: the hub cannot read that).
 *
 * @param x - Untrusted input.
 * @returns The envelope with its ttl clamped, or null when it is malformed or too big.
 */
export function parseEnvelope(x: unknown): SealedEnvelope | null {
  if (!x || typeof x !== "object") return null;
  const e = x as Record<string, unknown>;
  if (e.v !== HUB_PROTOCOL || !isHubId(e.id) || !isHubId(e.from) || !isHubId(e.to)) return null;
  if (typeof e.kind !== "string" || !SEALED_KINDS.includes(e.kind as SealedKind)) return null;
  if (typeof e.iv !== "string" || e.iv.length !== 16 || !B64URL.test(e.iv)) return null;
  if (typeof e.ct !== "string" || !e.ct || e.ct.length > HUB_LIMITS.ctChars || !B64URL.test(e.ct)) return null;
  const kind = e.kind as SealedKind;
  if (kind === "agent_event") {
    // The run id and the event count are the only plain facts of an activity batch (the hub keeps a ring per run).
    const n = e.n;
    if (!isHubId(e.run) || typeof n !== "number" || !Number.isInteger(n) || n < 0 || n > HUB_LIMITS.agentBatchEvents) return null;
    return { v: HUB_PROTOCOL, id: e.id, from: e.from, to: e.to, kind, ttl: ttlFor(kind, e.ttl), iv: e.iv, ct: e.ct, run: e.run, n };
  }
  // The waiting count of an approvals snapshot (anything else, or a bad value, is dropped, never refused).
  const w = e.waiting;
  const waiting = kind === "approvals" && typeof w === "number" && Number.isInteger(w) && w >= 0 && w <= 999 ? w : undefined;
  const note = kind === "approvals" ? parseAskNoteEnvelope(e.note, e.from, e.to) : undefined;
  return { v: HUB_PROTOCOL, id: e.id, from: e.from, to: e.to, kind, ttl: ttlFor(kind, e.ttl), iv: e.iv, ct: e.ct, ...(waiting !== undefined ? { waiting } : {}), ...(note ? { note } : {}) };
}

/**
 * Checks the `ask_note` an `approvals` envelope carries: an `ask_note` between the same two devices, small, and with
 * nothing nested. A bad one is dropped (the snapshot still goes; the phone then gets the count-only notification).
 *
 * @param x - Untrusted input.
 * @param from - The outer envelope's sender.
 * @param to - The outer envelope's recipient.
 * @returns The note, or undefined.
 */
export function parseAskNoteEnvelope(x: unknown, from: string, to: string): SealedEnvelope | undefined {
  if (!x || typeof x !== "object") return undefined;
  const n = x as Record<string, unknown>;
  if (n.kind !== "ask_note" || n.from !== from || n.to !== to || typeof n.ct !== "string" || n.ct.length > HUB_LIMITS.noteCtChars) return undefined;
  const env = parseEnvelope({ ...n, note: undefined });
  return env && env.kind === "ask_note" ? env : undefined;
}

/**
 * Reads one device frame from a socket message.
 *
 * @param raw - The text received.
 * @returns The frame, or null when it is not valid JSON of a known shape.
 */
export function parseDeviceFrame(raw: unknown): DeviceFrame | null {
  if (typeof raw !== "string" || raw.length > HUB_LIMITS.frameChars) return null;
  let x: Record<string, unknown>;
  try {
    x = JSON.parse(raw) as Record<string, unknown>;
  } catch {
    return null;
  }
  if (!x || typeof x !== "object") return null;
  switch (x.t) {
    case "hello": {
      const optIn = cleanOptIn(x.optIn);
      const direct = cleanTailscaleDirect(x.direct);
      const down = cleanDowntime(x.down);
      const quiet = cleanQuietHint(x.quiet);
      return { t: "hello", version: str(x.version, 40), ...(typeof x.platform === "string" ? { platform: str(x.platform, 40) } : {}), busy: x.busy === true, optIn, agents: cleanAgents(x.agents, optIn.reportLinks), ...(direct ? { direct } : {}), ...(down ? { down } : {}), ...(quiet ? { quiet } : {}) };
    }
    case "beat": {
      const optIn = x.optIn === undefined ? undefined : cleanOptIn(x.optIn);
      return { t: "beat", busy: x.busy === true, ...(optIn ? { optIn } : {}), agents: cleanAgents(x.agents, optIn?.reportLinks ?? true) };
    }
    case "away":
      return x.state === "asleep" || x.state === "awake" ? { t: "away", state: x.state, note: cleanAwayNote(x.note) } : null;
    case "send": {
      const env = parseEnvelope(x.env);
      return env ? { t: "send", env } : null;
    }
    case "agents": {
      if (!Array.isArray(x.envs) || !x.envs.length || x.envs.length > HUB_LIMITS.agentFrameEnvs) return null;
      const envs = x.envs.map(parseEnvelope);
      return envs.every((e): e is SealedEnvelope => !!e && e.kind === "agent_event") ? { t: "agents", envs } : null;
    }
    case "ack":
      return isHubId(x.id) ? { t: "ack", id: x.id } : null;
    case "ping":
      return { t: "ping" };
    case "sync":
      return { t: "sync" };
    default:
      return null;
  }
}

/**
 * Checks the plain content after opening an envelope: the right type for its kind, every field present and capped.
 *
 * @param x - The decrypted JSON.
 * @param kind - The envelope's kind (authenticated).
 * @returns The body, or null when it does not match.
 */
export function parseSealedBody(x: unknown, kind: SealedKind): SealedBody | null {
  if (!x || typeof x !== "object") return null;
  const b = x as Record<string, unknown>;
  if (b.type !== BODY_FOR_KIND[kind]) return null;
  const optLink = (v: unknown) => (isSafeLink(v) ? { link: v } : {});
  switch (b.type) {
    case "task": {
      if (!isHubId(b.taskId)) return null;
      const title = str(b.title, HUB_LIMITS.titleChars).trim();
      const spec = str(b.spec, HUB_LIMITS.specChars);
      if (!title) return null;
      const executor = EXECUTORS.includes(b.executor as HubExecutor) ? (b.executor as HubExecutor) : "auto";
      return { type: "task", taskId: b.taskId, title, spec, executor, ifOffline: b.ifOffline === "cloud" ? "cloud" : "wait", createdAt: str(b.createdAt, 40) };
    }
    case "progress":
      return isHubId(b.taskId) ? { type: "progress", taskId: b.taskId, line: str(b.line, 300) } : null;
    case "result": {
      if (!isHubId(b.taskId)) return null;
      const status = b.status === "done" || b.status === "failed" || b.status === "blocked" || b.status === "cancelled" ? b.status : null;
      if (!status) return null;
      const branch = str(b.branch, 200);
      return { type: "result", taskId: b.taskId, status, text: str(b.text, HUB_LIMITS.resultChars), ...(branch ? { branch } : {}), ...optLink(b.link) };
    }
    case "cancel":
      return isHubId(b.taskId) ? { type: "cancel", taskId: b.taskId, ...sentAt(b.at) } : null;
    case "approval_request":
      if (!isHubId(b.requestId) || !isHubId(b.conversationId)) return null;
      return { type: "approval_request", requestId: b.requestId, conversationId: b.conversationId, title: str(b.title, HUB_LIMITS.titleChars), tool: str(b.tool, 80), preview: str(b.preview, 2000), reason: str(b.reason, 500) };
    case "approval_answer": {
      if (!isHubId(b.requestId) || !isHubId(b.conversationId)) return null;
      // "clear" is only for the "Next in line" ask of the task queue; elsewhere it counts as "deny".
      const decision = b.decision === "allow" ? "allow" : b.decision === "clear" ? "clear" : "deny";
      const mins = decision === "allow" && typeof b.forMinutes === "number" && Number.isFinite(b.forMinutes) ? Math.floor(b.forMinutes) : 0;
      // An edit rides only an allow, and only as one clean line; a bad edit is dropped with its allow (a deny), never
      // turned into an allow of the agent's own step.
      const edited = decision === "allow" && b.edited !== undefined ? cleanStepEdit(b.edited) : undefined;
      if (decision === "allow" && b.edited !== undefined && !edited) return { type: "approval_answer", requestId: b.requestId, conversationId: b.conversationId, decision: "deny", ...sentAt(b.at) };
      return { type: "approval_answer", requestId: b.requestId, conversationId: b.conversationId, decision, ...(mins > 0 && !edited ? { forMinutes: Math.min(mins, HUB_LIMITS.approvalForMaxMin) } : {}), ...(edited ? { edited } : {}), ...sentAt(b.at) };
    }
    case "command":
      if (!isHubId(b.commandId) || !isHubId(b.taskId) || !HUB_COMMAND_ACTIONS.includes(b.action as HubCommandAction)) return null;
      if (b.action === "inbox-asknext") return b.taskId === "antigravity" || b.taskId === "local" ? { type: "command", ...sentAt(b.at), commandId: b.commandId, action: b.action, taskId: b.taskId, on: b.on === true } : null;
      if (b.action === "board") {
        const board = cleanBoardCommand(b.board);
        return board ? { type: "command", ...sentAt(b.at), commandId: b.commandId, action: b.action, taskId: b.taskId, board } : null;
      }
      if (b.action === "assign") {
        const to = parseAssignTo(b.to);
        const model = to === "antigravity" && typeof b.model === "string" && /^[\w .:/()-]{0,80}$/.test(b.model) ? b.model : undefined;
        return to ? { type: "command", ...sentAt(b.at), commandId: b.commandId, action: b.action, taskId: b.taskId, to, ...(b.confirm === true ? { confirm: true } : {}), ...(model !== undefined ? { model } : {}) } : null;
      }
      if (b.action === "agent-label") return { type: "command", ...sentAt(b.at), commandId: b.commandId, action: b.action, taskId: b.taskId, label: cleanAgentLabel(b.label) };
      if (b.action === "inbox-built") {
        const note = cleanBuiltNote(b.note);
        return { type: "command", ...sentAt(b.at), commandId: b.commandId, action: b.action, taskId: b.taskId, ...(note ? { note } : {}) };
      }
      return { type: "command", ...sentAt(b.at), commandId: b.commandId, action: b.action as HubCommandAction, taskId: b.taskId };
    case "companion_cmd":
      return parseCompanionCmd(b);
    case "companion_result":
      return parseCompanionResult(b);
    case "command_result":
      if (!isHubId(b.commandId) || !isHubId(b.taskId)) return null;
      return { type: "command_result", commandId: b.commandId, taskId: b.taskId, ok: b.ok === true, text: str(b.text, 300), ...(b.ask === "running" || b.ask === "finished" ? { ask: b.ask } : {}) };
    case "approvals":
      if (!Array.isArray(b.items)) return null;
      return { type: "approvals", items: b.items.slice(0, HUB_LIMITS.approvalItems).map(cleanApproval).filter((a): a is HubApproval => !!a), at: num(b.at) };
    case "board": {
      if (!Array.isArray(b.items)) return null;
      const items = b.items.slice(0, HUB_LIMITS.boardActive + HUB_LIMITS.boardDone).map(cleanBoardItem).filter((i): i is HubBoardItem => !!i);
      return { type: "board", rev: num(b.rev), items, doneTotal: Math.max(num(b.doneTotal), items.filter((i) => i.status === "done").length), at: num(b.at) };
    }
    case "time_left": {
      const t = cleanTimeLeft(b.rollup, b.plan);
      return t ? { type: "time_left", ...t, at: num(b.at) } : null;
    }
    case "relays":
      return { type: "relays", keys: cleanRelayKeys(b.keys), at: num(b.at) };
    case "providers":
      return Array.isArray(b.items) ? { type: "providers", items: cleanHubProviders(b.items), at: num(b.at) } : null;
    case "quotas":
      return Array.isArray(b.items) ? { type: "quotas", items: cleanProviderQuotas(b.items), at: num(b.at) } : null;
    case "claude_work":
      return Array.isArray(b.sessions) ? { type: "claude_work", sessions: b.sessions.slice(0, 30).map(cleanClaudeSession).filter((x): x is HubClaudeSession => !!x), running: cleanClaudeRunning(b.running), at: num(b.at) } : null;
    case "research_part": {
      const parts = b.parts;
      const part = b.part;
      if (!isHubId(b.subId) || typeof parts !== "number" || !Number.isInteger(parts) || parts < 1 || parts > RESEARCH_LIMITS.parts) return null;
      if (typeof part !== "number" || !Number.isInteger(part) || part < 0 || part >= parts) return null;
      if (typeof b.data !== "string" || !b.data || b.data.length > RESEARCH_LIMITS.partChars || !B64URL.test(b.data)) return null;
      return { type: "research_part", subId: b.subId, part, parts, data: b.data };
    }
    case "research_outbox": {
      const parts = b.parts;
      const part = b.part;
      if (!isHubId(b.rev) || typeof parts !== "number" || !Number.isInteger(parts) || parts < 1 || parts > OUTBOX_PARTS) return null;
      if (typeof part !== "number" || !Number.isInteger(part) || part < 0 || part >= parts) return null;
      if (typeof b.data !== "string" || !b.data || b.data.length > RESEARCH_LIMITS.partChars || !B64URL.test(b.data)) return null;
      return { type: "research_outbox", rev: b.rev, part, parts, data: b.data };
    }
    case "research_lease":
      return Array.isArray(b.events) ? { type: "research_lease", events: parseLeaseEvents(b.events) } : null;
    case "connector_query": {
      const q = parseConnectorQuery(b);
      return q ? { type: "connector_query", ...q } : null;
    }
    case "connector_answer": {
      const a = parseConnectorAnswer(b);
      return a ? { type: "connector_answer", ...a } : null;
    }
    case "taskchat": {
      const q = parseTaskChatAsk(b);
      return q ? { type: "taskchat", ...q } : null;
    }
    case "taskchat_answer": {
      const a = parseTaskChatAnswer(b);
      return a ? { type: "taskchat_answer", ...a } : null;
    }
    case "taskchat_partial": {
      const p = parseTaskChatPartial(b);
      return p ? { type: "taskchat_partial", ...p } : null;
    }
    case "cloud_started": {
      if (!isHubId(b.taskId)) return null;
      const error = str(b.error, 300);
      return { type: "cloud_started", taskId: b.taskId, ...(isSafeLink(b.sessionUrl) ? { sessionUrl: b.sessionUrl } : {}), ...(error ? { error } : {}) };
    }
    case "agent_event": {
      if (!isHubId(b.runId)) return null;
      const state = parseAgentState(b.state, b.runId);
      if (!state || !Array.isArray(b.events)) return null;
      const events = b.events.slice(0, HUB_LIMITS.agentBatchEvents).map(parseActivityEvent).filter((e): e is ActivityEvent => !!e);
      return { type: "agent_event", runId: b.runId, state, events };
    }
    case "inbox_task": {
      if (!isHubId(b.taskId)) return null;
      const title = str(b.title, HUB_LIMITS.titleChars).trim();
      const state = INBOX_STATES.includes(b.state as HubInboxState) ? (b.state as HubInboxState) : null;
      if (!title || !state) return null;
      // An unknown executor from a newer PC is kept as written (a short word); only a missing or odd one is "claude".
      const executor: HubInboxExecutor = typeof b.executor === "string" && /^[a-z][a-z-]{0,23}$/.test(b.executor) ? b.executor : "claude";
      const from = b.from === "roee" || b.from === "self-work" ? b.from : "claude";
      return { type: "inbox_task", taskId: b.taskId, title, state, executor, from, ...optStr("branch", b.branch, 200), ...optStr("result", b.result, 300), ...optNum("estSteps", b.estSteps), ...optNum("steps", b.steps), ...stepNoteOf(b.now), ...agQuotaOf(b.agQuota), ...(state === "deferred" ? optNum("retryAt", b.retryAt) : {}), ...(isHubId(b.runId) ? { runId: b.runId } : {}), ...optStr("model", b.model, HUB_LIMITS.nameChars), ...(isHubId(b.boardId) ? { boardId: b.boardId } : {}), ...optNum("priority", b.priority), ...optNum("queuePos", b.queuePos), ...optNum("lineAt", b.lineAt), ...optStr("workItem", oneLine(b.workItem), 160), ...(typeof b.askNext === "boolean" ? { askNext: b.askNext } : {}), ...(Array.isArray(b.models) ? { models: b.models.filter((m): m is string => typeof m === "string" && m.length > 0).slice(0, 12).map((m) => m.slice(0, HUB_LIMITS.nameChars)) } : {}), ...(b.standing === true ? { standing: true } : {}), ...(HUB_WORK_KINDS.includes(b.kind as HubWorkKind) ? { kind: b.kind as HubWorkKind } : {}), ...optNum("startedAt", b.startedAt), ...optNum("endedAt", b.endedAt), ...optStr("cause", oneLine(b.cause), 160), at: num(b.at) };
    }
    case "ask_note": {
      const a = b.ask && typeof b.ask === "object" ? (b.ask as Record<string, unknown>) : undefined;
      if (!a || !isHubId(a.requestId) || !isHubId(a.conversationId)) return null;
      const until = num(a.until);
      if (!until) return null;
      return { type: "ask_note", ask: { requestId: a.requestId, conversationId: a.conversationId, kind: a.kind === "run" ? "run" : "tool", title: str(a.title, HUB_LIMITS.noteTitleChars).trim(), until }, waiting: Math.min(num(b.waiting), 999) };
    }
    default:
      return null;
  }
}

/** One task of the PC's shared task board as the hub page lists it (no details: those stay on the PC). */
export interface HubBoardItem {
  /** The board's id ("t12"). */
  id: string;
  title: string;
  status: "open" | "claimed" | "blocked" | "done";
  /** Who took it (claimed, blocked, done). */
  owner?: HubBoardWho;
  size: "small" | "big";
  /** A Fable task (kept for Claude Fable). */
  fable?: boolean;
  /** Lower is more urgent (the board's own number). */
  priority: number;
  /** Roee handed it to the local model (self-work takes it first). */
  forKesher?: boolean;
  /** What was done, first line, shortened. */
  result?: string;
  /** When it last changed (ms since epoch). */
  at: number;
}

/** Who works the shared board. */
export type HubBoardWho = "claude" | "kesher" | "roee";

/** What the hub page may do to a board task: the board's own reopen, a higher priority, "for self-work" on or off, and a note. */
export type HubBoardCommand = { op: "reopen" } | { op: "raise" } | { op: "for-kesher"; on: boolean } | { op: "note"; text: string };

/**
 * Checks a board command (after opening it, before applying it).
 *
 * @param x - Untrusted input.
 * @returns The command, or null.
 */
export function cleanBoardCommand(x: unknown): HubBoardCommand | null {
  if (!x || typeof x !== "object") return null;
  const c = x as Record<string, unknown>;
  if (c.op === "reopen" || c.op === "raise") return { op: c.op };
  if (c.op === "for-kesher") return { op: "for-kesher", on: c.on !== false };
  if (c.op === "note") {
    const text = str(c.text, HUB_LIMITS.boardNoteChars).trim();
    return text ? { op: "note", text } : null;
  }
  return null;
}

/**
 * Checks one board item of a snapshot.
 *
 * @param x - Untrusted input.
 * @returns The item, or null.
 */
export function cleanBoardItem(x: unknown): HubBoardItem | null {
  if (!x || typeof x !== "object") return null;
  const i = x as Record<string, unknown>;
  const status = i.status === "open" || i.status === "claimed" || i.status === "blocked" || i.status === "done" ? i.status : null;
  const title = str(i.title, HUB_LIMITS.titleChars).trim();
  if (!isHubId(i.id) || !status || !title) return null;
  const result = str(i.result, 300).trim();
  return {
    id: i.id,
    title,
    status,
    ...(i.owner === "claude" || i.owner === "kesher" || i.owner === "roee" ? { owner: i.owner } : {}),
    size: i.size === "small" ? "small" : "big",
    ...(i.fable === true ? { fable: true } : {}),
    priority: Math.min(num(i.priority) || 5, 99),
    ...(i.forKesher === true ? { forKesher: true } : {}),
    ...(result ? { result } : {}),
    at: num(i.at),
  };
}

/**
 * Fits a PC's board into one sealed snapshot: the active items (taken first, then blocked, then open by priority; at
 * most {@link HUB_LIMITS.boardActive}) and the newest {@link HUB_LIMITS.boardDone} done ones, fields capped, and
 * results then titles shortened (and the oldest done items dropped) until the whole is at most
 * {@link HUB_LIMITS.boardChars} characters.
 *
 * @param all - Every task of the board, as {@link HubBoardItem}s.
 * @returns The items to send, and how many done items the board holds in all.
 */
export function fitBoard(all: readonly HubBoardItem[]): { items: HubBoardItem[]; doneTotal: number } {
  const clean = all.map(cleanBoardItem).filter((i): i is HubBoardItem => !!i);
  const rank = { claimed: 0, blocked: 1, open: 2, done: 3 } as const;
  const active = clean.filter((i) => i.status !== "done").sort((a, b) => rank[a.status] - rank[b.status] || a.priority - b.priority || a.at - b.at).slice(0, HUB_LIMITS.boardActive);
  const doneAll = clean.filter((i) => i.status === "done").sort((a, b) => b.at - a.at);
  const done = doneAll.slice(0, HUB_LIMITS.boardDone);
  const size = (items: HubBoardItem[]) => JSON.stringify(items).length;
  const cut = (title: number, result: number) => (i: HubBoardItem): HubBoardItem => {
    const { result: r, ...rest } = i;
    return { ...rest, title: i.title.slice(0, title), ...(result && r ? { result: r.slice(0, result) } : {}) };
  };
  for (const [title, result] of [[200, 300], [120, 120], [80, 0]] as const) {
    const items = [...active.map(cut(title, result)), ...done.map(cut(title, result))];
    if (size(items) <= HUB_LIMITS.boardChars) return { items, doneTotal: doneAll.length };
  }
  // Still too big: the oldest done items go first.
  const short = active.map(cut(80, 0));
  const shortDone = done.map(cut(80, 0));
  while (shortDone.length && size([...short, ...shortDone]) > HUB_LIMITS.boardChars) shortDone.pop();
  return { items: [...short, ...shortDone], doneTotal: doneAll.length };
}

/**
 * Who an item is for: whoever took it, else KesherAI's self-work for a small or handed-over task, else Claude.
 *
 * @param i - The item.
 * @returns The worker.
 */
export function boardWho(i: Pick<HubBoardItem, "owner" | "forKesher" | "size" | "fable">): HubBoardWho {
  return i.owner ?? (!i.fable && (i.forKesher || i.size === "small") ? "kesher" : "claude");
}

/**
 * Whether an item waits on Roee: blocked, or taken by him and not done.
 *
 * @param i - The item.
 * @returns True when it needs him.
 */
export function boardWaitsOnMe(i: Pick<HubBoardItem, "status" | "owner">): boolean {
  return i.status === "blocked" || (i.status !== "done" && i.owner === "roee");
}

/**
 * The page's filters over a snapshot: Open (not done), Waiting on me, Done; and optionally one owner chip.
 *
 * @param items - The snapshot's items.
 * @param filter - The status filter.
 * @param who - An owner chip, or none for all.
 * @returns The matching items.
 */
export function boardView(items: readonly HubBoardItem[], filter: "open" | "me" | "done", who?: HubBoardWho): HubBoardItem[] {
  return items.filter((i) => (filter === "done" ? i.status === "done" : filter === "me" ? boardWaitsOnMe(i) : i.status !== "done") && (!who || boardWho(i) === who));
}

const INBOX_STATES: readonly HubInboxState[] = ["waiting", "waiting-run", "running", "done", "failed", "partial", "deferred"];
const SOURCES: readonly AgentSource[] = ["chat-helper", "inbox", "antigravity", "claude-cloud", "claude-chat"];
const RUN_STATES: readonly AgentRunState["state"][] = ["queued", "running", "waiting", "done", "failed", "cancelled"];
const FILE_OPS: readonly AgentFile["op"][] = ["read", "edit", "create", "delete"];
/** One commit of a helper session as the hub page lists it. */
export interface HubClaudeCommit {
  sha: string;
  title: string;
  files: number;
  at: number;
  /** The release (e.g. `0.6.504`) that included it; none = not released yet. */
  release?: string;
  /** Its GitHub page (only https://github.com/ links). */
  url?: string;
}

/** The commits of one Claude session (a helper agent's work), newest first. */
export interface HubClaudeSession {
  id: string;
  title: string;
  at: number;
  commits: HubClaudeCommit[];
}

/** A helper agent running now (from the claude-status branch); "maybe stuck" is worked out by the page from the times. */
export interface HubClaudeRunning {
  id: string;
  title: string;
  model: string;
  startedAt: number;
  /** When the lead last updated it (ms); startedAt when missing. */
  updatedAt?: number;
  lastNote?: string;
}

/** The running agents, cleaned (at most 10); anything that is not one is dropped. */
function cleanClaudeRunning(v: unknown): HubClaudeRunning[] {
  if (!Array.isArray(v)) return [];
  const out: HubClaudeRunning[] = [];
  for (const x of v.slice(0, 10)) {
    if (!x || typeof x !== "object") continue;
    const a = x as Record<string, unknown>;
    const title = oneLine(a.title);
    if (typeof a.id !== "string" || !/^[A-Za-z0-9_-]{1,40}$/.test(a.id) || !title || !num(a.startedAt)) continue;
    const note = oneLine(a.lastNote);
    out.push({ id: a.id, title: title.slice(0, 120), model: (oneLine(a.model) ?? "").slice(0, 40), startedAt: num(a.startedAt), ...optNum("updatedAt", a.updatedAt), ...(note ? { lastNote: note.slice(0, 200) } : {}) });
  }
  return out;
}

/** A commit of a session, cleaned; null when it is not one. */
function cleanClaudeCommit(x: unknown): HubClaudeCommit | null {
  if (!x || typeof x !== "object") return null;
  const c = x as Record<string, unknown>;
  const title = oneLine(c.title);
  if (typeof c.sha !== "string" || !/^[0-9a-f]{7,64}$/i.test(c.sha) || !title) return null;
  const release = typeof c.release === "string" && /^\d+\.\d+\.\d+$/.test(c.release) ? c.release : undefined;
  const url = typeof c.url === "string" && /^https:\/\/github\.com\/[\w.-]+\/[\w.-]+\/commit\/[0-9a-f]{7,64}$/i.test(c.url) ? c.url : undefined;
  return { sha: c.sha, title: title.slice(0, 200), files: num(c.files), at: num(c.at), ...(release ? { release } : {}), ...(url ? { url } : {}) };
}

/** A session, cleaned (at most 20 commits); null when it has no commit. */
function cleanClaudeSession(x: unknown): HubClaudeSession | null {
  if (!x || typeof x !== "object") return null;
  const s = x as Record<string, unknown>;
  const commits = Array.isArray(s.commits) ? s.commits.slice(0, 20).map(cleanClaudeCommit).filter((c): c is HubClaudeCommit => !!c) : [];
  const title = oneLine(s.title);
  if (!commits.length || !title || typeof s.id !== "string") return null;
  return { id: s.id.slice(0, 80), title: title.slice(0, 200), at: num(s.at), commits };
}

const num = (v: unknown): number => (typeof v === "number" && Number.isFinite(v) && v >= 0 ? Math.floor(v) : 0);
const optNum = (k: string, v: unknown) => (typeof v === "number" && Number.isFinite(v) && v >= 0 ? { [k]: Math.floor(v) } : {});
/** A string on one line (whitespace runs become one space), or undefined for anything else. */
const oneLine = (v: unknown): string | undefined => (typeof v === "string" ? v.replace(/\s+/g, " ").trim() : undefined);
/** A running task's current step (task-steps.ts StepNote), checked: short one-line strings, numbers only. */
function stepNoteOf(v: unknown): { now?: HubInboxTask["now"] } {
  if (!v || typeof v !== "object") return {};
  const o = v as Record<string, unknown>;
  const tool = oneLine(o.tool)?.slice(0, 60);
  if (!tool) return {};
  const target = oneLine(o.target)?.slice(0, 200);
  return { now: { tool, ...(target ? { target } : {}), at: num(o.at), ...(o.error === true ? { error: true } : {}) } };
}

/** Antigravity's quota as the PC reported it: a share 0..1 and an optional reset time. */
function agQuotaOf(v: unknown): { agQuota?: HubInboxTask["agQuota"] } {
  if (!v || typeof v !== "object") return {};
  const o = v as Record<string, unknown>;
  if (typeof o.left !== "number" || !Number.isFinite(o.left)) return {};
  return { agQuota: { left: Math.max(0, Math.min(1, o.left)), ...optNum("resetAt", o.resetAt) } };
}

const optStr = (k: string, v: unknown, max: number) => (typeof v === "string" && v ? { [k]: v.slice(0, max) } : {});

/**
 * A file path as an event may carry it: relative, forward slashes, no `..`, no drive or home prefix, at most 160
 * characters. A path that cannot be made safe is dropped.
 *
 * @param p - The path as the agent named it.
 * @returns The clean path, or undefined.
 */
export function cleanAgentPath(p: unknown): string | undefined {
  if (typeof p !== "string") return undefined;
  let s = p.trim().replace(/\\/g, "/");
  // An absolute path keeps only its last three parts (never a user name or a home folder).
  if (/^([a-zA-Z]:)?\//.test(s) || s.startsWith("~")) s = s.split("/").filter((x) => x && x !== "~").slice(-3).join("/");
  // eslint-disable-next-line no-control-regex -- control characters are exactly what is refused here
  if (!s || s.split("/").includes("..") || /[\u0000-\u001f]/.test(s)) return undefined;
  return s.slice(-160);
}

function parseWaiting(x: unknown): AgentWaiting | undefined {
  if (!x || typeof x !== "object") return undefined;
  const w = x as Record<string, unknown>;
  if (!isHubId(w.requestId) || !isHubId(w.conversationId)) return undefined;
  const reason = w.reason === "ask" || w.reason === "run-press" ? w.reason : "approval";
  return { reason, requestId: w.requestId, conversationId: w.conversationId, summary: str(w.summary, 200) };
}

/**
 * Checks one activity event (after opening a batch): a known type, its fields present and capped.
 *
 * @param x - Untrusted input.
 * @returns The event, or null.
 */
export function parseActivityEvent(x: unknown): ActivityEvent | null {
  if (!x || typeof x !== "object") return null;
  const e = x as Record<string, unknown>;
  const head = { seq: num(e.seq), t: num(e.t) };
  switch (e.type) {
    case "started": {
      const title = str(e.title, 120).trim();
      if (!title || !SOURCES.includes(e.source as AgentSource)) return null;
      return { ...head, type: "started", title, source: e.source as AgentSource, ...optStr("model", e.model, HUB_LIMITS.nameChars) };
    }
    case "step":
      return { ...head, type: "step", n: num(e.n), ...optNum("of", e.of), label: str(e.label, 80) };
    case "tool": {
      const name = str(e.name, 60);
      return name ? { ...head, type: "tool", name, ok: e.ok !== false, ...optNum("ms", e.ms) } : null;
    }
    case "file": {
      const path = cleanAgentPath(e.path);
      return path ? { ...head, type: "file", path, op: FILE_OPS.includes(e.op as AgentFile["op"]) ? (e.op as AgentFile["op"]) : "read" } : null;
    }
    case "usage":
      return { ...head, type: "usage", tokensIn: num(e.tokensIn), tokensOut: num(e.tokensOut) };
    case "waiting": {
      const w = parseWaiting(e);
      return w ? { ...head, type: "waiting", ...w } : null;
    }
    case "done": {
      const branch = str(e.branch, 200);
      return { ...head, type: "done", steps: num(e.steps), ...(branch ? { branch } : {}), ...(isSafeLink(e.link) ? { link: e.link } : {}), ...optStr("summary", e.summary, 300) };
    }
    case "failed":
      return { ...head, type: "failed", reason: str(e.reason, 200) };
    case "cancelled":
      return { ...head, type: "cancelled" };
    default:
      return null;
  }
}

/**
 * Checks a run's state (after opening a batch).
 *
 * @param x - Untrusted input.
 * @param runId - The batch's run id (the state must be for the same run).
 * @returns The state, or null.
 */
export function parseAgentState(x: unknown, runId: string): AgentRunState | null {
  if (!x || typeof x !== "object") return null;
  const s = x as Record<string, unknown>;
  if (s.runId !== runId || !SOURCES.includes(s.source as AgentSource) || !RUN_STATES.includes(s.state as AgentRunState["state"])) return null;
  const names = Array.isArray(s.fileNames) ? s.fileNames.map(cleanAgentPath).filter((p): p is string => !!p).slice(-5) : [];
  const waiting = s.state === "waiting" ? parseWaiting(s.waiting) : undefined;
  const branch = str(s.branch, 200);
  return {
    runId,
    title: str(s.title, 120).trim() || "Agent",
    source: s.source as AgentSource,
    state: s.state as AgentRunState["state"],
    ...optStr("model", s.model, HUB_LIMITS.nameChars),
    step: num(s.step),
    ...optNum("of", s.of),
    ...optStr("label", s.label, 80),
    startedAt: num(s.startedAt),
    lastEventAt: num(s.lastEventAt),
    ...optNum("endedAt", s.endedAt),
    ...optNum("tokensIn", s.tokensIn),
    ...optNum("tokensOut", s.tokensOut),
    files: num(s.files),
    fileNames: names,
    ...(waiting ? { waiting } : {}),
    ...(branch ? { branch } : {}),
    ...(isSafeLink(s.link) ? { link: s.link } : {}),
    ...optStr("summary", s.summary, 300),
    ...labelOf(s),
  };
}

/** The owner's label carried in a run's state, cleaned (agent-label.ts). */
function labelOf(s: Record<string, unknown>): Pick<AgentRunState, "name" | "note" | "labelAt"> {
  const l = cleanAgentLabel(s, typeof s.labelAt === "number" ? s.labelAt : undefined);
  return { ...(l.name ? { name: l.name } : {}), ...(l.note ? { note: l.note } : {}), ...(l.at ? { labelAt: l.at } : {}) };
}

/** What {@link syncPinger} gives back. */
export interface SyncPinger {
  /** Asks for a ping: sent now, or once at the end of the gap when one went out less than the gap ago. */
  ping(): void;
  /** Drops a held-back ping (the link closed). */
  cancel(): void;
}

/**
 * Holds `sync` pings to one per {@link HUB_LIMITS.syncPingMs}: the first goes at once, the ones asked for within the
 * gap become a single ping at its end (so the last write is always announced, and the hub never drops it).
 *
 * @param send - Sends the frame (the device's socket).
 * @param o - The gap and the clock (tests pass their own).
 * @returns The pinger.
 */
export function syncPinger(send: () => void, o: { gapMs?: number; now?: () => number; setTimer?: (cb: () => void, ms: number) => unknown; clearTimer?: (t: unknown) => void } = {}): SyncPinger {
  const gap = o.gapMs ?? HUB_LIMITS.syncPingMs;
  const now = o.now ?? Date.now;
  const setTimer = o.setTimer ?? ((cb: () => void, ms: number) => setTimeout(cb, ms));
  const clearTimer = o.clearTimer ?? ((t: unknown) => clearTimeout(t as ReturnType<typeof setTimeout>));
  let last = -Infinity;
  let held: unknown;
  const fire = () => {
    held = undefined;
    last = now();
    send();
  };
  return {
    ping() {
      if (held !== undefined) return;
      const wait = last + gap - now();
      if (wait <= 0) return fire();
      held = setTimer(fire, wait);
      (held as { unref?: () => void }).unref?.();
    },
    cancel() {
      if (held !== undefined) clearTimer(held);
      held = undefined;
    },
  };
}

/** One cloud provider the PC lends its phone (the same fields as `GET /api/providers/sync`). */
export interface HubProvider {
  id: string;
  type: "anthropic" | "openai-compatible";
  name: string;
  baseUrl?: string;
  apiKey: string;
}

/** How many providers one `providers` message carries. */
export const HUB_PROVIDERS_MAX = 20;

/**
 * Checks the providers of a sealed `providers` message: a safe id, an https address (a key is never sent to plain
 * http), a key; anything else is dropped.
 *
 * @param items - Untrusted list.
 * @returns At most {@link HUB_PROVIDERS_MAX} well-formed providers.
 */
export function cleanHubProviders(items: unknown): HubProvider[] {
  const out: HubProvider[] = [];
  if (!Array.isArray(items)) return out;
  for (const raw of items) {
    if (out.length >= HUB_PROVIDERS_MAX) break;
    if (!raw || typeof raw !== "object") continue;
    const p = raw as Record<string, unknown>;
    const id = typeof p.id === "string" ? p.id : "";
    const apiKey = typeof p.apiKey === "string" ? p.apiKey.trim() : "";
    if (!/^[a-z0-9-]{1,40}$/.test(id) || apiKey.length < 8 || apiKey.length > 500 || /\s/.test(apiKey) || out.some((o) => o.id === id)) continue;
    let baseUrl: string | undefined;
    if (typeof p.baseUrl === "string" && p.baseUrl) {
      try {
        const u = new URL(p.baseUrl);
        if (u.protocol !== "https:" || u.username || u.password || p.baseUrl.length > 200) continue;
        baseUrl = p.baseUrl.replace(/\/$/, "");
      } catch {
        continue;
      }
    }
    const name = (typeof p.name === "string" && p.name.trim() ? p.name.trim() : id).slice(0, 80);
    out.push({ id, type: p.type === "anthropic" ? "anthropic" : "openai-compatible", name, ...(baseUrl ? { baseUrl } : {}), apiKey });
  }
  return out;
}
