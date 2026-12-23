/**
 * Types for agent sessions — the engine behind every conversation.
 *
 * A plain chat is an agent session whose only tools are the media tools of
 * the active models (generate an image, …). A code session adds file and
 * terminal tools inside a workspace folder. Both stream the same
 * {@link AgentEvent}s, so one UI renders both.
 *
 * @packageDocumentation
 */

import type { ChecklistMark, SpecialistId } from "./engine-specialists.js";
import type { TodoItem } from "./todo-list.js";
import type { ControlEditField } from "./control-edit.js";

/** A media job's progress, as a tool reports it (ComfyUI's `/ws` messages, the built-in engine's console). */
export interface JobProgress {
  /** What it is doing: "queued", "loading", "sampling", "decoding", "saving"; free text from the engine otherwise. */
  phase?: string;
  /** Step x of `steps` (sampling). */
  step?: number;
  steps?: number;
  /** The newest preview frame, a small `data:image/jpeg` or `data:image/png` URL (at most about 200 KB). */
  preview?: string;
}

/** A line in both languages (the gate's status lines). */
export interface GateText {
  he: string;
  en: string;
}

/** The kinds of work a plan step does (gate/manifest.ts). */
export type GateStepKind = "chat" | "code" | "image" | "music" | "video" | "vision";

/** One step of a gate plan. */
export interface GatePlanStep {
  id: string;
  kind: GateStepKind;
  /** The model (manifest name) that runs it. */
  model: string;
  /** What the step makes, in the user's words. */
  input: string;
  /** Steps that must finish first. */
  dependsOn: string[];
  /** About how long it takes, load included (seconds). */
  estSec: number;
}

/** What a step left: an asset id or a short text. */
export interface GateStepResult {
  /** A reference the chat can show: an asset id (`a.…`), a file name, or empty. */
  ref: string;
  /** A short text (a code step's answer, a tool's output line). */
  text?: string;
}

/**
 * What the plan card offers while a heavy step cannot start (Roee 29.11 14:09): a smaller model of the same kind,
 * waiting until the PC is free (it starts by itself), or a scheduled time. `mode` is the choice in force.
 */
export interface GateBusyChoices {
  /** `hold`: no choice yet (nothing starts by itself); `wait`: starts when the PC is free; `scheduled`: at `at`, or when free (`afterFree`). */
  mode: "hold" | "wait" | "scheduled";
  /** The next smaller model of the step's kind that fits the free graphics memory now. */
  smaller?: string;
  /** Why there is no smaller model (shown on the disabled button). */
  smallerWhy?: GateText;
  /** Scheduled time (ms since 1970). */
  at?: number;
  /** Scheduled for "when the game / heavy app closes". */
  afterFree?: boolean;
  /** The PC is free now (a plan on hold says so; "wait" then starts at once). */
  free?: boolean;
  /** When this wait began (ms since 1970), for the live line. */
  since: number;
}

/** One change in a running plan (the `phase` names the event the plan card reacts to). */
export type GatePlanUpdate =
  | { phase: "start"; steps: GatePlanStep[] }
  | { phase: "loading"; stepId: string; model: string; loadSec?: number }
  | { phase: "running"; stepId: string; step: number; total: number }
  | { phase: "stepDone"; stepId: string; result: GateStepResult }
  | { phase: "failed"; stepId: string; error: string; willRetry: boolean }
  | { phase: "skipped"; stepId: string; why: "user" | "dependency" }
  | { phase: "paused"; stepId: string; reason: GateText; choices?: GateBusyChoices }
  /** The user picked a smaller model for a step. */
  | { phase: "model"; stepId: string; model: string; estSec: number }
  /** The user changed the order of the steps before the plan started (`order`: every step id). */
  | { phase: "reordered"; order: string[] }
  /** The chat model the plan unloaded to make room is loaded again after the plan. */
  | { phase: "reload"; model: string; state: "loading" | "ready" | "failed"; loadSec?: number }
  | { phase: "done"; status: "done" | "stopped" | "cancelled"; results: Record<string, GateStepResult> };

/** A tool call a model asked for. */
export interface ToolCall {
  /** Id from the model, echoed back with the result. */
  id: string;
  /** Tool name. */
  name: string;
  /** Parsed JSON arguments. */
  arguments: Record<string, unknown>;
}

