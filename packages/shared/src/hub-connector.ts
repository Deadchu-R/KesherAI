/**
 * The Claude connector's line to a PC (Roee, 27.11, "option A"): the one exception to the hub's end-to-end sealing
 * besides `send_task` and the Claude cloud path. While a PC's `connector` opt-in is on (Settings › Kesher Cloud, off by
 * default), the hub may seal a {@link ConnectorQuery} to it with the hub's own key; the PC answers with a
 * {@link ConnectorAnswer} sealed to the hub. The hub opens the answer in memory for that one MCP call only: it is never
 * queued, stored or logged (hub.ts `connectorAsk`). The PC is the real gate: it refuses every query while the opt-in is
 * off, takes only the ops below, rate-limits them and notes each in its own log (hub-client.ts).
 *
 * Plain data and validators only (no Node or browser API): the Worker and the PC share this copy.
 */
import { parseBatchRequest } from "./gemini-batch-request.js";
import { parseBatchClaim } from "./gemini-batch-claim.js";
import { BATCH_REMOTE, parseBatchGet } from "./gemini-batch-remote.js";
import type { ProviderQuota } from "./provider-quotas.js";
import { cleanProviderQuotas } from "./provider-quotas.js";
import { parseAssignTo, type AssignTo } from "./task-assign.js";
import { cleanBuiltNote } from "./built-note.js";
import type { StepNote } from "./task-steps.js";
import { AGENT_STATES, ATTENTION_REASONS, type AgentState, type AttentionReason } from "./agent-board.js";
import { parseCategorySet, type TaskCategory } from "./task-category.js";
import type { PlanText } from "./eta-plan.js";

/** What the connector may ask a PC for (anything else is refused before it is sealed, and again on the PC). */
export type ConnectorOp = "tasks" | "task" | "quotas" | "agents" | "night" | "add" | "research" | "action" | "approvals" | "approve" | "batch-items" | "batch-plan" | "research-move" | "cancel" | "batch-claim" | "batch-done" | "batch-get" | "jobs" | "job-action" | "tool-list" | "tool-call" | "tool-job" | "update" | "update-act" | "ask" | "quick-large" | "usage-stop";

/**
 * The ops the hub may send a second time after a try without an answer: reads (nothing changes) and the ones that
 * ignore a repeat (`research` returns the number it already made, `research-move` and `cancel` set a state). `add`,
 * `action`, `approve` and `job-action` are never repeated by the hub: the first may have been done.
 */
export const CONNECTOR_RETRY_OPS: readonly ConnectorOp[] = ["tasks", "task", "quotas", "agents", "night", "approvals", "batch-items", "batch-plan", "batch-get", "jobs", "tool-list", "research", "research-move", "cancel", "update", "quick-large"];

/** The ops that change something on the PC (the rest only read). A timeout on one of these leaves the outcome unknown. */
export const CONNECTOR_WRITE_OPS: readonly ConnectorOp[] = ["add", "research", "research-move", "cancel", "action", "approve", "job-action", "tool-call", "tool-job", "batch-claim", "batch-done", "update-act", "quick-large", "usage-stop"];

/** What the connector says when a write was sent to the PC but no answer came back: "accepted, not yet received". */
export interface SentUnconfirmed {
  /** Always `sent_unconfirmed` (the hub put it on the PC's socket; the PC has not confirmed it did it). */
  state: "sent_unconfirmed";
  /** Whether Claude may repeat the call without doing the thing twice (`research` returns the number it already made). */
  repeatSafe: boolean;
  /** The words for Claude to pass on (English; Claude answers the owner in the owner's language). */
  text: string;
}

/**
 * The "accepted but not yet received" state of a write that timed out after the hub sent it: not a failure and not a
 * success, so Claude neither says "done" nor queues it twice. Reads are never in this state (they are simply retried).
 *
 * @param op - The op that was sent.
 * @param why - The hub's own reason (`busy: ...` or `offline: ...`), appended so the owner sees the cause.
 * @returns The state, or null for a read (use the plain error).
 */
export function sentUnconfirmed(op: ConnectorOp, why = ""): SentUnconfirmed | null {
  if (!CONNECTOR_WRITE_OPS.includes(op)) return null;
  const repeatSafe = CONNECTOR_RETRY_OPS.includes(op);
  const next = op === "research"
    ? "Call kesher_add_research again with the same topic: a repeat within 30 minutes returns the number already made, nothing is queued twice."
    : op === "update-act"
      ? "Do not repeat it yet: call kesher_updates with action check first; the PC may already be installing (it restarts and is offline for a few minutes)."
      : repeatSafe
      ? "Repeating it is safe (it only sets a state)."
      : "Do not repeat it yet: look in the list (kesher_tasks) first, it may already be there.";
  const cause = why.replace(/^(busy|offline):\s*/, "").trim().slice(0, 240);
  return { state: "sent_unconfirmed", repeatSafe, text: `Sent to the PC, not yet confirmed as received${cause ? ` (${cause})` : ""}. ${next}` };
}

/** The reads the PC's fast lane may answer from their last good answer while a fresh one is slow. */
export const CONNECTOR_LANE_OPS: readonly ConnectorOp[] = ["tasks", "task", "quotas", "agents", "night", "jobs", "update"];

export const CONNECTOR_OPS: readonly ConnectorOp[] = ["usage-stop", "tasks", "task", "quotas", "agents", "night", "add", "research", "action", "approvals", "approve", "batch-items", "batch-plan", "research-move", "cancel", "batch-claim", "batch-done", "batch-get", "jobs", "job-action", "tool-list", "tool-call", "tool-job", "update", "update-act", "ask", "quick-large"];

/**
 * The ops the Gemini connector sends (its `kesher_batch_claim` / `kesher_batch_done`, gemini-batch-claim.ts, and
 * `kesher_batch_get` / the batch link, gemini-batch-remote.ts), not the Claude connector: they only mark copied items
 * claimed or delivered, or read a copy the owner made for Gemini, so the PC takes them without the Claude opt-in.
 */
export const GEMINI_CONNECTOR_OPS: readonly ConnectorOp[] = ["batch-claim", "batch-done", "batch-get"];

/** What a task is, as `kesher_tasks` shows it and filters by (a Deep Research is told apart from a regular research). */
export type ConnectorKind = "research" | "deep-research" | "design" | "code" | "task";

export const CONNECTOR_KINDS: readonly ConnectorKind[] = ["research", "deep-research", "design", "code", "task"];

/** The task actions the hub page already offers, and nothing else: Run, add to / take out of the queue, Stop, "Who does it", "Already built" (`done`). */
export type ConnectorAction = "run" | "queue" | "unqueue" | "stop" | "assign" | "done" | "model";

export const CONNECTOR_ACTIONS: readonly ConnectorAction[] = ["run", "queue", "unqueue", "stop", "assign", "done", "model"];

/** A task's model as the connector may set it (`model` action; empty = the executor's setting; Codex: `<model>@<effort>`). */
export const CONNECTOR_MODEL = /^[\w.:/@-]{0,80}$/;

/** Which tasks `tasks` lists: still to do (waiting, queued, deferred), running now, ended, or all of them. */
export type ConnectorFilter = "open" | "running" | "ended" | "all";

/** Executors a new task may name (`auto`: the PC's own routing, the same as "+ Task"). */
export const CONNECTOR_EXECUTORS = ["auto", "antigravity", "local", "opus", "gemini", "opencode", "ghostcli", "gemini-code", "codex", "claude", "claude-code"] as const;
/** One of {@link CONNECTOR_EXECUTORS}. */
export type ConnectorExecutor = (typeof CONNECTOR_EXECUTORS)[number];

/** Who may do a `kesher_add_code` task (the executors of the task inbox that write code). */
export const CODE_EXECUTORS = ["auto", "antigravity", "local", "opencode", "ghostcli", "gemini-code", "claude", "claude-code", "codex"] as const;

/** The risk of a `kesher_add_code` task (the inbox's `medium` is called `normal` here). */
export type CodeRisk = "low" | "normal" | "high";

/** The most allowed paths one `kesher_add_code` task names. */
export const CODE_PATHS_MAX = 20;

/** A path (or glob) the connector may name: plain characters only (no spaces, quotes, `~`, backslash, `;`, `,` or braces). */
const CODE_PATH = /^[\w@+.*/-]{1,120}$/;

/**
 * Whether one allowed path of a code task is acceptable: relative, no `..` or `.` segment, no drive letter, plain
 * characters, not `.git`.
 *
 * @param p - The path or glob as Claude wrote it.
 */
export function validCodePath(p: string): boolean {
  if (!CODE_PATH.test(p) || p.startsWith("/") || /^[a-z]:/i.test(p)) return false;
  return !p.split("/").some((seg) => seg === ".." || seg === "." || seg === "" || seg.toLowerCase() === ".git");
}

/**
 * The first fault of a `kesher_add_code` request's `paths`, `check`, `max_files` and `risk`, in words, or undefined when
 * all are fine. Both tool lists call it first so Claude gets a clear reason, not "not allowed".
 *
 * @param a - The tool's arguments.
 */