/** One message in an agent conversation, in a provider-neutral shape. */
export interface AgentMessage {
  role: "system" | "user" | "assistant" | "tool";
  /** Text content. Empty for an assistant turn that only calls tools. */
  content: string;
  /** Tool calls made in an assistant turn. */
  toolCalls?: ToolCall[];
  /** For `tool` messages: which call this answers. */
  toolCallId?: string;
  /** For `tool` messages: the tool's name (Anthropic needs it). */
  toolName?: string;
  /** Pictures the model should see (e.g. a screenshot a tool took), base64. Only models with vision use them. */
  images?: Array<{ mimeType: string; data: string }>;
  /**
   * For a `tool` message the local model shortened (agent distill.ts): the full output, kept for `full_output`.
   * Never sent to a model.
   */
  original?: string;
}

/** A tool as offered to a model. */
export interface ToolSpec {
  /** `snake_case` name. */
  name: string;
  /** What the tool does and when to use it, written for a model. */
  description: string;
  /** JSON Schema for the arguments. */
  inputSchema: Record<string, unknown>;
  /** When true, the tool's schema is loaded on first call (for large catalogs). */
  defer_loading?: boolean;
}

/**
 * How much the agent may do without asking.
 *
 * - `ask`: reading is free; every file change and command needs approval.
 * - `auto-edit`: file changes inside the folder are approved automatically; commands still ask.
 * - `auto`: file changes and commands run automatically; dangerous commands still ask.
 */
/** `plan`: the agent only looks around and writes a plan for the user to approve; nothing is changed. */
export type PermissionMode = "plan" | "ask" | "auto-edit" | "auto";

/** How risky a tool is, which decides when it needs approval. */
export type ToolRisk = "safe" | "read" | "write" | "exec";

/** The user's answer to an approval request. `expired` = the session restarted before an answer. */
export type ApprovalDecision = "allow" | "always" | "deny" | "expired";

/** Lifecycle of an agent session. */
export type AgentStatus = "idle" | "running" | "waiting" | "error";

/** Fields every event has. */
interface EventBase {
  /** Position in the session, starting at 1. */
  seq: number;
  /** ISO time. */
  at: string;
}

/** One question in a card of questions (ask_user with `questions`). */
export interface AskItem {
  /** A short label (a few words), shown as a chip. */
  header?: string;
  question: string;
  /** 2–4 answers; the recommended one first. */
  options: Array<{ label: string; description?: string }>;
  /** She may pick several. */
  multiSelect?: boolean;
}

/**
 * A helper's job type (docs/RESEARCH_LOG.md, "Helper agents in the chat"): looks, researches, builds, uses the browser
 * and the computer for the user (`operate`, every changing action approved), or an outside agent.
 */
export type HelperKind = "lookup" | "research" | "build" | "operate" | "external";

/**
 * Approval card v2 for a browser or computer action (safety v2, Phase 4): where it acts, on what, a picture of the
 * target, why it is asked, and when an unanswered card counts as denied. The same card shows on the phone.
 */
export interface ControlCard {
  kind: "browser" | "computer";
  /** The site's host ("mail.example.com"), for browser actions. */
  site?: string;
  /** The app's process name and its window's title, for computer actions. */
  app?: string;
  window?: string;
  /** What it acts on, e.g. `button "Send"`. */
  target?: string;
  /** The tool's action, e.g. click, type, open (the card words it in the user's language). */
  verb: string;
  /** Asset id of a small picture of the target, cut from a screenshot. */
  crop?: string;
  /** Why it is asked: manual, sensitive, origin, js, always-ask, review. */
  why: string[];
  /** The sensitive list's reason (bank, payment, email, account, government, user). */
  sensitive?: string;
  /** When an unanswered card counts as denied (ISO time). */
  expiresAt: string;
  /** The field the card's "Edit" answer may change (control-edit.ts); absent when the action has no Edit. */
  editField?: ControlEditField;
  /** The target is a password, one-time code or payment-card field (secret-fields.ts): the tool refuses to type it. */
  secret?: "password" | "otp" | "card";
}

/** The sub-agent behind an approval request shown in its chat (the card and the notification name it). */
export interface HelperAsker {
  /** The helper run's id. */
  id: string;
  /** Its task in a few words. */
  title: string;
  kind: HelperKind;
  /** A named agent (a persona or an agent file), when one was used. */
  agent?: string;
}

/** Where a helper run is: queued, asking the user once (a cloud model and the project's files), working, or ended. */
export type HelperState = "waiting" | "asking" | "running" | "done" | "failed" | "stopped";

/** What one helper run used, summed over its model calls (its session's `usage` events). */
export interface HelperUsage {
  /** Prompt tokens, all calls together (`cached` of them came from the server's prompt cache). */
  input: number;
  output: number;
  cached: number;
  /** Model calls. */
  calls: number;
  /** Some counts were estimated from the text (the provider did not report them). */
  estimated: boolean;
}

/** One helper run, as the chat's helpers strip and its card show it (sent live in a `helpers` event, never saved). */
export interface HelperRunInfo {
  id: string;
  /** The `delegate` call that started it (its card in the thread); absent when the user started it. */
  callId?: string;
  kind: HelperKind;
  /** A named helper (a persona or an agent file), when one was used. */
  agent?: string;
  /** An engine specialist (engine-specialists.ts): the card shows its own name and icon. */
  specialist?: SpecialistId;
  /** A specialist's output checklist, from its report (✓ / ○ on the plan card). */
  checklist?: ChecklistMark[];
  /** The task in a few words. */
  title: string;
  /** The owner's own name and note for the run, and when set (agent-label.ts; kept by the PC, not in the run). */
  name?: string;
  note?: string;
  labelAt?: number;
  /** The model's short name, e.g. `Qwen3-4B`. */
  model: string;
  /** Why this model: "same as the chat", "ran on X, no swap", "fits beside the chat's model" (and in Hebrew). */
  modelNote?: string;
  modelNoteHe?: string;
  /** It runs on a cloud model. */
  cloud?: boolean;
  /** A cloud helper may read the project's files (the user said yes for this project). */
  cloudFiles?: boolean;
  state: HelperState;
  /** Why it waits (the queue and its limit), and the limit (how many at once). */
  waitReason?: string;
  waitLimit?: number;
  queuedAt: number;
  startedAt?: number;
  endedAt?: number;
  step: number;
  maxSteps: number;
  /** The last steps, in order (at most 30). */
  steps: string[];
  /** A build helper's one model swap: to its model, and back to the chat's after. */
  swap?: { from: string; to: string; phase: "loading" | "running" | "back" | "done"; sizeGiB?: number; backMs?: number };
  /** Its short report (the start of it when long; `cut` says so). */
  report?: string;
  cut?: boolean;
  /** The changes a build helper made in its own copy, as a diff (shortened). */
  diff?: string;
  /** The user's review of `diff` (diff-review.ts): per file path, per hunk index, kept or rejected. */
  review?: Record<string, Record<number, "accepted" | "rejected">>;
  /** It waits for the user's approval of one of its steps: the request in its chat (hub snapshots answer it there). */
  approval?: { requestId: string; chatId: string; tool: string };
  /** A build helper's last test run in its copy (the `run_tests` tool): passed or not, and the command. */
  tests?: { ok: boolean; command: string };
  error?: string;
  /** The chat goes on while it runs; its report reaches the chat's model at its next turn. */
  background: boolean;
  /**
   * An outside agent's message waits for "Run this in Antigravity?" (one ask per message, 30 minutes, answered on the
   * card, the phone or through the hub; `POST /api/task-inbox/run-answer`).
   */
  runAsk?: { requestId: string; until: number; left: number; text: string };
  /** Tokens it used so far (absent until its first model call; an outside agent reports none). */
  usage?: HelperUsage;
  /**
   * A restart (an update, the PC restarting) stopped it while it ran: `paused` until the app is ready again, then
   * `resumed` once it continues from its saved steps (helper-store.ts).
   */
  restart?: "paused" | "resumed";
  /** How many times it was continued with a follow-up after it ended ("Continue with…", or the lead's helper_continue). */
  continued?: number;
  /** It ended and kept its conversation, so it can be continued with a follow-up (same model, role and token totals). */
  canContinue?: boolean;
  /** One of a plan's sub-agents (the chat shows the plan's card instead of a card per sub-agent). */
  plan?: HelperPlanRef;
  /** The lead took it off its plan (stopped, shown struck through on the plan's card). */
  removed?: boolean;
}