export function codeArgsFault(a: Record<string, unknown>): string | undefined {
  if (a.paths !== undefined) {
    if (!Array.isArray(a.paths) || a.paths.length > CODE_PATHS_MAX) return `paths must be a list of at most ${CODE_PATHS_MAX} relative paths.`;
    const bad = a.paths.find((p) => typeof p !== "string" || !validCodePath(p));
    if (bad !== undefined) return `The path "${String(bad).slice(0, 60)}" is not allowed: use relative paths or globs (letters, digits, . _ - @ + * /), with no "..", no absolute path and no .git.`;
  }
  if (a.check !== undefined && (typeof a.check !== "string" || /[\p{Cc}`$<>]/u.test(a.check))) return "check must be one line (a test command or a done-when sentence) with no backtick, $, < or >.";
  if (a.max_files !== undefined && (!Number.isInteger(a.max_files) || (a.max_files as number) < 1 || (a.max_files as number) > 60)) return "max_files must be a whole number from 1 to 60.";
  if (a.risk !== undefined && a.risk !== "low" && a.risk !== "normal" && a.risk !== "high") return "risk must be low, normal or high.";
  return undefined;
}

/** Limits of the connector's line (the sealed answer must stay under the envelope cap: about 12 KB). */
export const CONNECTOR_LIMITS = {
  /** Tasks one `tasks` answer lists. */
  tasks: 30,
  /** Steps one `task` answer carries (the newest). */
  steps: 12,
  /** Agents one `agents` answer lists. */
  agents: 16,
  /** A new task's goal, in characters (the inbox's own cap). */
  goalChars: 6000,
  /** Approval cards one `approvals` answer lists (the oldest first). */
  approvals: 10,
  /** Model jobs one `jobs` answer lists (the newest first). */
  jobs: 12,
  /** A model job's prompt, in characters. */
  jobTitleChars: 100,
  /** An approval's preview and reason, in characters (the card on the PC keeps the whole text). */
  previewChars: 700,
  /** The new text of an `approve` `edit` (control-edit.ts caps each field again). */
  editedChars: 4000,
  reasonChars: 240,
  /** The longest "Allow for a while" the connector may ask for, in minutes (the view offers 10). */
  maxAllowMinutes: 60,
  /** A row's title in a list. */
  titleChars: 120,
  /**
   * The most bytes of an answer's JSON before sealing, and of the bytes that are sealed (the envelope takes 16K base64url
   * characters, about 12 KB). A bigger answer than `sealedBytes` is gzipped first (hub-crypto.ts `packConnectorAnswer`).
   */
  answerBytes: 40_000,
  sealedBytes: 12_000,
  /** The words Claude reads with an answer (task lists, category times, the deadline, a tool's JSON): kept with their lines. */
  textChars: 24_000,
  /** How long the hub waits for the PC's answer to one try (a try that fails is made once more: see `retryBackoffMs`). */
  waitMs: 8_000,
  /** The pause before the hub's one retry of a try that got no answer, or a "busy:" answer (ms; shortened for short waits). */
  retryBackoffMs: 700,
  /**
   * The PC's fast lane (hub-connector.ts): a read that is still running after `laneSoftMs` is answered from its last
   * good answer (when it is younger than `laneStaleMs`) and goes on in the background; any op still running after
   * `laneHardMs` is answered "busy: ..." so the hub never waits in silence. `laneHardMs` stays below `waitMs`.
   */
  laneSoftMs: 1_500,
  laneHardMs: 5_000,
  laneStaleMs: 5 * 60_000,
  /**
   * How far a query's time (`at`, set by the hub) may be from the PC's clock, either way: an older query is refused,
   * so one captured and delivered again after the PC restarted (its replay memory is gone) does nothing. Wide enough
   * for a PC clock a few minutes off.
   */
  maxSkewMs: 5 * 60_000,
  /** Queries a PC takes in a minute (and the hub sends per connection). */
  perMinute: 30,
  /**
   * `ask` (kesher_ask, quick-ask.ts): how long the hub waits for the answer (the PC gives up after 90 s and says
   * "timeout"; a little more for the way there and back), the prompt and system text in characters, the most tokens,
   * the answer's text in characters (Hebrew is two bytes a character: the sealed answer must stay small), and the asks
   * a PC takes in a minute (apart from `perMinute`: a game asks often).
   */
  askWaitMs: 95_000,
  askPromptChars: 8000,
  askSystemChars: 2000,
  askMaxTokens: 2000,
  askAnswerChars: 3000,
  askPerMinute: 60,
} as const;

/** One question from the connector (sealed from the hub to one PC). */
export interface ConnectorQuery {
  /** Matches the answer to the waiting MCP call. */
  queryId: string;
  op: ConnectorOp;
  /** When the hub asked (ms; see {@link CONNECTOR_LIMITS.maxSkewMs}). The PC refuses a query without it. */
  at?: number;
  /** `tasks`: which tasks, and only one executor's when set. */
  filter?: ConnectorFilter;
  executor?: string;
  /** `tasks`: only this kind of task (see {@link ConnectorKind}). */
  taskKind?: ConnectorKind;
  /** `tasks`: also one summed time left for these categories together. */
  categories?: (TaskCategory | "other")[];
  /** `tasks`: the owner's deadline words; the answer adds the deadline plan. */
  deadline?: string;
  /** `tasks`: which page of the list (1, the default, is the newest {@link CONNECTOR_LIMITS.tasks}). */
  page?: number;
  /** `add`: put the new task at the head of its executor's line (the inbox's `priority: high`, 18.12: it got place 295). */
  urgent?: boolean;
  /** `task`, `action`, `research-move`, `cancel`: the inbox task (`research-move` and `cancel` also take a research prompt's number). */
  taskId?: string;
  /** `add`: the new task's title and goal, and who does it (default `auto`). */
  title?: string;
  goal?: string;
  /** `research`: `title` is the topic (and `goal` an optional extra line of context); `deep` puts it in Deep Research instead of the normal research queue. */
  deep?: boolean;
  /** `add`: `design` makes a design task (the Designs tab); `code` is `kesher_add_code` (with the fields below); none is the plain "+ Task". */
  kind?: "design" | "code";
  /** `add` with kind `code`: the done-when line or test command (one line), the allowed paths, the most files (1-60) and the risk. */
  check?: string;
  paths?: string[];
  maxFiles?: number;
  risk?: CodeRisk;
  /** `batch-plan` / `batch-items` ("Copy many for Gemini"): which items (the keys `<kind>:<id>` in `ids` win; else `kinds` and a scope, with `category` for "category"). */
  scope?: "all" | "waiting" | "category";
  kinds?: Array<"design" | "research" | "deep" | "code">;
  category?: string;
  ids?: string[];
  /** `batch-claim` / `batch-done` (Gemini's handshake, with `ids`): the copy's id, and the claim's optional short plan. */
  copy?: string;
  plan?: string;
  /** `batch-claim` / `batch-done`: the provider or executor making the call (absent: Gemini). */
  by?: string;
  /** `batch-get`: a copy by its link id instead of `copy`, and which part (from 1). */
  link?: string;
  part?: number;
  /** `action`: what to do; `assign` also names who (`to`), and `confirm` says yes to stopping a running task first. */
  action?: ConnectorAction;
  to?: AssignTo;
  confirm?: boolean;
  /** `action` `done` ("already built"): an optional commit or file that shows it (see `cleanBuiltNote`). */
  note?: string;
  /** `model` action: the task's model (empty: the executor's setting; Codex: `<model>@<effort>`). `ask`: a model of the named provider, or the local model's name. */
  model?: string;
  /** `approve`: the chat and the request (from `approvals`), the decision, and for `allow` how long to keep allowing that tool in that chat. */
  conversationId?: string;
  requestId?: string;
  /** `edit`: allow once with `edited` in place of the card's editable field. Its own word, so an older PC refuses it instead of allowing the card as it was. */
  decision?: "allow" | "deny" | "edit";
  forMinutes?: number;
  edited?: string;
  /** `job-action`: a model job (from `jobs`) and what to do with it. */
  jobId?: string;
  jobAction?: ConnectorJobAction;
  /** `tool-list` / `tool-call` (KesherAI's tools for other apps, tool-exposure.ts): an area, a word, an exact tool name, and for a call its arguments. */
  area?: string;
  word?: string;
  tool?: string;
  toolArgs?: Record<string, unknown>;
  /** `tool-job`: the call's job (`jobId`) and what to do (`status`, the default, or `cancel`). */
  toolAction?: "status" | "cancel";
  /** `update-act`: install when the PC is free, or stop everything and install now (`now` also needs `confirm`). */
  updateAction?: ConnectorUpdateAction;
  /**
   * `quick-large` (kesher_quick_large): show, turn on or turn off the one-off "large local model in the daytime". On
   * needs its end: a clock time on the PC (`largeUntil`, "HH:MM") or a number of hours (`largeHours`), 12 hours at most.
   */
  largeAction?: "status" | "on" | "off";
  largeUntil?: string;
  largeHours?: number;
  /** `usage-stop` (kesher_usage_stop): the new stop percents (10-100); neither: only read them. */
  fiveHourMax?: number;
  weekMax?: number;
  /** `ask` (kesher_ask): the question, optional instructions, the longest answer in tokens, and where it may run. */
  prompt?: string;
  system?: string;
  maxTokens?: number;
  /** auto, local, cloud, or one provider by name (codex, claude, ghostcli, …). */
  prefer?: string;
}

/** `ask`'s answer: the text, the model that wrote it and how long it took (ms); or why there is none (`timeout`). */
export type ConnectorAskAnswer = { text: string; model: string; ms: number } | { error: string; ms: number };

/**
 * `kesher_ask`, as both the hub's MCP server and KesherAI's own list it (task r-20261213-13): one question, one short
 * text answer, no task, branch or file. `device` is added by the hub (it serves more than one PC).
 */
export const ASK_TOOL = {
  name: "kesher_ask",
  title: "Quick answer",
  description:
    "Asks one of KesherAI's chat models a single question and returns a short text answer: {text, model, ms}. For quick decisions (a game move, a yes/no, a short line), not for coding: no task, branch or file is made. prefer auto uses the local model while it may run (a small quick-answer model at any hour, a large one only in the night hours, never while a game runs), otherwise a free cloud model (then GhostCLI chat); local runs only on the local model; cloud never uses it. Without prefer it is phone: the CPU model, the GPU model only if already loaded, else a provider, never a local model during a game; the reason is in the model label. Up to 90 s; on {error: \"timeout\"} you may try once more. Do not send private data: the prompt may go to a cloud provider.",
  inputSchema: {
    type: "object",
    properties: {
      prompt: { type: "string", maxLength: 8000, description: "The question (up to 8000 characters)." },
      system: { type: "string", maxLength: 2000, description: "Optional instructions (up to 2000 characters)." },
      maxTokens: { type: "integer", minimum: 1, maximum: 2000, description: "The longest answer in tokens (default 400)." },
      model: { type: "string", pattern: "^[\\w.:/@-]{1,120}$", description: "Optional: a model of the provider named in prefer (e.g. gpt-6.2-sol for codex, claude-sonnet-5 for ghostcli), or the local model's name with prefer local." },
      prefer: { type: "string", pattern: "^[a-z][a-z0-9-]{1,39}$", description: "Where it may run (default phone): auto, local, cloud, phone (the CPU model, the GPU model only if already loaded, else a provider; the reason is in the model label), or one provider by name, low reasoning and its own daily cap: codex, claude, ghostcli, gemini, opencode-go, nvidia-nim, freecloud, fc-mistral, fc-openrouter, fc-cloudflare, fc-zhipu (not antigravity)." },
    },
    required: ["prompt"],
    additionalProperties: false,
  },
  annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: false, openWorldHint: true },
} as const;

/** The longest one-off "large local model in the daytime" (hours); it ends by itself. */
export const QUICK_LARGE_MAX_HOURS = 12;

/**
 * `kesher_usage_stop`: at what share of Claude's 5-hour and weekly usage KesherAI stops giving Claude Code new tasks
 * (Settings › Task inbox › Claude Code). A raise waits for the owner's yes on the PC (core usage-stop.ts).
 * KesherAI's own MCP server lists the same tool (mcp-connector-tools.ts).
 */
export const USAGE_STOP_TOOL = {
  name: "kesher_usage_stop",
  title: "Claude Code usage stop",
  description: "Read or change at what percent of Claude's 5-hour and weekly usage KesherAI stops giving Claude Code new tasks (10-100; 100 = no early stop). No numbers: shows the current two. Lowering applies at once. Raising either one loosens a spending limit, so the whole change waits for the owner's yes in KesherAI (Settings > Connector): tell them, and never try to get around it. Change it only when the owner asks.",
  inputSchema: {
    type: "object",
    properties: {
      fiveHourMax: { type: "integer", minimum: 10, maximum: 100, description: "The stop for the 5-hour window, in percent." },
      weekMax: { type: "integer", minimum: 10, maximum: 100, description: "The stop for the week, in percent." },
    },
    additionalProperties: false,
  },
  annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false },
} as const;

/**
 * A `kesher_usage_stop` call as a `usage-stop` query, or what is wrong with it in words.
 *
 * @param args - The tool's arguments (other keys are ignored).
 * @returns The query without its id and time, or `{ fault }`.
 */
export function usageStopQuery(args: Record<string, unknown>): { op: "usage-stop"; fiveHourMax?: number; weekMax?: number } | { fault: string } {
  const out: { op: "usage-stop"; fiveHourMax?: number; weekMax?: number } = { op: "usage-stop" };
  for (const k of ["fiveHourMax", "weekMax"] as const) {
    const v = args[k];
    if (v === undefined) continue;
    if (typeof v !== "number" || !Number.isInteger(v) || v < 10 || v > 100) return { fault: `${k} must be a whole number from 10 to 100.` };
    out[k] = v;
  }
  return out;
}

/**
 * `kesher_quick_large` (14.12): the one-off that lets a large local model (over 8 GB) answer quick asks in the
 * daytime too. Turning it on needs its end (a clock time or hours); it turns itself off then, and never runs during a
 * game. KesherAI's own MCP server lists the same tool (mcp-connector-tools.ts).
 */
export const QUICK_LARGE_TOOL = {
  name: "kesher_quick_large",
  title: "Large local model in the daytime",
  description: "The one-off that lets a large local model (over 8 GB) answer kesher_ask and /v1/ask in the daytime too (normally only 23:00-08:00). action status (default) shows whether it is on and until when; action on needs when it ends, either until (a clock time on the PC, \"HH:MM\", e.g. \"18:00\") or hours (e.g. 3; at most 12), and answers with the end time; action off ends it now. It turns itself off at that time and never runs while a game plays. Ask the owner when it should end if they did not say.",
  inputSchema: {
    type: "object",
    properties: {
      action: { type: "string", enum: ["status", "on", "off"], description: "status (default): read only. on: allow large models until the end given. off: end it now." },
      until: { type: "string", pattern: "^([01]?[0-9]|2[0-3]):[0-5][0-9]$", description: "on only: the clock time it ends, on the PC's clock (\"HH:MM\"). Give this or hours." },
      hours: { type: "number", exclusiveMinimum: 0, maximum: QUICK_LARGE_MAX_HOURS, description: "on only: how many hours it stays on (at most 12). Give this or until." },
    },
    additionalProperties: false,
  },
  annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false },
} as const;

/**
 * A `kesher_quick_large` call as a `quick-large` query, or what is wrong with it in words (on needs exactly one end).
 *
 * @param args - The tool's arguments.
 * @returns The query without its id and time, or `{ fault }`.
 */
export function quickLargeQuery(args: Record<string, unknown>): { op: "quick-large"; largeAction: "status" | "on" | "off"; largeUntil?: string; largeHours?: number } | { fault: string } {
  const action = args.action === undefined ? "status" : args.action;
  if (action !== "status" && action !== "on" && action !== "off") return { fault: "action must be status, on or off." };
  if (action !== "on") return { op: "quick-large", largeAction: action };
  const until = typeof args.until === "string" ? args.until.trim() : undefined;
  const hours = args.hours;
  if (until === undefined && hours === undefined) return { fault: "on needs when it ends: until (\"HH:MM\", e.g. \"18:00\") or hours (e.g. 3, at most 12). Ask the owner." };
  if (until !== undefined && hours !== undefined) return { fault: "Give until or hours, not both." };
  if (until !== undefined && !/^([01]?\d|2[0-3]):[0-5]\d$/.test(until)) return { fault: "until must be a clock time, \"HH:MM\" (e.g. \"18:00\")." };
  if (hours !== undefined && (typeof hours !== "number" || !Number.isFinite(hours) || hours <= 0 || hours > QUICK_LARGE_MAX_HOURS)) return { fault: `hours must be a number above 0 and at most ${QUICK_LARGE_MAX_HOURS}.` };
  return { op: "quick-large", largeAction: "on", ...(until !== undefined ? { largeUntil: until } : { largeHours: hours as number }) };
}

/**
 * The fields of a `kesher_ask` call as an `ask` query (the PC checks them again).
 *
 * @param args - The tool's arguments.
 * @returns The query without its id and time.
 */
export function askQuery(args: Record<string, unknown>): Record<string, unknown> {
  return { op: "ask", prompt: args.prompt, system: args.system, maxTokens: args.maxTokens, prefer: args.prefer, model: args.model };
}

/**
 * What is wrong with a `kesher_ask` call's arguments, in words, before anything is sent.
 *
 * @param args - The tool's arguments.
 * @returns Undefined when they are fine.
 */
export function askArgsFault(args: Record<string, unknown>): string | undefined {
  if (typeof args.prompt !== "string" || !args.prompt.trim()) return "prompt is required (the question, up to 8000 characters).";
  if (args.prompt.length > CONNECTOR_LIMITS.askPromptChars) return `prompt is longer than ${CONNECTOR_LIMITS.askPromptChars} characters.`;
  if (args.system !== undefined && (typeof args.system !== "string" || args.system.length > CONNECTOR_LIMITS.askSystemChars)) return `system must be text of up to ${CONNECTOR_LIMITS.askSystemChars} characters.`;
  if (args.maxTokens !== undefined && (!Number.isInteger(args.maxTokens) || (args.maxTokens as number) < 1 || (args.maxTokens as number) > CONNECTOR_LIMITS.askMaxTokens)) return `maxTokens must be a whole number from 1 to ${CONNECTOR_LIMITS.askMaxTokens}.`;
  if (args.prefer !== undefined && (typeof args.prefer !== "string" || !/^[a-z][a-z0-9-]{1,39}$/.test(args.prefer))) return "prefer must be auto, local, cloud or a provider's name (codex, claude, ghostcli, gemini, …).";
  if (args.model !== undefined && (typeof args.model !== "string" || !/^[\w.:/@-]{1,120}$/.test(args.model))) return "model must be a model's name (the local model's, or one of the named provider's, e.g. gpt-6.2-sol).";
  return undefined;
}

/**
 * What `update-act` may do (the Updates page's own buttons, nothing else): `when-free` turns on "Install when the
 * computer is free" (the update waits for running chats, agent tasks and downloads to end, then installs by itself);
 * `now` is "Stop everything and update now" (what runs is written down first and comes back after the restart).
 */
export type ConnectorUpdateAction = "when-free" | "now";
export const CONNECTOR_UPDATE_ACTIONS: readonly ConnectorUpdateAction[] = ["when-free", "now"];

/** At most this many "what is new" lines and "what the update waits for" rows in one answer. */
export const CONNECTOR_UPDATE_LIMITS = { notes: 8, noteChars: 160, waits: 6, waitChars: 160 } as const;

/**
 * The PC's version and its update, for `update` and `update-act` (modelled on Home Assistant's update entity: the
 * installed and the latest version, whether it is installing, a short summary of what is new).
 */
export interface ConnectorUpdate {
  /** The version running on the PC. */
  installed: string;
  /** How it was installed: an installer (`package`) or a source checkout (`git`, updates by pulling). */
  source: "package" | "git";
  /** The newest version seen on GitHub (or on another of the owner's computers). */
  latest?: string;
  /** True when `latest` is newer than `installed` and can be installed now. */
  newer: boolean;
  /** A newer version whose installer for this PC is still being built. */
  building?: string;
  /** While `building`: minutes to go and the ready-at time (ms), from past build durations. */
  buildEstMinutes?: number;
  buildReadyAt?: number;
  /** What is new (the release's lines, newest first). */
  notes: string[];
  /** True while an update downloads or installs. */
  installing: boolean;
  /** The install's step now, or its last error. */
  step?: string;
  error?: string;
  /** Installed; KesherAI restarts into it. */
  restartRequired?: boolean;
  /** "Install when the computer is free" is on. */
  whenFree: boolean;
  /** How many running things hold the update, and whether all of them may be cut off ("now" is safe to offer). */
  holding: number;
  canForce: boolean;
  /** What holds it, by name and why (the same words as the Updates page). */
  waits: Array<{ what: string; why: string }>;
  /** Why the check could not reach GitHub (the rest of the answer is still true). */
  checkError?: string;
}

/** What the connector may do with a model job: stop it, or run the same graph again. */
export type ConnectorJobAction = "cancel" | "retry";
export const CONNECTOR_JOB_ACTIONS: readonly ConnectorJobAction[] = ["cancel", "retry"];

/** What a model job makes, by its output files (`other` when unknown). */
export type ConnectorJobKind = "image" | "audio" | "video" | "model3d" | "other";
export const CONNECTOR_JOB_KINDS: readonly ConnectorJobKind[] = ["image", "audio", "video", "model3d", "other"];
/** A model job's state: `waiting` in ComfyUI's queue, `running`, `done`, `failed`, or `cancelled`. */
export type ConnectorJobState = "waiting" | "running" | "done" | "failed" | "cancelled";
export const CONNECTOR_JOB_STATES: readonly ConnectorJobState[] = ["waiting", "running", "done", "failed", "cancelled"];

/** One picture, sound, video or 3D job of the PC's ComfyUI, as the connector shows it (no file contents: the hub never sees them). */
export interface ConnectorJob {
  jobId: string;
  kind: ConnectorJobKind;
  state: ConnectorJobState;
  /** The prompt text, cut (empty when the graph has none). */
  title: string;
  /** How many files it made, and the first one's name (a plain file name, no folder). */
  outputs?: number;
  firstFile?: string;
  /** Why it failed, in one line. */
  error?: string;
  /** Whether Retry applies (the graph is still in ComfyUI's history). */
  canRetry?: boolean;
}

/** A task as the connector lists it: short fields only, never the goal's text. */
export interface ConnectorTaskRow {
  taskId: string;
  title: string;
  /** The hub's task states (HubInboxState): waiting, waiting-run, deferred, running, done, partial, failed. */
  state: string;
  executor: string;
  /** Place in the queue (1 = next), while it waits. */
  queuePos?: number;
  /** Steps taken so far and the estimate ("step X of ~N"). */
  steps?: number;
  estSteps?: number;
  /** Minutes until it is done (wait in line plus run, from measured run times) and the clock time (ms since epoch). */
  estMinutes?: number;
  etaAt?: number;
  model?: string;
  /** What it is (research, deep-research, design, code or task). */
  kind?: ConnectorKind;
  /** The one status of an agent task (agent-board.ts): working, needs-you, done, failed, queued or idle. */
  attention?: AgentState;
  /** Why it needs the person (only with `attention: "needs-you"`). */
  attentionReason?: AttentionReason;
  /** Ids of other active tasks whose allowed paths overlap this task's (at most 5). */
  overlaps?: string[];
  /** When it last changed state or steps (ms since epoch); `kesher_tasks since` keeps the rows newer than this. */
  updatedAt?: number;
}

/** One task in full, for `kesher_task` and the task view: the short fields, its branch, result, cause and newest steps. */
export interface ConnectorTaskDetail extends ConnectorTaskRow {
  branch?: string;
  /** The agent's short report, or why it stopped (at most 300 characters). */
  result?: string;
  /** The one-line cause of a failed, partial or deferred task. */
  cause?: string;
  startedAt?: number;
  endedAt?: number;
  /** Claude Code only: what the run used, in tokens (cache reads included), as the "N tok" column. */
  tokens?: number;
  /** Why a waiting task is at its place in the line (the row's order line, English). */
  lineReason?: string;
  /** The newest steps, oldest first (tool, short target, time, failed). */
  stepLog: StepNote[];
  /** What the agent changed (review pane, read only here: approve / reject / ask for changes are the owner's, on the PC or phone). */
  review?: ConnectorReview;
}

/** A task's changed files for the connector: counts and paths, and the start of the diff (cut), never an answer button. */
export interface ConnectorReview {
  totalFiles: number;
  added: number;
  removed: number;
  files: Array<{ path: string; status: string; added: number; removed: number; binary: boolean }>;
  /** The diffs of the first files, cut to 6000 characters. */
  diff?: string;
  /** The owner's answer for this run, if any. */
  decision?: string;
}

/** An agent of the PC, and the task it works on now (with its last step) when it has one. */
export interface ConnectorAgent {
  kind: string;
  state: string;
  label?: string;
  task?: { taskId: string; title: string; steps?: number; estSteps?: number; now?: StepNote };
}

/** An approval card waiting on the PC (a chat's step), as the connector shows it: text fields short and scrubbed. */
export interface ConnectorApproval {
  conversationId: string;
  requestId: string;
  /** The chat's title. */
  title: string;
  /** The tool that asks (`run_command`, `edit_file`…). */
  tool: string;
  /** What will happen (a command or a diff), cut. */
  preview: string;
  /** Why it asks, in a sentence, cut. */
  reason: string;
  /** A sub-agent that asks. */
  who?: string;
  /** Whether "Allow for a while" applies to it. */
  forWhile?: boolean;
  /** True when only the user may allow it, in KesherAI (a dangerous command, screen control): Deny still works. */
  locked?: boolean;
  /** The one field `edit` may change before allowing it (control-edit.ts); none for a card without Edit. */
  editField?: string;
  /** When it asked (ISO time). */
  at?: string;
}

/** One category's time left as the connector carries it; the parts are absent from an older PC. */
export interface ConnectorCategoryEta {
  category: string;
  open: number;
  estMinutes: number;
  etaAt: number;
  /** Board tasks in the time (measured), and their minutes. */
  tasks?: number;
  taskMinutes?: number;
  /** Work-list items with no task, by size, and their minutes. */
  items?: { S: number; M: number; L: number };
  itemMinutes?: number;
  /** 90% of the time it is done within this; `variance` and `p90Sum` let a set be added up. */
  highMinutes?: number;
  variance?: number;
  p90Sum?: number;
  /** Waiting for the owner or a device: not in the time. */
  waiting?: number;
  /** The list's items replace the hand-written rough figure. */
  coversRough?: boolean;
}

/** The PC's plan for the owner's deadline, as data for the Claude app's card. No `at`: the words were not recognised. */
export interface ConnectorDeadlinePlan {
  at?: number;
  /** The ticked categories it was planned for (none: all of them). */
  categories: string[];
  summary: PlanText[];
  assumptions: PlanText[];
}

/** A received plan with bounded sentences, or undefined. */
function cleanDeadlinePlan(x: unknown): ConnectorDeadlinePlan | undefined {
  if (!x || typeof x !== "object") return undefined;
  const p = x as Record<string, unknown>;
  const lines = (v: unknown): PlanText[] =>
    (Array.isArray(v) ? v.slice(0, 40) : []).flatMap((t) => {
      const r = (t && typeof t === "object" ? t : {}) as Record<string, unknown>;
      const he = str(r.he, 800);
      const en = str(r.en, 800);
      return he && en ? [{ he, en }] : [];
    });
  const categories = (Array.isArray(p.categories) ? p.categories.slice(0, 30) : []).map((c) => str(c, 40)).filter(Boolean);
  return { ...optNum("at", p.at), categories, summary: lines(p.summary), assumptions: lines(p.assumptions) };
}

/** The numbers of a category's parts, nothing else. */
function categoryParts(r: Record<string, unknown>): Partial<ConnectorCategoryEta> {
  const n = (v: unknown): number | undefined => (typeof v === "number" && Number.isFinite(v) && v >= 0 ? v : undefined);
  const items = r.items && typeof r.items === "object" ? (r.items as Record<string, unknown>) : undefined;
  return {
    ...Object.fromEntries((["tasks", "taskMinutes", "itemMinutes", "highMinutes", "variance", "p90Sum", "waiting"] as const).flatMap((k) => (n(r[k]) !== undefined ? [[k, n(r[k])]] : []))),
    ...(items ? { items: { S: n(items.S) ?? 0, M: n(items.M) ?? 0, L: n(items.L) ?? 0 } } : {}),
    ...(r.coversRough === true ? { coversRough: true } : {}),
  };
}

/** The PC's answer (sealed to the hub). `ok: false` carries why in `text` (a short line). */
export interface ConnectorAnswer {
  queryId: string;
  ok: boolean;
  text?: string;
  tasks?: ConnectorTaskRow[];
  /** `tasks`: the time left per WORK_LIST category (open tasks, minutes, clock time). */
  categoryEta?: ConnectorCategoryEta[];
  /** `tasks` with a `deadline`: the plan for it. */
  deadlinePlan?: ConnectorDeadlinePlan;
  task?: ConnectorTaskDetail;
  quotas?: ProviderQuota[];
  agents?: ConnectorAgent[];
  /** `approvals`: what waits, and whether the PC lets the connector answer it (Settings › Use KesherAI from other apps). */
  approvals?: ConnectorApproval[];
  canAnswer?: boolean;
  /** `jobs`: the PC's ComfyUI jobs, newest first. */
  jobs?: ConnectorJob[];
  /** `batch-get`: one part of a copy's text (at most {@link BATCH_REMOTE.partBytes} bytes), its place and the number of parts. */
  doc?: string;
  part?: number;
  parts?: number;
  /** `update` / `update-act`: the PC's version and its update. */
  update?: ConnectorUpdate;
  /** `ask`: the quick answer, or why there is none. */
  ask?: ConnectorAskAnswer;
  /** When the PC built it (ms). */
  at: number;
}

const ID = /^[\w-]{1,64}$/;
/** A tool's name (letters, digits, underscore). */
const TOOL_NAME = /^[a-z][a-z0-9_]{0,59}$/;
/** A string, on one line (newlines, tabs and other control characters become spaces), cut to `max`. */
const str = (v: unknown, max: number): string => (typeof v === "string" ? v : "").replace(/[\p{Cc}]+/gu, " ").slice(0, max);
const num = (v: unknown): number | undefined => (typeof v === "number" && Number.isFinite(v) && v >= 0 ? Math.floor(v) : undefined);
const optStr = <K extends string>(k: K, v: unknown, max: number): Partial<Record<K, string>> => {
  const s = str(v, max).trim();
  return s ? ({ [k]: s } as Record<K, string>) : {};
};
const optNum = <K extends string>(k: K, v: unknown): Partial<Record<K, number>> => {
  const n = num(v);
  return n !== undefined ? ({ [k]: n } as Record<K, number>) : {};
};

/**
 * Checks a query (on the PC after opening it, and on the hub before sealing it).
 *
 * @param x - Untrusted input.
 * @returns The query, or null when its op, ids or fields are not allowed.
 */
export function parseConnectorQuery(x: unknown): ConnectorQuery | null {
  if (!x || typeof x !== "object") return null;
  const q = x as Record<string, unknown>;
  if (typeof q.queryId !== "string" || !ID.test(q.queryId) || !CONNECTOR_OPS.includes(q.op as ConnectorOp)) return null;
  const at = num(q.at);
  const base = { queryId: q.queryId, op: q.op as ConnectorOp, ...(at ? { at } : {}) };
  switch (base.op) {
    case "tasks": {
      const filter = (["open", "running", "ended", "all"] as const).find((f) => f === q.filter) ?? "all";
      const executor = typeof q.executor === "string" && /^[a-z][a-z-]{0,23}$/.test(q.executor) ? q.executor : undefined;
      // The tool says `kind`; a query that was parsed once already (the hub's, sealed to the PC) says `taskKind`.
      const taskKind = CONNECTOR_KINDS.find((k) => k === (q.taskKind ?? q.kind));
      // "other" is not a work-list category but is a row of the time left, so a ticked set may name it.
      const other = /(^|[\s,+])other($|[\s,+])/i.test(String(q.categories ?? ""));
      const categories = [...parseCategorySet(q.categories), ...(other ? ["other" as const] : [])];
      const deadline = str(q.deadline, 100).trim();
      const page = typeof q.page === "number" && Number.isInteger(q.page) && q.page > 1 && q.page <= 100 ? q.page : undefined;
      return { ...base, filter, ...(executor ? { executor } : {}), ...(taskKind ? { taskKind } : {}), ...(page ? { page } : {}), ...(categories.length ? { categories } : {}), ...(deadline ? { deadline } : {}) };
    }
    case "task":
      return typeof q.taskId === "string" && ID.test(q.taskId) ? { ...base, taskId: q.taskId } : null;
    case "quotas":
    case "agents":
    case "night":
      return base;
    case "add": {
      const title = str(q.title, 200).trim();
      // The goal keeps its lines (other control characters become spaces).
      const goal = (typeof q.goal === "string" ? q.goal : "").replace(/\p{Cc}/gu, (c) => (c === "\n" || c === "\t" ? c : " ")).slice(0, CONNECTOR_LIMITS.goalChars).trim();
      if (!title) return null;
      const urgent = q.urgent === true ? { urgent: true } : {};
      if (q.kind === "code") {
        // kesher_add_code: the extra fields are checked here, on the hub before sealing and on the PC after opening (a bad one refuses the query).
        if (codeArgsFault({ ...(q.paths !== undefined ? { paths: q.paths } : {}), ...(q.check !== undefined ? { check: q.check } : {}), ...(q.maxFiles !== undefined ? { max_files: q.maxFiles } : {}), ...(q.risk !== undefined ? { risk: q.risk } : {}) })) return null;
        const picked = CODE_EXECUTORS.find((e) => e === q.executor) ?? "auto";
        // `claude-code` is Claude Code's name in the connector; the inbox calls it `claude`.
        const codeExecutor = picked === "claude-code" ? "claude" : picked;
        const check = typeof q.check === "string" ? q.check.trim().slice(0, 300) : "";
        return { ...base, title, goal: goal || title, executor: codeExecutor, kind: "code" as const, ...(check ? { check } : {}), ...(Array.isArray(q.paths) && q.paths.length ? { paths: [...new Set(q.paths as string[])] } : {}), ...(typeof q.maxFiles === "number" ? { maxFiles: q.maxFiles } : {}), ...(q.risk ? { risk: q.risk as CodeRisk } : {}), ...urgent };
      }
      const found = CONNECTOR_EXECUTORS.find((e) => e === q.executor) ?? "auto";
      const executor = found === "claude-code" ? "claude" : found;
      return { ...base, title, goal: goal || title, executor, ...(q.kind === "design" ? { kind: "design" as const } : {}), ...urgent };
    }
    case "research": {
      // A topic for the research queue (Tasks › Research or Deep Research): the PC builds the prompt, Gemini runs it.
      const topic = str(q.title, 200).trim();
      const note = (typeof q.goal === "string" ? q.goal : "").replace(/\p{Cc}/gu, (c) => (c === "\n" || c === "\t" ? c : " ")).slice(0, 1500).trim();
      if (!topic) return null;
      return { ...base, title: topic, ...(note ? { goal: note } : {}), ...(q.deep === true ? { deep: true } : {}) };
    }
    case "research-move": {
      // kesher_research_move: an inbox task's id or a research prompt's number, and the mode (explicit, never guessed).
      if (typeof q.taskId !== "string" || !ID.test(q.taskId) || typeof q.deep !== "boolean") return null;
      return { ...base, taskId: q.taskId, deep: q.deep };
    }
    case "cancel": {
      if (typeof q.taskId !== "string" || !ID.test(q.taskId)) return null;
      return { ...base, taskId: q.taskId, ...(q.confirm === true ? { confirm: true } : {}) };
    }
    case "batch-items":
    case "batch-plan": {
      const r = parseBatchRequest({ scope: q.scope, category: q.category, kinds: q.kinds, ids: q.ids });
      return r.ok ? { ...base, ...(r.sel.scope ? { scope: r.sel.scope } : {}), ...(r.sel.category ? { category: r.sel.category } : {}), ...(r.sel.kinds ? { kinds: [...r.sel.kinds] } : {}), ...(r.sel.ids ? { ids: [...r.sel.ids] } : {}) } : null;
    }
    case "batch-get": {
      const r = parseBatchGet({ copy: q.copy, link: q.link, part: q.part });
      return r.ok ? { ...base, ...r.value } : null;
    }
    case "batch-claim":
    case "batch-done": {
      const r = parseBatchClaim({ ids: q.ids, ...(q.copy !== undefined ? { copy: q.copy } : {}), ...(q.by !== undefined ? { by: q.by } : {}), ...(base.op === "batch-claim" && q.plan !== undefined ? { plan: q.plan } : {}) });
      return r.ok ? { ...base, ids: r.value.ids, ...(r.value.copy ? { copy: r.value.copy } : {}), ...(r.value.by ? { by: r.value.by } : {}), ...(r.value.plan ? { plan: r.value.plan } : {}) } : null;
    }
    case "action": {
      if (typeof q.taskId !== "string" || !ID.test(q.taskId) || !CONNECTOR_ACTIONS.includes(q.action as ConnectorAction)) return null;
      const action = q.action as ConnectorAction;
      if (action === "done") {
        const note = cleanBuiltNote(q.note);
        return { ...base, taskId: q.taskId, action, ...(note ? { note } : {}) };
      }
      if (action === "model") return typeof q.model === "string" && CONNECTOR_MODEL.test(q.model) ? { ...base, taskId: q.taskId, action, model: q.model } : null;
      if (action !== "assign") return { ...base, taskId: q.taskId, action };
      const to = parseAssignTo(q.to);
      return to ? { ...base, taskId: q.taskId, action, to, ...(q.confirm === true ? { confirm: true } : {}) } : null;
    }
    case "approvals":
    case "jobs":
      return base;
    case "job-action": {
      if (typeof q.jobId !== "string" || !ID.test(q.jobId) || !CONNECTOR_JOB_ACTIONS.includes(q.jobAction as ConnectorJobAction)) return null;
      return { ...base, jobId: q.jobId, jobAction: q.jobAction as ConnectorJobAction };
    }
    case "tool-list": {
      const area = typeof q.area === "string" && /^[a-z0-9]{1,16}$/.test(q.area) ? q.area : undefined;
      const word = typeof q.word === "string" ? str(q.word, 60).trim() : "";
      const tool = typeof q.tool === "string" && TOOL_NAME.test(q.tool) ? q.tool : undefined;
      return { ...base, ...(area ? { area } : {}), ...(word ? { word } : {}), ...(tool ? { tool } : {}) };
    }
    case "tool-call": {
      if (typeof q.tool !== "string" || !TOOL_NAME.test(q.tool)) return null;
      const args = q.toolArgs ?? {};
      if (!args || typeof args !== "object" || Array.isArray(args)) return null;
      let size = 0;
      try {
        size = JSON.stringify(args).length;
      } catch {
        return null;
      }
      return size > 20_000 ? null : { ...base, tool: q.tool, toolArgs: args as Record<string, unknown> };
    }
    case "tool-job": {
      if (typeof q.jobId !== "string" || !ID.test(q.jobId)) return null;
      return { ...base, jobId: q.jobId, toolAction: q.toolAction === "cancel" ? "cancel" : "status" };
    }
    case "update":
      return base;
    case "ask": {
      // The prompt keeps its lines (other control characters become spaces); too long is refused, not cut.
      const keep = (v: unknown, max: number): string | null => (typeof v !== "string" ? "" : v.length > max ? null : v.replace(/\p{Cc}/gu, (c) => (c === "\n" || c === "\t" ? c : " ")).trim());
      const prompt = keep(q.prompt, CONNECTOR_LIMITS.askPromptChars);
      const system = keep(q.system, CONNECTOR_LIMITS.askSystemChars);
      if (!prompt || system === null) return null;
      const maxTokens = num(q.maxTokens);
      // No choice from the caller: the phone router (r-20261220-19); a bad name stays "auto"; an explicit choice wins.
      const prefer = q.prefer === undefined ? "phone" : typeof q.prefer === "string" && /^[a-z][a-z0-9-]{1,39}$/.test(q.prefer) ? q.prefer : "auto";
      const model = typeof q.model === "string" && /^[\w.:/@-]{1,120}$/.test(q.model) ? q.model : undefined;
      return { ...base, prompt, ...(system ? { system } : {}), ...(maxTokens ? { maxTokens: Math.min(maxTokens, CONNECTOR_LIMITS.askMaxTokens) } : {}), prefer, ...(model ? { model } : {}) };
    }
    case "quick-large": {
      const largeAction = q.largeAction === "on" || q.largeAction === "off" ? q.largeAction : "status";
      if (largeAction !== "on") return { ...base, largeAction };
      const until = typeof q.largeUntil === "string" && /^([01]?\d|2[0-3]):[0-5]\d$/.test(q.largeUntil.trim()) ? q.largeUntil.trim() : undefined;
      const hours = typeof q.largeHours === "number" && Number.isFinite(q.largeHours) && q.largeHours > 0 && q.largeHours <= QUICK_LARGE_MAX_HOURS ? q.largeHours : undefined;
      // On always says when it ends (Roee 14.12): exactly one of the two.
      if (!until === !hours) return null;
      return { ...base, largeAction, ...(until ? { largeUntil: until } : { largeHours: hours }) };
    }
    case "usage-stop": {
      const r = usageStopQuery(q);
      return "fault" in r ? null : { ...base, ...r };
    }
    case "update-act": {
      const updateAction = CONNECTOR_UPDATE_ACTIONS.find((u) => u === q.updateAction);
      return updateAction ? { ...base, updateAction, ...(q.confirm === true ? { confirm: true } : {}) } : null;
    }
    case "approve": {
      if (typeof q.conversationId !== "string" || !ID.test(q.conversationId) || typeof q.requestId !== "string" || !ID.test(q.requestId)) return null;
      if (q.decision === "edit") {
        if (typeof q.edited !== "string" || !q.edited.trim() || q.edited.length > CONNECTOR_LIMITS.editedChars) return null;
        return { ...base, conversationId: q.conversationId, requestId: q.requestId, decision: "edit", edited: q.edited };
      }
      if (q.decision !== "allow" && q.decision !== "deny") return null;
      const minutes = q.decision === "allow" ? num(q.forMinutes) : undefined;
      return { ...base, conversationId: q.conversationId, requestId: q.requestId, decision: q.decision, ...(minutes ? { forMinutes: Math.min(minutes, CONNECTOR_LIMITS.maxAllowMinutes) } : {}) };
    }
  }
}

/** A step note from untrusted input (tool and target short, one line). */
function cleanStep(x: unknown): StepNote | undefined {
  if (!x || typeof x !== "object") return undefined;
  const s = x as Record<string, unknown>;
  const tool = str(s.tool, 40).trim();
  if (!tool) return undefined;
  const f = s.fail && typeof s.fail === "object" ? (s.fail as Record<string, unknown>) : {};
  const fail = /^[a-z][a-z-]{0,39}$/.test(String(f.side)) && /^[a-z][a-z0-9-]{0,39}$/.test(String(f.code)) ? ({ side: f.side, code: f.code } as NonNullable<StepNote["fail"]>) : undefined;
  return { tool, ...optStr("target", s.target, 120), at: num(s.at) ?? 0, ...(s.error === true ? { error: true } : {}), ...optStr("reason", s.reason, 160), ...(fail ? { fail } : {}) };
}

/** A task's review from untrusted input: counts, paths and the diff (its lines kept), capped as the PC caps them. */
function cleanReview(x: unknown): ConnectorReview | undefined {
  if (!x || typeof x !== "object") return undefined;
  const r = x as Record<string, unknown>;
  const files = (Array.isArray(r.files) ? r.files.slice(0, 40) : []).flatMap((f) => {
    if (!f || typeof f !== "object") return [];
    const v = f as Record<string, unknown>;
    const path = str(v.path, 300);
    return path ? [{ path, status: str(v.status, 20), added: num(v.added) ?? 0, removed: num(v.removed) ?? 0, binary: v.binary === true }] : [];
  });
  const diff = typeof r.diff === "string" ? r.diff.replace(/\p{Cc}/gu, (c) => (c === "\n" || c === "\t" ? c : " ")).slice(0, 6000) : "";
  return { totalFiles: num(r.totalFiles) ?? files.length, added: num(r.added) ?? 0, removed: num(r.removed) ?? 0, files, ...(diff ? { diff } : {}), ...optStr("decision", r.decision, 40) };
}

/** A task row from untrusted input. */
function cleanRow(x: unknown): ConnectorTaskRow | undefined {
  if (!x || typeof x !== "object") return undefined;
  const r = x as Record<string, unknown>;
  if (typeof r.taskId !== "string" || !ID.test(r.taskId)) return undefined;
  const title = str(r.title, CONNECTOR_LIMITS.titleChars).trim() || r.taskId;
  const state = /^[a-z-]{1,16}$/.test(String(r.state)) ? String(r.state) : "waiting";
  const executor = /^[a-z][a-z-]{0,23}$/.test(String(r.executor)) ? String(r.executor) : "claude";
  const kind = CONNECTOR_KINDS.find((k) => k === r.kind);
  const attention = AGENT_STATES.find((a) => a === r.attention);
  const reason = ATTENTION_REASONS.find((a) => a === r.attentionReason);
  const overlaps = Array.isArray(r.overlaps) ? r.overlaps.filter((o): o is string => typeof o === "string" && ID.test(o)).slice(0, 5) : [];
  return { taskId: r.taskId, title, state, executor, ...(kind ? { kind } : {}), ...(attention ? { attention } : {}), ...(attention === "needs-you" && reason ? { attentionReason: reason } : {}), ...(overlaps.length ? { overlaps } : {}), ...optNum("queuePos", r.queuePos), ...optNum("steps", r.steps), ...optNum("estSteps", r.estSteps), ...optNum("estMinutes", r.estMinutes), ...optNum("etaAt", r.etaAt), ...optStr("model", r.model, 60), ...optNum("updatedAt", r.updatedAt) };
}

/** A model job from untrusted input (ids and words checked, texts one line and short, a file name without folders). */
function cleanJob(x: unknown): ConnectorJob[] {
  if (!x || typeof x !== "object") return [];
  const j = x as Record<string, unknown>;
  if (typeof j.jobId !== "string" || !ID.test(j.jobId)) return [];
  const kind = CONNECTOR_JOB_KINDS.find((k) => k === j.kind) ?? "other";
  const state = CONNECTOR_JOB_STATES.find((k) => k === j.state);
  if (!state) return [];
  const file = str(j.firstFile, 120).split(/[\\/]/).pop()?.trim() ?? "";
  return [{ jobId: j.jobId, kind, state, title: str(j.title, CONNECTOR_LIMITS.jobTitleChars).trim(), ...optNum("outputs", j.outputs), ...(file ? { firstFile: file } : {}), ...optStr("error", j.error, 160), ...(j.canRetry === true ? { canRetry: true } : {}) }];
}

const VERSION = /^\d{1,4}\.\d{1,4}\.\d{1,6}(?:[-+][\w.-]{1,40})?$/;

/**
 * An update's facts from untrusted input: versions in their usual shape, texts one line and short, lists capped.
 *
 * @param x - The PC's `update` field.
 * @returns The facts, or undefined when the installed version is missing or malformed.
 */
export function cleanConnectorUpdate(x: unknown): ConnectorUpdate | undefined {
  if (!x || typeof x !== "object") return undefined;
  const u = x as Record<string, unknown>;
  const installed = str(u.installed, 60).trim();
  if (!VERSION.test(installed)) return undefined;
  const ver = (k: "latest" | "building"): Partial<Record<"latest" | "building", string>> => {
    const v = str(u[k], 60).trim();
    return VERSION.test(v) ? { [k]: v } : {};
  };
  const L = CONNECTOR_UPDATE_LIMITS;
  const notes = Array.isArray(u.notes) ? u.notes.slice(0, L.notes).map((n) => str(n, L.noteChars).trim()).filter(Boolean) : [];
  const waits = Array.isArray(u.waits)
    ? u.waits.slice(0, L.waits).flatMap((w) => {
        if (!w || typeof w !== "object") return [];
        const r = w as Record<string, unknown>;
        const what = str(r.what, L.waitChars).trim();
        return what ? [{ what, why: str(r.why, L.waitChars).trim() }] : [];
      })
    : [];
  return {
    installed,
    source: u.source === "git" ? "git" : "package",
    ...ver("latest"),
    newer: u.newer === true,
    ...ver("building"),
    ...optNum("buildEstMinutes", u.buildEstMinutes),
    ...optNum("buildReadyAt", u.buildReadyAt),
    notes,
    installing: u.installing === true,
    ...optStr("step", u.step, 120),
    ...optStr("error", u.error, 240),
    ...(u.restartRequired === true ? { restartRequired: true } : {}),
    whenFree: u.whenFree === true,
    holding: Math.min(num(u.holding) ?? 0, 999),
    canForce: u.canForce === true,
    waits,
    ...optStr("checkError", u.checkError, 240),
  };
}

/**
 * An `ask` answer from untrusted input: the text keeps its lines (capped), the model one short line, the time a number.
 *
 * @param x - The PC's `ask` field.
 * @returns The answer, or undefined when it has neither text nor error.
 */
export function cleanAskAnswer(x: unknown): ConnectorAskAnswer | undefined {
  if (!x || typeof x !== "object") return undefined;
  const r = x as Record<string, unknown>;
  const ms = Math.min(num(r.ms) ?? 0, 600_000);
  if (typeof r.text === "string" && r.text.trim()) {
    const text = r.text.replace(/\p{Cc}/gu, (c) => (c === "\n" || c === "\t" ? c : " ")).slice(0, CONNECTOR_LIMITS.askAnswerChars);
    return { text, model: str(r.model, 120).trim() || "unknown", ms };
  }
  const error = str(r.error, 280).trim();
  return error ? { error, ms } : undefined;
}

/**
 * Checks an answer (on the hub after opening it): fields capped, unknown ones dropped.
 *
 * @param x - The decrypted JSON.
 * @returns The answer, or null when it has no query id.
 */
export function parseConnectorAnswer(x: unknown): ConnectorAnswer | null {
  if (!x || typeof x !== "object") return null;
  const a = x as Record<string, unknown>;
  if (typeof a.queryId !== "string" || !ID.test(a.queryId)) return null;
  const text = typeof a.text === "string" ? a.text.replace(/\p{Cc}/gu, (c) => (c === "\n" || c === "\t" ? c : " ")).slice(0, CONNECTOR_LIMITS.textChars).trim() : "";
  const out: ConnectorAnswer = { queryId: a.queryId, ok: a.ok === true, ...(text ? { text } : {}), at: num(a.at) ?? 0 };
  if (Array.isArray(a.tasks)) out.tasks = a.tasks.slice(0, CONNECTOR_LIMITS.tasks).map(cleanRow).filter((r): r is ConnectorTaskRow => !!r);
  if (a.task && typeof a.task === "object") {
    const t = a.task as Record<string, unknown>;
    const row = cleanRow({ ...t, title: str(t.title, 200) });
    if (row) {
      const steps = Array.isArray(t.stepLog) ? t.stepLog.slice(-CONNECTOR_LIMITS.steps).map(cleanStep).filter((s): s is StepNote => !!s) : [];
      const review = cleanReview(t.review);
      out.task = { ...row, title: str(t.title, 200).trim() || row.title, ...optStr("branch", t.branch, 200), ...optStr("result", t.result, 300), ...optStr("cause", t.cause, 160), ...optNum("startedAt", t.startedAt), ...optNum("endedAt", t.endedAt), ...optNum("tokens", t.tokens), ...optStr("lineReason", t.lineReason, 200), stepLog: steps, ...(review ? { review } : {}) };
    }
  }
  if (Array.isArray(a.quotas)) out.quotas = cleanProviderQuotas(a.quotas);
  if (Array.isArray(a.approvals)) {
    out.approvals = a.approvals.slice(0, CONNECTOR_LIMITS.approvals).flatMap((x): ConnectorApproval[] => {
      if (!x || typeof x !== "object") return [];
      const r = x as Record<string, unknown>;
      if (typeof r.conversationId !== "string" || !ID.test(r.conversationId) || typeof r.requestId !== "string" || !ID.test(r.requestId)) return [];
      // The preview keeps its lines (other control characters become spaces).
      const preview = (typeof r.preview === "string" ? r.preview : "").replace(/\p{Cc}/gu, (c) => (c === "\n" || c === "\t" ? c : " ")).slice(0, CONNECTOR_LIMITS.previewChars);
      return [{ conversationId: r.conversationId, requestId: r.requestId, title: str(r.title, CONNECTOR_LIMITS.titleChars).trim(), tool: str(r.tool, 60).trim() || "tool", preview, reason: str(r.reason, CONNECTOR_LIMITS.reasonChars).trim(), ...optStr("who", r.who, 80), ...(r.forWhile === true ? { forWhile: true } : {}), ...(r.locked === true ? { locked: true } : {}), ...optStr("editField", r.editField, 20), ...optStr("at", r.at, 40) }];
    });
  }
  if (typeof a.canAnswer === "boolean") out.canAnswer = a.canAnswer;
  if (Array.isArray(a.categoryEta)) {
    out.categoryEta = a.categoryEta.slice(0, 40).flatMap((c) => {
      if (!c || typeof c !== "object") return [];
      const r = c as Record<string, unknown>;
      const category = str(r.category, 40).trim();
      const open = num(r.open);
      const estMinutes = num(r.estMinutes);
      const etaAt = num(r.etaAt);
      return category && open !== undefined && estMinutes !== undefined && etaAt !== undefined ? [{ category, open, estMinutes, etaAt, ...categoryParts(r) }] : [];
    });
  }
  const deadlinePlan = cleanDeadlinePlan(a.deadlinePlan);
  if (deadlinePlan) out.deadlinePlan = deadlinePlan;
  const ask = cleanAskAnswer(a.ask);
  if (ask) out.ask = ask;
  const update = cleanConnectorUpdate(a.update);
  if (update) out.update = update;
  if (Array.isArray(a.jobs)) out.jobs = a.jobs.slice(0, CONNECTOR_LIMITS.jobs).flatMap(cleanJob);
  // A part of a batch copy keeps its lines; its size is checked in bytes on the PC, characters here are a backstop.
  if (typeof a.doc === "string") {
    out.doc = a.doc.replace(/[\p{Cc}]/gu, (c) => (c === "\n" || c === "\t" ? c : " ")).slice(0, BATCH_REMOTE.partBytes);
    const part = num(a.part);
    const parts = num(a.parts);
    if (part && parts && part <= parts && parts <= BATCH_REMOTE.maxParts) Object.assign(out, { part, parts });
  }
  if (Array.isArray(a.agents)) {
    out.agents = a.agents.slice(0, CONNECTOR_LIMITS.agents).flatMap((g): ConnectorAgent[] => {
      if (!g || typeof g !== "object") return [];
      const r = g as Record<string, unknown>;
      const kind = str(r.kind, 40);
      if (!/^[a-z0-9-]{1,40}$/.test(kind)) return [];
      const t = r.task && typeof r.task === "object" ? (r.task as Record<string, unknown>) : undefined;
      const task = t && typeof t.taskId === "string" && ID.test(t.taskId) ? { taskId: t.taskId, title: str(t.title, CONNECTOR_LIMITS.titleChars).trim() || t.taskId, ...optNum("steps", t.steps), ...optNum("estSteps", t.estSteps), ...(cleanStep(t.now) ? { now: cleanStep(t.now)! } : {}) } : undefined;
      return [{ kind, state: /^[a-z-]{1,12}$/.test(String(r.state)) ? String(r.state) : "off", ...optStr("label", r.label, 60), ...(task ? { task } : {}) }];
    });
  }
  return out;
}

/**
 * Makes an answer fit its envelope, cutting the least needed parts first: the diff, old steps, changed-file rows, list
 * rows beyond ten, the plan's assumptions, the category rows, then the rest of the lists, the plan and last the text.
 * What was left out is said at the end of `text`; the text that was there stays.
 *
 * @param a - The answer.
 * @param maxBytes - The most bytes of its JSON (UTF-8: Hebrew is two bytes a letter).
 * @returns A copy that is small enough.
 */
export function fitConnectorAnswer(a: ConnectorAnswer, maxBytes: number = CONNECTOR_LIMITS.answerBytes): ConnectorAnswer {
  const out = JSON.parse(JSON.stringify(a)) as ConnectorAnswer;
  const enc = new TextEncoder();
  // Room for the "left out" note added below.
  const over = () => enc.encode(JSON.stringify(out)).length > maxBytes - 300;
  const left = new Map<string, number>();
  const drop = (list: unknown[] | undefined, what: string, from: "start" | "end", keep = 0) => {
    while (over() && list && list.length > keep) {
      if (from === "start") list.shift();
      else list.pop();
      left.set(what, (left.get(what) ?? 0) + 1);
    }
  };
  const review = out.task?.review;
  while (over() && review?.diff) {
    if (review.diff.length > 400) review.diff = `${review.diff.slice(0, review.diff.length >> 1)}\n... [cut]`;
    else delete review.diff;
  }
  drop(out.task?.stepLog, "older step(s)", "start");
  drop(review?.files, "changed file(s)", "end");
  drop(out.tasks, "older task(s)", "start", 10);
  drop(out.deadlinePlan?.assumptions, "plan assumption(s)", "end");
  if (over() && out.categoryEta) {
    left.set("category row(s)", out.categoryEta.length);
    delete out.categoryEta;
  }
  drop(out.tasks, "older task(s)", "start");
  drop(out.jobs, "older job(s)", "end");
  // Approvals come oldest first: the oldest, which waited longest, stay.
  drop(out.approvals, "newer approval card(s)", "end");
  drop(out.quotas, "provider(s)", "end");
  drop(out.agents, "agent(s)", "end");
  if (over() && out.deadlinePlan) {
    left.set("deadline plan", 1);
    delete out.deadlinePlan;
  }
  while (over() && out.text && out.text.length > 200) out.text = `${out.text.slice(0, Math.floor(out.text.length * 0.75))} ... [cut]`;
  if (left.size) out.text = [out.text, `Too long for one answer, left out: ${[...left].map(([what, n]) => `${n} ${what}`).join(", ")}.`].filter(Boolean).join("\n");
  return out;
}

/** The hub's task states that count as "open", "running" and "ended" for {@link ConnectorFilter}. */
export const CONNECTOR_FILTER_STATES: Record<Exclude<ConnectorFilter, "all">, readonly string[]> = {
  open: ["waiting", "waiting-run", "deferred"],
  running: ["running"],
  ended: ["done", "partial", "failed"],
};

/**
 * Runs every text field of an answer through `fn` (ids, states and numbers are left alone): the PC hides its home
 * folder, user name and keys with it before sealing, and the hub runs its own scrub again before Claude sees it.
 *
 * @param a - The answer.
 * @param fn - The scrub, e.g. `(s) => redactLeaks(s).text`.
 * @returns A new answer with clean text.
 */
export function mapConnectorText(a: ConnectorAnswer, fn: (s: string) => string): ConnectorAnswer {
  const row = <T extends ConnectorTaskRow>(r: T): T => ({ ...r, title: fn(r.title), ...(r.model ? { model: fn(r.model) } : {}) });
  const step = (s: StepNote): StepNote => ({ ...s, tool: fn(s.tool), ...(s.target ? { target: fn(s.target) } : {}), ...(s.reason ? { reason: fn(s.reason) } : {}) });
  const review = (r: ConnectorReview): ConnectorReview => ({ ...r, files: r.files.map((f) => ({ ...f, path: fn(f.path) })), ...(r.diff ? { diff: fn(r.diff) } : {}) });
  return {
    ...a,
    ...(a.text ? { text: fn(a.text) } : {}),
    ...(a.doc !== undefined ? { doc: fn(a.doc) } : {}),
    ...(a.tasks ? { tasks: a.tasks.map(row) } : {}),
    ...(a.task
      ? { task: { ...row(a.task), ...(a.task.branch ? { branch: fn(a.task.branch) } : {}), ...(a.task.result ? { result: fn(a.task.result) } : {}), ...(a.task.cause ? { cause: fn(a.task.cause) } : {}), ...(a.task.lineReason ? { lineReason: fn(a.task.lineReason) } : {}), ...(a.task.review ? { review: review(a.task.review) } : {}), stepLog: a.task.stepLog.map(step) } }
      : {}),
    ...(a.quotas ? { quotas: a.quotas.map((q) => ({ ...q, name: fn(q.name), ...(q.model ? { model: fn(q.model) } : {}), ...(q.health ? { health: { ...q.health, model: fn(q.health.model) } } : {}), ...(q.movedTo ? { movedTo: q.movedTo.map((m) => ({ ...m, name: fn(m.name) })) } : {}) })) } : {}),
    ...(a.approvals ? { approvals: a.approvals.map((x) => ({ ...x, title: fn(x.title), tool: fn(x.tool), preview: fn(x.preview), reason: fn(x.reason), ...(x.who ? { who: fn(x.who) } : {}) })) } : {}),
    ...(a.jobs ? { jobs: a.jobs.map((j) => ({ ...j, title: fn(j.title), ...(j.firstFile ? { firstFile: fn(j.firstFile) } : {}), ...(j.error ? { error: fn(j.error) } : {}) })) } : {}),
    ...(a.deadlinePlan ? { deadlinePlan: { ...a.deadlinePlan, summary: a.deadlinePlan.summary.map((t) => ({ he: fn(t.he), en: fn(t.en) })), assumptions: a.deadlinePlan.assumptions.map((t) => ({ he: fn(t.he), en: fn(t.en) })) } } : {}),
    ...(a.ask ? { ask: "text" in a.ask ? { ...a.ask, text: fn(a.ask.text), model: fn(a.ask.model) } : { ...a.ask, error: fn(a.ask.error) } } : {}),
    ...(a.update
      ? { update: { ...a.update, notes: a.update.notes.map(fn), waits: a.update.waits.map((w) => ({ what: fn(w.what), why: fn(w.why) })), ...(a.update.step ? { step: fn(a.update.step) } : {}), ...(a.update.error ? { error: fn(a.update.error) } : {}), ...(a.update.checkError ? { checkError: fn(a.update.checkError) } : {}) } }
      : {}),
    ...(a.agents
      ? { agents: a.agents.map((g) => ({ ...g, ...(g.label ? { label: fn(g.label) } : {}), ...(g.task ? { task: { ...g.task, title: fn(g.task.title), ...(g.task.now ? { now: step(g.task.now) } : {}) } } : {}) })) }
      : {}),
  };
}

/**
 * Whether a query is fresh enough to act on (the PC's replay check beside its in-memory envelope-id memory).
 *
 * @param q - The query.
 * @param now - The PC's clock (ms).
 * @returns Undefined when fresh, or why not (a short line for the refused answer).
 */
export function connectorQueryStale(q: Pick<ConnectorQuery, "at">, now: number): string | undefined {
  if (!q.at) return "The hub sent no time with this request (an older hub); update the hub.";
  if (Math.abs(now - q.at) > CONNECTOR_LIMITS.maxSkewMs) return "This request is too old, or the PC's clock is off from the hub's by more than 5 minutes; check the PC's time.";
  return undefined;
}