/**
 * A job the lead split among two or more sub-agents (docs/RESEARCH_LOG.md, "Gap list: agents and chat-first", A15 and
 * A16): the chat's Plan card shows its goal and each sub-agent's task, role, model and state, live. Kept on each of
 * its runs (so it is saved and restored with them); a revision changes it on all of them.
 */
export interface HelperPlanRef {
  id: string;
  /** What the whole job is for, in the lead's words. */
  goal: string;
  /** `research`: a deep research, whose findings become a report document. */
  kind: "plan" | "research";
  /** A deep research's stage: sub-agents researching, the lead writing the report, done, or failed. */
  phase?: "researching" | "writing" | "done" | "failed";
  /** The report document (a deep research), opened in the side panel beside the chat. */
  doc?: { id: string; title: string; ver?: number };
  /** How many times the lead revised the plan (added or removed sub-agents, changed the goal). */
  rev?: number;
}

/** What a "Sign in needed" card says: the check, the site and the browser (KesherAI's pane or the user's Chrome). */
export interface SignInInfo {
  /** `login`: a password page; `code`: a one-time or two-step code; `captcha`: a robot check. */
  wall: "login" | "code" | "captcha";
  /** The site's host, e.g. `accounts.example.com`. */
  site: string;
  browser: "pane" | "chrome";
  /**
   * Take-over pause (r-20261201-215): the agent stopped before a sensitive step and waits for the user to do it
   * themselves: `login` a sign-in, `payment` a payment / checkout step, `submit` a form's final button, `human` the
   * person used the mouse or keyboard during the run (the agent yields). Absent for a plain sign-in wall.
   */
  takeover?: "login" | "payment" | "submit" | "human";
  /** The step waiting for the user, e.g. `button "Place order"` (take-over only). */
  step?: string;
  /** Take-over in a desktop app (computer control): the app's name; the card says "in {app}" instead of a browser. */
  app?: string;
  /** The number (1, 2, 3…) of the monitor the window is on, when the computer has several (take-over in an app). */
  monitor?: number;
}

/** Why the chat offers to answer through the free cloud: the local model gave no word for a while, ran out of memory, or is off. */
export type RerouteReason = "slow" | "oom" | "off";

/** Why the run guard (agent-watch.ts) thinks an agent may be stuck: a hard rule it reached, or the watchdog's verdict. */
export type RunGuardReason = "stall" | "repeat" | "budget" | "ceiling" | "stuck" | "off-task";

/**
 * Everything that happens in a session, in order. Clients replay the list
 * to draw the conversation and follow new events live over SSE.
 */
export type AgentEvent = EventBase &
  (
    /**
     * `steered`: sent while the agent worked and put into that turn at its next step (chat-queue.ts).
     * `bigFor`: sent again by "answer with the big model" for the gate's answer with this seq; the chat hides this
     * copy (the question already shows above) and, once the big answer lands, the quick answer it replaces.
     */
    | { type: "user"; text: string; steered?: boolean; bigFor?: number }
    | { type: "assistant_delta"; turn: number; text: string }
    | {
        type: "assistant";
        turn: number;
        text: string;
        /** The local model's reasoning trace, separate from the displayed answer. */
        reasoning?: string;
        /** The model's own words, when the model team's translator put them into the user's language. */
        original?: string;
        /** `gate`: the small model on the processor answered itself (the chat shows ⚡ and "answer with the big model"). */
        by?: "gate";
        /**
         * Whether this run recorded a verification check: `verified` (the last run_command exited 0), `failed` (it did not),
         * `unverified` (no command with a known exit code ran). Set on the final answer of a run that changed files.
         */
        verification?: "verified" | "failed" | "unverified";
        /** The last lines of the command that decided `verification`, trimmed. */
        verificationTail?: string;
      }
    /**
     * The gate's translation of the user's Hebrew message above it: what the big model got (code, paths and names kept
     * as written). The chat keeps showing the user's own words, with a "what the model got" toggle.
     */
    | { type: "gate_input"; text: string }
    /** A translated piece of the answer being written (the gate's live translator; the final `assistant` has it whole). */
    | { type: "translated_delta"; turn: number; text: string }
    /**
     * The gate's instant line (gate/chat-gate.ts): "got it — loading X (~N s)". Later events with the same `id` replace
     * the earlier one (the load's progress, then `ready` or `failed`).
     */
    | { type: "gate_ack"; id: string; line: GateText; state: "loading" | "reading" | "planning" | "ready" | "failed"; model?: string; /** Seconds the load (or, for "reading", the prompt's reading) takes, about. */ loadSec?: number; elapsedSec?: number }
    /** A multi-model plan's progress (gate/plan-runner.ts); `line` is the plain line shown until the plan cards exist. */
    | ({ type: "gate_plan"; planId: string; line: GateText } & GatePlanUpdate)
    | { type: "tool_call"; callId: string; name: string; input: Record<string, unknown> }
    /**
     * Live output of a tool that is still running (a build, a command), as it comes. Not saved: the
     * result has the output that matters. Clients show the last lines under the running step.
     */
    | { type: "tool_output"; callId: string; text: string }
    /**
     * A running media job's progress (not saved): a picture, video, song or 3D model from ComfyUI or the built-in
     * engine. The chat bubble shows the step, the newest preview frame and Cancel; the result comes as `tool_result`.
     */
    | { type: "tool_progress"; callId: string; progress: JobProgress }
    | {
        type: "approval_request";
        requestId: string;
        callId: string;
        name: string;
        input: Record<string, unknown>;
        /** What will happen: a diff for file changes, the command for commands. */
        preview: string;
        /** Why approval is needed, in one sentence. */
        reason: string;
        /** What the agent says it is doing and why (its own words), if it said. */
        purpose?: string;
        /** The folder the command runs in. */
        folder?: string;
        /** What "Always" covers for this tool: a web site (browser tools), so Always means "on this site". */
        scope?: string;
        /** A sub-agent of this chat asks (its own step, shown in the chat): its rules are kept apart from the chat's. */
        helper?: HelperAsker;
        /** The card offers no "Always" (a helper on a web site, while Settings → Browser keeps helpers asking each time). */
        noAlways?: boolean;
        /** A browser or computer action: approval card v2 (site or app, target, picture, why, time limit). */
        control?: ControlCard;
      }
    | {
        type: "approval_result";
        requestId: string;
        decision: ApprovalDecision;
        feedback?: string;
        /** The owner changed the action before allowing it (approval card v2's Edit): what changed, e.g. "url: https://…". */
        edited?: string;
      }
    /** Plan mode: the agent's plan, for the user to approve (then it runs) or change. */
    | { type: "plan"; callId: string; text: string }
    /** The chat's live task list, whole, after a `todo` call (todo-list.ts); the newest one is the list. */
    | { type: "todo"; callId: string; items: TodoItem[] }
    | {
        type: "question";
        questionId: string;
        question: string;
        options?: string[];
        /** Several questions in one card (up to 4), each with options that may carry a line of explanation. */
        items?: AskItem[];
        /**
         * `access`: the agent asks for a folder or file outside its own; the answer is a path, or empty to refuse.
         * `signin`: a browser step reached a sign-in, code or robot check; the user does it on the PC, then answers
         * `continue` (or `continue:auto` when KesherAI saw the page move on by itself) or `cancel`.
         */
        kind?: "access" | "signin";
        /** For `access`: the path the agent suggested. */
        path?: string;
        /** For `signin`: what kind of check, the site's host and which browser it is in. */
        signIn?: SignInInfo;
      }
    /**
     * Older messages (before index `upTo` of the model messages) were too long
     * for the model and are sent as this summary instead. Nothing is deleted.
     */
    | { type: "compacted"; upTo: number; summary: string; manual?: boolean }
    /** The message queue changed (not saved; the info that follows has the queue). */
    | { type: "queue" }
    /** The session may now read and change files under `path` (given by the user, or approved when the agent asked). */
    | { type: "access"; path: string }
    /** "Another answer": the answer to the user message `ofUser` (its seq) is written again; earlier ones stay, as versions. */
    | { type: "regenerated"; ofUser: number }
    | { type: "answer"; questionId: string; text: string }
    | {
        type: "tool_result";
        callId: string;
        name: string;
        ok: boolean;
        output: string;
        /** Unified diff for file changes. */
        diff?: string;
        /** Assets produced, e.g. generated images. */
        assetIds?: string[];
        /** Video assets produced (shown as players). */
        videoIds?: string[];
        /** Sound assets produced (music), shown as players. */
        audioIds?: string[];
        /** The English prompt actually sent to the image, video or sound model, shown under the result. */
        promptUsed?: string;
        /** Files made for the user, relative to the conversation's folder (e.g. a built .exe). */
        files?: string[];
        /** File cards `send_file` posted (see `FileCardInfo`). */
        cards?: import("./file-card.js").FileCardInfo[];
        /** An MCP App: the tool's own view (a `ui://` resource on that server), with the call's input and result. */
        app?: McpAppRef;
        /** Data for one of KesherAI's own chat surfaces (`kind` names it, e.g. `flight-prices`). */
        surface?: { kind: string; data: unknown };
      }
    | { type: "undo"; path: string; restored: "previous" | "deleted" }
    /** The chat's helper runs changed (not saved; `GET /api/conversations/:id/helpers` has them too). */
    | { type: "helpers"; runs: HelperRunInfo[] }
    /** A helper run ended: what it used, saved so the Usage page can count helpers apart from the chat's own model. */
    | ({ type: "helper_usage"; runId: string; kind: HelperKind; agent?: string; model: string; state: HelperState } & HelperUsage)
    /** After a run that changed files: what changed (paths as shown), with "Undo all" for the run. */
    | { type: "receipt"; run: string; files: Array<{ path: string; kind: "new" | "changed" | "deleted"; added: number; removed: number }> }
    /** A run's changes were undone. */
    | { type: "undo_run"; run: string; files: string[] }
    | { type: "status"; status: AgentStatus; message?: string }
    | { type: "note"; text: string }
    /**
     * The run guard (agent-watch.ts) thinks the turn may be stuck, in a user's own chat: the chat shows a line under the
     * live turn with "Hint" (a suggested message put into the composer) and "Stop". Never in what the model sees; at
     * most once per turn.
     */
    | { type: "run_guard"; reason: RunGuardReason }
    /**
     * The chat's local model is slow, out of memory or off, and a free cloud helper is ready (core reroute-offer.ts): the
     * chat shows "Main PC busy: answer through the free cloud?" with a one-tap button. Never in what the model sees;
     * at most once per turn. Nothing is sent to the cloud until the user taps.
     */
    | { type: "reroute_offer"; reason: RerouteReason }
    /**
     * "Auto" picked the model for the reply that follows (model-router.ts): its id, why (a strength id or `general`),
     * and with `loadSec` the big local model is being swapped for it (about that many seconds).
     */
    | { type: "routed"; modelId: string; why: string; loadSec?: number }
    /**
     * The user pinned (or unpinned) one tool result: a pinned result is always sent to the model in full, never
     * pruned to its summary line (packages/agent/src/budget.ts).
     */
    | { type: "tool_pin"; callId: string; pinned: boolean }
    /**
     * Long command output and the small local model (agent distill.ts): `distilled` (given in short), `passed` (asked,
     * but sent unchanged: no model or a low-quality answer, `why`), `restored` (the agent opened the original again).
     * `chars` is the original's length, `kept` what the model read.
     */
    | { type: "distill"; callId: string; step: "distilled" | "passed" | "restored"; tool: string; chars: number; kept: number; why?: string }
    /** A saved state of the project folder, taken before the next message (coding sessions). */
    | { type: "checkpoint"; id: string; files: number }
    | {
        /** What one model call cost, in tokens (reported by the provider, or `estimated` from the text). */
        type: "usage";
        modelId: string;
        role: "main" | TeamRole;
        input: number;
        output: number;
        estimated: boolean;
        /** The tools this call asked for (its action). */
        tools: string[];
        /** Main model: milliseconds until its first word (reading the prompt), and spent writing after it. */
        waitMs?: number;
        writeMs?: number;
        /**
         * Of `input`, the tokens the server read from its prompt cache (llama.cpp `timings.cache_n`, OpenAI
         * `cached_tokens`). Only when the provider reported it; older servers and clients leave it out.
         */
        cached?: number;
        /** `cached` / `input` (0 to 1, three digits): how much of the prompt the server did not have to read again. */
        cachedShare?: number;
        /** Of `input`, the tokens written to the prompt cache this call (Anthropic; billed a bit above plain input). */
        cacheWrite?: number;
        /**
         * Seconds the provider keeps this prompt's cache after the call, when it lets it run out on its own (a cloud
         * OpenAI-style server: 5 minutes). Unset for a local engine (no time limit) and for Anthropic, whose cache
         * KesherAI keeps warm itself (CacheKeeper). The chat warns before it runs out (task r-20261203-34).
         */
        cacheTtl?: number;
        /**
         * Tokens this call did not send because of the token budget (main model only): older tool results sent as
         * one summary line, and tool instructions over the per-turn cap. Estimated from the text.
         */
        pruned?: number;
        /**
         * Pictures this call carried (attached images, live scene view frames). The scene view's per-step budget is
         * one frame after the step, or a before + after pair when the user asks (S4); logged per call so the answer's
         * tokens line shows it.
         */
        images?: number;
        /**
         * Main model's own calls: the stable start of the request (system turn and tool list) in tokens, estimated;
         * the engine's prompt cache can always cover at least this much while it stays the same.
         */
        prefix?: number;
        /** Main model's own calls: the tokens the model can read (its context window as the chat uses it). */
        window?: number;
      }
    | {
        /** A teammate model's contribution: a plan before the work, or a review after it. */
        type: "teammate";
        role: TeamRole;
        modelId: string;
        text: string;
        /** For reviews: whether the reviewer accepted the answer. */
        approved?: boolean;
      }
  );

/** What a client needs to know about a session besides its events. */
export interface AgentSessionInfo {
  id: string;
  status: AgentStatus;
  /** When the status last changed (ms since 1970); a chat that waits for the user for hours does not block an update. */
  statusSince?: number;
  modelId: string;
  mode: PermissionMode;
  /** Absolute path of the folder the agent works in; absent for plain chats. */
  workspace?: string;
  /** Approval requests still waiting for an answer. */
  pendingApprovals: string[];
  /** Questions still waiting for an answer. */
  pendingQuestions: string[];
  /** Whether there is a file change that `undo` can revert. */
  canUndo: boolean;
  /** Folders or files outside the workspace this conversation was given access to. */
  grants: string[];
  /** Messages waiting their turn: sent one by one as soon as the agent is free. */
  queued: Array<{ id: string; text: string; steer?: boolean }>;
  /** Whether the queue waits (after Stop) until the user sends again. */
  queuePaused?: boolean;
  /** `false` when a running turn cannot be steered (an outside agent): steering messages wait in the queue instead. */
  canSteer?: false;
  /** Tokens the model can read (its context window as the session uses it), for the composer's context ring. */
  contextTokens?: number;
  /**
   * Tokens the token budget did not send, all main-model calls of this conversation together: older tool results
   * as summary lines, reads superseded by a later read, tools over the cap. Estimated from the text; only when any.
   */
  savedTokens?: number;
}

/**
 * A teammate's job in a multi-model chat. The main model does the work and
 * talks to the user; a `planner` writes a short plan before each request;
 * a `reviewer` checks the finished answer and sends it back with notes
 * (up to twice) until it is right.
 */
export type TeamRole = "planner" | "reviewer";

/** A model that helps the main one in a conversation. */
export interface Teammate {
  role: TeamRole;
  modelId: string;
}

/** A tool's own view (MCP Apps): which server and `ui://` resource, and what the view is given. */
export interface McpAppRef {
  /** The MCP server's id in KesherAI. */
  server: string;
  /** The view, e.g. `ui://weather/forecast`. */
  uri: string;
  /** The tool's input. */
  input: unknown;
  /** The tool's raw result (content and structuredContent). */
  result: unknown;
}
