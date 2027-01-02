import { EventEmitter } from "node:events";
import { createHash, randomUUID } from "node:crypto";
import { readFile, rm, writeFile } from "node:fs/promises";
import type {
  AgentEvent,
  RerouteReason,
  RunGuardReason,
  AskItem,
  AgentMessage,
  AgentSessionInfo,
  AgentStatus,
  HelperRunInfo,
  JobProgress,
  ApprovalDecision,
  PermissionMode,
  ToolCall,
  TeamRole,
  ToolSpec,
  QueuedMessage,
  SignInInfo,
} from "@kesher/shared";
import { applyTodo, latestTodo, LiveTranslation, planItems, takeSteers, todoOpenLine, todoProgress, todoReply } from "@kesher/shared";
import { dangerReason, decide, policyFileAsk } from "./permissions.js";
import { isOwnTempCleanup } from "./temp-cleanup.js";
import { TOOL_TAINT, UNTAINTED, join as joinTaint, taintAsk, taintRaisedBy, type Taint } from "./taint.js";
import type { Reviewer } from "./reviewer.js";
import { CHARS_PER_TOKEN, SUMMARY_PROMPT, cutPoint, shortenOldToolOutputs, sizeOf, transcript } from "./context.js";
import { DEDUPED_MARK, MASKED_MARK, projectProviderHistory } from "./projection.js";
import { SAY_ONLY_NUDGE, cleanSaid, SAY_FIRST_STEPS_NUDGE, STEPS_NOTE, TURN_SHAPE_PROMPT, asksManySteps, finishFollowUp, needsSayFirst, shapeFollowUp, silentToolStart } from "./turn-shape.js";
import { DISTILLED_MARK, RESTORE_TOOL, distillOutput, openOriginal, type DistillAsk } from "./distill.js";
import { DEFAULT_TOOL_CAP, OPEN_CHARS, PRUNED_MARK, SUPERSEDED_MARK, TOOL_OUTPUT_TOOL, capTools, isTurnStart, openToolOutput, pinnedBefore, pinnedOutputs, pruneToolOutputs } from "./budget.js";
import { uniqueCallIds } from "./call-ids.js";
import { ASK_USER_TOOL, TODO_TOOL, offersTodo, todoSpec, makeDiff, undoHunk, PRESENT_PLAN_TOOL, REQUEST_ACCESS_TOOL, askUserSpec, presentPlanSpec, requestAccessSpec, truncate, type AgentTool, type GateResult, type ToolContext } from "./tools.js";

import { splitPrompt } from "./prompt.js";
import type { TurnDelegate } from "./delegated-turn.js";
import { PrefixWatch, prefixTokens } from "./prefix-watch.js";

/** Around the chat's own part of the prompt when it rides in front of the first user message (see stabilize). */
const CHAT_CONTEXT_OPEN = "[Instructions and context for this chat]";
const CHAT_CONTEXT_CLOSE = "[End of the instructions and context]";
/** The block above may be in another language than the message after it (memory, a Hebrew UI note); local models
 * then answered in the block's language (chat check english-reply). The last line inside the block says which wins. */
const CHAT_CONTEXT_LANGUAGE = "Reply in the language of the user's message that comes after this block, not in the language of this block.";

/**
 * The language line at the end of the chat-context block. A generic rule alone was not enough for a 27B local model
 * (chat check english-reply still answered in Hebrew 1 run in 3 when the block held Hebrew), so when the message's
 * letters clearly show its language the line names it.
 *
 * @param message - The user's message that follows the block.
 */
export function chatContextLanguage(message: string): string {
  // Code, file names and web addresses are not the user's language: a Hebrew request in a code session is full of
  // them (`src/app.ts`, "תתקן את handleClick"), and counting them hid that the request was Hebrew.
  message = withoutNotes(message)
    .replace(/```[\s\S]*?```/g, " ")
    .replace(/`[^`\n]*`/g, " ")
    .replace(/https?:\/\/\S+/g, " ")
    .replace(/[\w.-]*[\\/][\w./\\-]*/g, " ")
    .replace(/\b\w*[a-z][A-Z_]\w*\b/g, " ");
  const hebrew = (message.match(/[\u0590-\u05FF]/g) ?? []).length;
  const latin = (message.match(/[A-Za-z]/g) ?? []).length;
  const named = hebrew === 0 && latin >= 8 ? "English" : hebrew >= 4 && latin <= hebrew ? "Hebrew" : "";
  if (named === "Hebrew") return `${CHAT_CONTEXT_LANGUAGE} The user's message below is in Hebrew: reply in Hebrew. Code, file names, commands and tool arguments stay as they are (English); only your explanations are in Hebrew.`;
  return named ? `${CHAT_CONTEXT_LANGUAGE} The user's message below is in ${named}: reply in ${named}.` : CHAT_CONTEXT_LANGUAGE;
}

/** The date line ({@link todayLine}) at the start of a user turn as the model reads it (see {@link dateFirst}). */
const LEADING_DATE = /^\[KesherAI\] Now: [^\n]*\n\n/;

/**
 * A user turn without KesherAI's own one-line notes after it (today's date, the language reminder, the steps note):
 * their English letters must not count as the user's language.
 *
 * @param text - A user message as the model reads it.
 */
export function withoutNotes(text: string): string {
  return text.replace(LEADING_DATE, "").replace(/\n\n\[KesherAI\][^\n]*(?=\n\n|$)/g, "");
}

/**
 * A user turn as the model reads it: the date line moved from the end of the stored message to its start, so the
 * turn ends with the user's words or KesherAI's instruction for them (the steps note, the router's note). The same
 * stored message always gives the same text, so the prompt cache keeps it from step to step.
 *
 * @param content - A stored user message.
 * @returns The text to send, unchanged when it has no date line.
 */
export function dateFirst(content: string): string {
  const m = /\n\n(\[KesherAI\] Now: [^\n]*)(?=\n\n|$)/.exec(content);
  return m ? `${m[1]}\n\n${content.slice(0, m.index)}${content.slice(m.index + m[0].length)}` : content;
}

/** Added to the system prompt in plan mode. */
/** What plan mode adds to the instructions. */
export const PLAN_NOTE =
  "PLAN MODE is on. Do not change anything: no file edits, no commands that change things (those tools are refused). Look around with the read-only tools (list, read and search files) until you understand what is needed, ask the user with ask_user if a choice is theirs, then call present_plan with a clear, numbered plan. After that, stop and wait.";
import { stat } from "node:fs/promises";
import { isAbsolute, relative, resolve as resolvePath, sep } from "node:path";
import { displayPath, resolveForTool } from "./workspace.js";
import { OUTLINE_MIN_LINES, ReadMemo, fileOutline, wholeLongDocNote } from "./read-memo.js";
import { SearchMemo } from "./search-memo.js";
import { shareText } from "./shared-text.js";
import { PathRules } from "./path-rules.js";
import { neutralizeLinks } from "./answer-links.js";

/**
 * Tool specs sorted by name (a copy), so the tool list sent to the model does not depend on the order tools were
 * registered in and the prompt's start stays the same between turns (the engine's prompt cache).
 *
 * @param specs - The tool specs.
 * @returns A new array, sorted by `name`.
 */
export function sortSpecs(specs: readonly ToolSpec[]): ToolSpec[] {
  return [...specs].sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
}

/** One model turn: give it the conversation and tools, get text and tool calls back. */
export type ModelTurn = (
  request: { messages: AgentMessage[]; tools: ToolSpec[]; /** The longest answer to ask for, thinking included (unset: the model's own limit). */ maxTokens?: number , /** A retry after broken JSON: a local llama.cpp server is held to this schema for the named tool's arguments and answers with that one call; others ignore it. */ jsonSchema?: { name: string; schema: Record<string, unknown> }; /** llama.cpp: the most tokens it may think before answering. */ thinkingBudget?: number; /** The caller's own sampling temperature (wins over presets). */ temperature?: number },
  signal: AbortSignal,
  onText: (delta: string) => void,
) => Promise<{ text: string; toolCalls: ToolCall[]; usage?: { inputTokens?: number; outputTokens?: number; cachedTokens?: number; cacheWriteTokens?: number; cacheTtlMs?: number }; truncated?: boolean }>;

/**
 * A local server (llama.cpp) refusing the model's whole answer because a tool call in it was not in the model's own
 * format ("The model produced output that does not match the expected peg-native format"; seen after
 * many web searches in one chat). Asking again usually works.
 */
const BROKEN_FORMAT = /does not match the expected [\w-]+ format|failed to parse (?:the )?(?:tool call|model output)/i;
const CUT_OFF_NUDGE = "[KesherAI] You ran out of room while thinking. Do not think any more: answer briefly now, or make the next tool call with short arguments.";
/** The provider's error for a step that was cut off while still thinking (THINKING_BUDGET_MESSAGE in @kesher/providers). */
const CUT_WHILE_THINKING = /used all its tokens thinking/;

/** A helper model, already resolved to something the session can call. */
export interface TeamMember {
  role: TeamRole;
  modelId: string;
  model: ModelTurn;
}

const PLANNER_PROMPT =
  "You are the planner in a team of AI models. Another model (the worker) will do the task with tools (files, commands, building programs, images, web). Write a short numbered plan (at most 7 steps) for the worker: what to do, in what order, what to check. Mention the pitfalls. Do not do the task yourself and do not write the final answer. Reply in the user's language.";
const REVIEWER_PROMPT =
  "You are the reviewer in a team of AI models. Another model (the worker) did the user's request; you see the request, what it did and its answer. Check that the answer is correct, complete, and actually does what was asked (files really made, programs really built, no instructions left for the user to do by hand). If it is good, reply with the single word APPROVED on the first line, optionally followed by one sentence. Otherwise reply with a short list of concrete problems and how to fix them. Reply in the user's language.";

/** Everything needed to start (or resume) a session. */
/**
 * What an outside coding agent (one that runs its own tools, e.g. Antigravity CLI over ACP) gets to show its
 * turn in the conversation: streamed text, its tool steps, its plan, and approval questions that become
 * KesherAI's own approval cards (so the notifications page and the phone can answer them too).
 */
export interface ExternalIO {
  /** More of the answer. */
  text: (delta: string) => void;
  /** A tool step started or changed. A finished step (`ok` set) shows its output and diff. */
  tool: (step: { id: string; name: string; input?: Record<string, unknown>; ok?: boolean; output?: string; diff?: string }) => void;
  /** The agent's plan, the whole of it each time (the chat's task list card shows it, as the `todo` tool's list). */
  plan: (entries: Array<{ content: string; status: string }>) => void;
  /** Asks the user; resolves with their answer. */
  approve: (req: { callId: string; name: string; preview: string; reason: string }) => Promise<"allow" | "always" | "deny">;
}

/** An outside agent that answers a message by itself (see {@link ExternalIO}). */
export interface ExternalAgent {
  turn: (text: string, io: ExternalIO, signal: AbortSignal) => Promise<void>;
}

/** Tools that only look (no change, no command, no approval): one step with several of them runs side by side. */
export const READ_ONLY_TOOLS: ReadonlySet<string> = new Set(["read_file", "list_files", "search", "code_map", "find_symbol", "find_assets", "web_search", "web_fetch", "search_chats", "recent_chats", "read_chat"]);

/** What plugin hooks can do in a session (see {@link AgentSession.setHooks}). Handlers never throw. */
export interface SessionHooks {
  /** The user sent a message: may refuse it (`block` is shown as a note) or add `context` for the model. */
  userPrompt?(text: string): Promise<{ block?: string; context?: string } | undefined>;
  /**
   * A tool is about to run: returns why it is refused (a string), a new input for it (`input`, with the plugin that
   * changed it in `by`; the call is checked again with it), or undefined to let it run as it is.
   */
  preTool?(call: { name: string; input: Record<string, unknown> }): Promise<string | { input: Record<string, unknown>; by: string } | undefined>;
  /** A tool ran. A string is a hook's feedback for the model (Claude Code's PostToolUse `decision: "block"`): it is added to the tool's result; the tool is not undone. */
  postTool?(call: { name: string; input: Record<string, unknown> }, result: { ok: boolean; output: string }): Promise<string | void>;
  /**
   * The agent finished answering. A string is a hook's reason to go on working (Claude Code's Stop `decision: "block"`):
   * the agent gets it and continues. `active` is true when the agent already continued once because of a Stop hook, so a
   * hook can end the loop (at most two continues per message).
   */
  stop?(active: boolean): Promise<string | void>;
  /** The agent waits for the user (an approval card). Only tells the plugin; it cannot answer or refuse. */
  notification?(n: { message: string; kind: "permission_prompt" }): Promise<void>;
  /** The earlier part of the chat is about to be summarised (`auto` when the context is full, `manual` for "/compact"). It cannot refuse. */
  preCompact?(trigger: "auto" | "manual"): Promise<void>;
}

/** How a session is set up. */
export interface AgentSessionOptions {
  id: string;
  /** What the session of this chat that was let go from memory handed over ({@link AgentSession.carry}). */
  carried?: SessionCarry;
  /** How many read-only tool calls of one model step may run at once (3 on a computer without a graphics card, else 6). Default 3. */
  parallelReads?: () => number;
  /** Gets one line per finished turn: steps, tool calls, parallel steps, seconds (to compare before and after). */
  debug?: (line: string) => void;
  /** Gets a warning line for the log (always shown, unlike `debug`): e.g. the stable prefix changed between turns. */
  warn?: (line: string) => void;
  /**
   * The model team's language layer (core answer-language.ts): the final answer in the user's language when the model
   * answered in another one or mixed alphabets. Undefined leaves the answer as it is.
   */
  polishAnswer?: (answer: string, userText: string, signal: AbortSignal) => Promise<string | undefined>;
  /**
   * "Keep answers short like Claude" (turn-shape.ts): read on each final answer. Returns the length threshold in lines
   * when the check applies (the setting is on and the model is local), undefined otherwise. The check costs no model
   * call; a rewrite is asked for at most once per message.
   */
  shortAnswers?: () => { maxLines: number } | undefined;
  /**
   * A chat for deliverables (not a code chat): a file made for the request is posted with send_file, and the model is
   * asked once when it forgot (turn-shape.ts `forgotSendFile`). Read on each final answer; unset = off.
   */
  sendMadeFiles?: () => boolean;
  /** Whether a stored file exists, so a link to a made-up file id is taken out of the answer (answer-links.ts). */
  assetExists?: (id: string) => boolean | Promise<boolean>;
  /**
   * The provider projection (projection.ts): deduplicate repeated tool calls, mask observations outside the
   * newest ten at the task boundary, and keep Haiku 5.5 under 90K tokens. Read before each model call;
   * unset = off. Lossless for tool results: every masked or deduplicated one is opened again with `tool_output`.
   */
  observationMasking?: () => boolean;
  /**
   * Query-aware compression of long command output (distill.ts): the small local model and the threshold, read for
   * each tool result; undefined = off (the default until the measure shows no harm).
   */
  distill?: () => { ask: DistillAsk; minChars?: number } | undefined;
  modelId: string;
  model: ModelTurn;
  /** Set for a conversation run by an outside agent: `model` and the tools are then not used. */
  external?: ExternalAgent;
  mode: PermissionMode;
  /** Absolute folder for file and terminal tools. */
  workspace?: string;
  /** Tools besides `ask_user`, which every session has. */
  tools: AgentTool[];
  /** System prompt, rebuilt by the caller for every session. */
  systemPrompt: string;
  /** Stop after this many model turns per user message (default 60). */
  maxSteps?: number;
  /**
   * The last of `maxSteps` gets no tools and a note to write the report (OpenCode's `steps`): helpers on small
   * models loop otherwise, and end with nothing to hand back.
   */
  finalStepReport?: boolean;
  /** Where a turn's loop may run instead of here (delegated-turn.ts), read for each turn; unset or undefined: here. */
  delegate?: () => TurnDelegate | undefined;
  /** Saved conversation to resume. */
  messages?: AgentMessage[];
  events?: AgentEvent[];
  /** Called after every event worth saving. */
  onChange?(session: AgentSession): void;
  /**
   * Permanent approvals the user gave (for this conversation, this model, or
   * everywhere). Called before asking; return true to run without asking.
   * Dangerous commands still always ask.
   */
  /**
   * Whether a saved rule allows this tool (for a command: its text, matched against command rules; `input`: the
   * call's arguments, for rules kept for one folder, site or app).
   */
  isAlwaysAllowed?(tool: string, modelId: string, command?: string, scope?: string, input?: Record<string, unknown>): boolean;
  /**
   * Smart auto approvals (F10): in "auto-edit", a command that would ask goes to this reviewer first; read on each
   * call, so turning it on or off applies at once. Undefined: the person is asked, as before.
   */
  reviewer?: () => Reviewer | undefined;
  /** "Always" given for a scope (a web site): the app keeps it (Settings lists it and can take it back). */
  onAlwaysScope?(scope: string): void;
  /** A helper's session: its name, for tools that decide by who asks (browser and computer gates). */
  helperName?: string;
  /** Environment variables for the session's commands (read on each command). */
  env?(): Record<string, string>;
  /** The chat's web search settings (read on each tool call). */
  web?(): import("@kesher/shared").WebPrefs | undefined;
  /** The chat's computer choice for heavy work (`Conversation.runOn`), read at each tool call; absent = auto. */
  runOn?(): string | undefined;
  /** The default noise filter of command output (Settings › Models › model team), read on each tool call; absent = light. */
  outputFilter?(): import("./output-filter.js").OutputFilterLevel | undefined;
  /**
   * Taint guard (r-20261205-142): when true, a session that has read content a third party wrote (web, mail, files from
   * outside the project) asks before a command, a write outside the project, or sending data out. Unset or false: off
   * (the existing approvals only). It only adds questions, never removes one.
   */
  taintGuard?(): boolean | undefined;
  /** Opens a page through Tor (read on each tool call; absent when Tor is off for this chat). */
  viaTor?(): ((url: string, signal: AbortSignal) => Promise<{ url: string; status: number; type: string; body: string }>) | undefined;
  /** How many tokens the model can read (default 12 000, which fits a 16k-context local model). */
  contextTokens?: number;
  /** The clock for the "today is" line each user message carries (tests set it; default the computer's). */
  now?: () => Date;
  /** The user's time zone (IANA name) for that line; default the computer's own. */
  timeZone?: string;
  /** Models that plan before and review after the main one (multi-model chat). Read on every request. */
  team?: () => TeamMember[];
  /**
   * Tool search (for small local models with many tools): only these tools are
   * sent in full; the others are listed by name in `find_tools`, which loads
   * them when the model needs them. Read on every request; empty = off.
   */
  toolSearch?: () => readonly string[] | undefined;
  /**
   * Keep the start of every request the same across chats (local engines' prompt cache): the system turn holds only
   * the fixed part of the prompt, the chat's own part (folders, notes, memory, persona, summary) goes in front of the
   * first user message, and the tools that are always sent come before the ones this message loaded. Read on every
   * request; unset = off (a cloud model keeps its system prompt whole).
   */
  stablePrefix?: () => boolean;
  /**
   * With tool search: the most tools sent in full per turn (default 24); the rest are listed in `more_tools`. Read on
   * every request. See capTools in budget.ts.
   */
  toolCap?: () => number | undefined;
  /**
   * Routing by meaning: before the model answers a message, the tools it points at (by Hebrew and English words, or a
   * tiny model call) are loaded, and `note` (e.g. "an image model is not installed") goes to the model with it.
   * Read once per message; a failure or no answer leaves the message as it was.
   */
  route?: (text: string, signal: AbortSignal) => Promise<{ tools: readonly string[]; note?: string; /** Tools held back for this message (a pure create request needs no web search). */ hide?: readonly string[]; /** A smaller model for a simple turn (see SMALL_TURN_CHARS). */ small?: { modelId: string; model: ModelTurn }; /** The gate (core gate/chat-gate.ts): its small model answers this message itself, with only these (light) tools; the main model takes over when it fails. */ gate?: GateTurn; /** Puts the answer into the user's language sentence by sentence while it is written (the gate's live translator). */ translate?: (sentence: string, signal: AbortSignal) => Promise<string>; /** The gate's English for the user's Hebrew message: the model gets it in place of the message (the chat keeps the user's words; a `gate_input` event keeps what was sent). */ input?: string } | undefined>;
  /**
   * Keeps each run's files from before it (for "Undo all" on its receipt, after a restart too). Without it they are
   * kept in memory only.
   */
  undoStore?: UndoStore;
  /** Puts a run's files back in place of the session, when it can; it must write the same records as {@link undoStore}. */
  runUndo?: RunUndoer;
}

/** What a run's undo asks for: full paths (all of the run's, or one), and for one change of one file its number. */
export interface RunUndo {
  paths: string[];
  force: boolean;
  hunk?: number;
}

/** What the undo elsewhere did. */
export interface RunUndone {
  /** Full paths changed since the run; without `force`, nothing was touched. */
  conflicts: string[];
  /** After one change: the file's fingerprint now, absent when it is as it was before the run. */
  after?: string;
}

/** Puts a run's files back and rewrites its record. */
export interface RunUndoer {
  /**
   * @param kept - The run's record as the session holds it.
   * @returns What was done; undefined when the session must do it itself (nothing was written).
   * @throws Error when it failed, or it is not known whether it was done.
   */
  undo(run: string, kept: RunFiles, what: RunUndo): Promise<RunUndone | undefined>;
}

/** A run's files as they were before it, and a fingerprint of each as the run left it. */
export interface RunFiles {
  files: Array<{ path: string; before: string | null; after: string }>;
}

/** Where the files a run changed are kept (by run id). */
export interface UndoStore {
  save(run: string, files: RunFiles): Promise<void>;
  load(run: string): Promise<RunFiles | undefined>;
  remove(run: string): Promise<void>;
}

/** Words in many tools' names: they do not point at one tool (loadToolsFor). */
const COMMON_TOOL_WORDS = new Set(["make", "get", "set", "list", "read", "write", "edit", "find", "open", "run", "use", "add", "file", "files", "the", "new", "change", "graph", "graphs", "status", "tool", "tools", "web", "search", "fetch", "computer", "app", "unity", "unreal", "project", "code", "check"]);

/** A content fingerprint ("none" for no file). */
const print = (text: string | null): string => (text === null ? "none" : createHash("sha1").update(text).digest("hex"));

/** Lines added and removed between two texts (each line counted as many times as it appears). */
export function lineDelta(before: string, after: string): { added: number; removed: number } {
  const count = new Map<string, number>();
  // A last line break ends the last line; it does not start one more.
  const lines = (t: string) => (t ? t.replace(/\r?\n$/, "").split(/\r?\n/) : []);
  const a = lines(before);
  const b = lines(after);
  for (const l of a) count.set(l, (count.get(l) ?? 0) + 1);
  let added = 0;
  for (const l of b) {
    const n = count.get(l) ?? 0;
    if (n > 0) count.set(l, n - 1);
    else added++;
  }
  let removed = 0;
  for (const n of count.values()) removed += n;
  return { added, removed };
}

/** Opens an older tool output that is sent as a summary line (budget.ts). */
const toolOutputSpec: ToolSpec = {
  name: TOOL_OUTPUT_TOOL,
  description: `Opens the full output of an earlier tool call that is shown to you as a "${PRUNED_MARK} <id>]", "${MASKED_MARK} …]" or "${DEDUPED_MARK} …]" line. Use it only when you need that output's details again; at most ${OPEN_CHARS} characters at a time.`,
  inputSchema: { type: "object", properties: { id: { type: "string", description: "The id from the line." }, from: { type: "number", description: "The first character, for the rest of a long output (default 0)." } }, required: ["id"] },
};

/** Gives back a distilled output's exact original (distill.ts). */
const restoreSpec: ToolSpec = {
  name: RESTORE_TOOL,
  description: `Gives back the exact original of a tool output shown to you as a "${DISTILLED_MARK} <id>: …]" line (it was shortened by a local model). Use it when the short version lacks a detail you need: grep for lines, tail_lines for the end, or from for the next part; at most ${OPEN_CHARS} characters at a time.`,
  inputSchema: { type: "object", properties: { id: { type: "string", description: "The id from the line." }, grep: { type: "string", description: "Only lines matching this pattern." }, tail_lines: { type: "number", description: "Only the last this many lines." }, from: { type: "number", description: "The first character (default 0)." } }, required: ["id"] },
};

/**
 * Model size per turn: a simple message (the router's pick) is answered by a smaller loaded model, with no tools, only
 * while the conversation is this short (characters), since the small model reads it all without a warm cache.
 */
const SMALL_TURN_CHARS = 16_000;

/** The most steps (model calls) the gate's small model may take for one message before the main model takes over. */
export const GATE_MAX_STEPS = 4;

/** How long Stop waits for the running step to end before it leaves the step behind and marks the chat stopped. */
export const STOP_GRACE_MS = 10_000;

/** How long a step that only changes how the final answer is shown (links, translation, language) may take. */
export const ANSWER_STEP_MS = 60_000;

/**
 * A promise's value, or undefined when it fails, takes longer than `ms`, or the signal aborts first (the late value is
 * dropped).
 *
 * @param p - The step.
 * @param ms - Its deadline.
 * @param signal - The turn's stop.
 */
export function settleWithin<T>(p: Promise<T>, ms: number, signal?: AbortSignal): Promise<T | undefined> {
  if (signal?.aborted) return Promise.resolve(undefined);
  return new Promise((resolve) => {
    const done = (v: T | undefined) => {
      clearTimeout(t);
      signal?.removeEventListener("abort", onAbort);
      resolve(v);
    };
    const onAbort = () => done(undefined);
    const t = setTimeout(() => done(undefined), ms);
    signal?.addEventListener("abort", onAbort, { once: true });
    p.then(done, () => done(undefined));
  });
}

/** The note when Stop had to leave a step behind ({@link STOP_GRACE_MS}). */
export const STOP_LEFT_BEHIND_NOTE = "Stopped. The last step did not end by itself and was left behind. / נעצר. הצעד האחרון לא הסתיים ונעזב.";
/** The user messages of history the gate's model sees (its context is short): the last few exchanges only. */
const GATE_HISTORY_TURNS = 3;

/** The gate's model for one message (core gate/chat-gate.ts gives it through the router's answer). */
export interface GateTurn {
  modelId: string;
  model: ModelTurn;
  /** The only tools it may call (the light ones: search, fetch, weather…). */
  tools: readonly string[];
}

/**
 * The part of a conversation the gate's small model sees: the system turn and the messages from the
 * {@link GATE_HISTORY_TURNS}th-last user message on (so a tool result never loses the call it answers).
 *
 * @param messages - The whole conversation as the main model would get it.
 * @returns The shorter list.
 */
export function gateView(messages: readonly AgentMessage[]): AgentMessage[] {
  const users = messages.flatMap((m, i) => (m.role === "user" ? [i] : []));
  const from = users.length > GATE_HISTORY_TURNS ? users[users.length - GATE_HISTORY_TURNS]! : 0;
  return [...messages.slice(0, from).filter((m) => m.role === "system"), ...messages.slice(from)];
}
/** How long a "Sign in needed" card waits for the user before the browser step gives up (10 minutes). */
const SIGN_IN_WAIT_MS = 10 * 60_000;

/** The tool that loads the others when tool search is on (the per-turn cap's overflow is listed in it too). */
export const FIND_TOOLS_TOOL = "more_tools";

/** Sent once when a step showed nothing and called nothing (only thinking, or empty). */
export const EMPTY_ANSWER_NUDGE = "[KesherAI] Your last reply was empty: nothing visible and no tool call (only thinking, or nothing). Answer the user now in visible text, or make the tool call you need.";
/** The chat's note when the model is asked again after an empty step (the web app shows it in Hebrew too). */
export const EMPTY_ANSWER_RETRY_NOTE = "The model returned an empty answer; it was asked again.";
/** The chat's note when the second try is empty too, instead of ending the turn with nothing. */
export const EMPTY_ANSWER_NOTE = "The model returned an empty answer — try again.";
/** Its earlier name: still answered, for saved chats whose model learned it. */
const OLD_FIND_TOOLS = "find_tools";

type DistributiveOmit<T, K extends PropertyKey> = T extends unknown ? Omit<T, K> : never;
/** What the model reads on its next turn, for the context explorer. */
export interface ContextView {
  /** How much the model can read. */
  windowTokens: number;
  system: { tokens: number; text: string };
  tools: Array<{ name: string; tokens: number }>;
  messages: Array<{ role: AgentMessage["role"]; tokens: number; text: string; toolCalls?: string[]; toolName?: string; images?: number; shortened?: boolean; summarized?: boolean; /** Sent as a summary line (budget.ts). */ pruned?: boolean }>;
  /** The summary that stands in for the oldest messages, when the conversation is too long. */
  summary?: string;
  /** About how much the next turn sends. */
  totalTokens: number;
}

/** An event before it gets its `seq` and `at`. */
type NewEvent = DistributiveOmit<AgentEvent, "seq" | "at">;

/**
 * The state of a chat that lives only in memory and is not in its saved events and messages. It is small (the chat's
 * history is not in it), so a resting session can be let go and built again later with nothing lost.
 */
export interface SessionCarry {
  /** The run's file and tool-call limits: a chat let go keeps them. */
  writeGuard: ((path: string) => string | undefined) | undefined;
  callGate: ((call: { name: string; risk: string; path?: string }) => string | undefined) | undefined;
  /** Undo's stack: each changed file as it was before. */
  changes: Array<{ path: string; before: string | null }>;
  settledApprovals: Map<string, ApprovalDecision>;
  nudgedCommands: Set<string>;
  readMemo: ReadMemo;
  pathRules: PathRules | undefined;
  loadedTools: Set<string>;
  toolRank: Map<string, number>;
  rankTick: number;
  taint: Taint;
  toolsUnsupported: boolean;
  lastSaid: string;
  /** Kept so a hook that runs once per chat does not run again. */
  hooks: SessionHooks | undefined;
}

/**
 * An agent conversation: runs the model, executes the tools it asks for,
 * stops to ask the user for approval or answers, and keeps the full history.
 *
 * Every visible thing that happens is an {@link AgentEvent}, emitted as
 * `"event"` and kept in {@link events} (except streaming text deltas, which
 * are only emitted). Clients replay the events to draw the conversation.
 *
 * @example
 * ```ts
 * const s = new AgentSession({ id, modelId, model, mode: "ask", workspace, tools: [...CODE_TOOLS], systemPrompt });
 * s.on("event", (e) => console.log(e.type));
 * s.send("Add a README");
 * ```
 */
export class AgentSession extends EventEmitter<{ event: [AgentEvent] }> {
  readonly id: string;
  modelId: string;
  mode: PermissionMode;
  readonly workspace?: string;
  systemPrompt: string;
  readonly events: AgentEvent[];
  readonly messages: AgentMessage[];
  /**
   * When set, the messages the model gets this turn instead of the stored conversation (which is never changed). A
   * turn a guest started in a shared chat sets it, so only the chat's visible thread goes to the model. The caller
   * clears it when the turn ends.
   */
  viewMessages: ((messages: readonly AgentMessage[]) => AgentMessage[]) | undefined;
  /**
   * When set, how a user message someone other than the owner wrote (a guest in a shared chat) is shown where the
   * session re-reads its own messages for another model (the summary of the earlier part, the reviewer's brief): its
   * speaker named and its words marked as untrusted. Returns undefined for the owner's own messages.
   */
  untrustedUser: ((content: string) => string | undefined) | undefined;
  private model: ModelTurn;
  private readonly external?: ExternalAgent;
  private tools: Map<string, AgentTool>;
  private readonly maxSteps: number;
  private readonly finalStepReport: boolean;
  /** Notes for the model's next turn (a background helper's report), added before it is asked. */
  private readonly inbox: string[] = [];
  /** Tool turns whose first output started a tool with no sentence before it (turn-shape.ts; recorded only). */
  silentStarts = 0;
  private readonly onChange?: (s: AgentSession) => void;
  private statusValue: AgentStatus = "idle";
  /** When the status last changed (ms since 1970). */
  private statusSince = Date.now();
  private readonly reviewerOf?: () => Reviewer | undefined;
  private readonly polishAnswer?: AgentSessionOptions["polishAnswer"];
  private readonly shortAnswers?: AgentSessionOptions["shortAnswers"];
  private readonly sendMadeFiles?: AgentSessionOptions["sendMadeFiles"];
  private readonly assetExists?: AgentSessionOptions["assetExists"];
  private abort?: AbortController;
  private turn = 0;
  /** Approval requests already answered (request id → the first decision), so a late duplicate tap is a no-op. Newest 200. */
  private readonly settledApprovals = new Map<string, ApprovalDecision>();
  private readonly approvals = new Map<string, (d: { decision: ApprovalDecision; feedback?: string; edited?: { input: Record<string, unknown>; summary: string } }) => void>();
  /** The gate's check of an edited action, per waiting request that offers "Edit" (approval card v2). */
  private readonly editChecks = new Map<string, { name: string; input: Record<string, unknown>; recheck: NonNullable<GateResult["recheck"]> }>();
  private readonly questions = new Map<string, (text: string) => void>();
  private readonly alwaysAllowed = new Set<string>();
  private readonly isAlwaysAllowed?: (tool: string, modelId: string, command?: string, scope?: string, input?: Record<string, unknown>) => boolean;
  private readonly onAlwaysScope?: (scope: string) => void;
  private readonly helperName?: string;
  private readonly envOf?: () => Record<string, string>;
  private readonly parallelOf?: () => number;
  private readonly debugOf?: (line: string) => void;
  private readonly warnOf?: (line: string) => void;
  /** Events of the calls running side by side are held here (by call id) and pushed in call order afterwards. */
  private held?: Map<string, Array<[NewEvent, boolean]>>;
  private readonly webOf?: () => import("@kesher/shared").WebPrefs | undefined;
  private readonly runOnOf?: () => string | undefined;
  private readonly torOf?: AgentSessionOptions["viaTor"];
  /** The default output filter of commands (see {@link AgentSessionOptions.outputFilter}). */
  private readonly outputFilterOf?: AgentSessionOptions["outputFilter"];
  /** Whether the taint guard is on (see {@link AgentSessionOptions.taintGuard}). */
  private readonly taintGuardOf?: AgentSessionOptions["taintGuard"];
  /** What this session has read so far: only ever rises. */
  private taintValue: Taint = UNTAINTED;
  /** Tokens the model can read; see {@link AgentSessionOptions.contextTokens}. */
  contextTokens: number;
  private readonly contextAtStart: number;
  private changes: Array<{ path: string; before: string | null }> = [];
  private readonly undoStore?: UndoStore;
  private readonly runUndo?: RunUndoer;
  /** The runs' receipts this session made (kept in memory too, for a store that fails). */
  private readonly runs = new Map<string, RunFiles>();
  private toolsUnsupported = false;
  /** This model has called a tool: a later error naming tools is a failure, not a model without them. */
  private toolsWorked = false;
  /** The service's words when the tools were dropped (an unattended run that needs them fails with these). */
  toolsRefusal?: string;
  private readonly team?: () => TeamMember[];
  private readonly toolSearch?: () => readonly string[] | undefined;
  private readonly stablePrefix?: () => boolean;
  private readonly toolCap?: () => number | undefined;
  private readonly route?: AgentSessionOptions["route"];
  /** Tools not offered for the current message (the router's `hide`; with `stablePrefix` listed but refused). */
  private hidden = new Set<string>();
  /** The message waiting for the router (set by send, routed at the start of the run). */
  private routeText?: string;
  /** The message asks for a job in several steps and the chat has todo: the task list comes first (turn-shape.ts). */
  private manySteps = false;
  /** How many times each changing action ran for the current message (the loop guard). */
  private readonly repeats = new Map<string, number>();
  /** Tools the model loaded with find_tools in this conversation. */
  private readonly loadedTools = new Set<string>();
  /** When each loaded tool was last loaded (a counter), and the counter at the start of this message (capTools). */
  private readonly toolRank = new Map<string, number>();
  private rankTick = 0;
  private rankSince = 0;
  /** The smaller model for this message's first step, when the router found it simple. */
  private smallTurn?: { modelId: string; model: ModelTurn };
  /** The gate's model for this message (all its steps, up to {@link GATE_MAX_STEPS}), when the gate took it. */
  private gateTurn?: { modelId: string; model: ModelTurn; tools: ReadonlySet<string> };
  /** The live translator for this message's answer, when the gate's translator is on and the user wrote Hebrew. */
  private liveTranslate?: (sentence: string, signal: AbortSignal) => Promise<string>;
  /** See {@link AgentSessionOptions.now}. */
  private readonly now: () => Date;
  /** See {@link AgentSessionOptions.timeZone}. */
  private readonly timeZone?: string;
  /** This step asks the model to rewrite its answer (turn-shape): no summary call is made for it while shortening fits. */
  private rewriteStep = false;
  /** Characters of tool instructions the per-turn cap left out of the last request. */
  private lastCappedChars = 0;

  /** Loads a tool for tool search and marks it as the newest (the per-turn cap ranks by it). */
  private loadTool(name: string): void {
    this.loadedTools.add(name);
    this.toolRank.set(name, ++this.rankTick);
  }
  /**
   * Messages sent while the agent was busy, in order; the owner (the conversation manager) drains it. Those marked
   * `steer` join the running turn at its next step instead (chat-queue.ts); any left when it ends are sent as usual.
   */
  queued: Array<QueuedMessage & { data?: unknown }> = [];
  /** Set after Stop: the queue waits until the user sends again. */
  queuePaused = false;

  /** Whether a running turn takes steering at its next step (an outside agent runs its own loop: it does not). */
  get canSteer(): boolean {
    return !this.external;
  }

  /** Tells listeners the queue changed (a `queue` event, not saved, followed by info). */
  queueChanged(): void {
    this.push({ type: "queue" }, false);
  }

  /**
   * Puts the queued messages marked `steer` into the running turn: each shows as the user's message and the model
   * reads them before its next step, as one note that the user changed course. Called between steps only.
   *
   * @returns How many went in.
   */
  injectSteers(): number {
    const { steer, rest } = takeSteers(this.queued);
    if (!steer.length) return 0;
    this.queued = rest;
    for (const m of steer) this.push({ type: "user", text: m.text, steered: true });
    const said = steer.map((m) => m.text).join("\n\n");
    this.messages.push({ role: "user", content: `${STEER_PREFIX}${said}` });
    this.queueChanged();
    return steer.length;
  }
  /** Commands the model was already told it only wrote and did not run (one nudge each). */
  private nudgedCommands = new Set<string>();
  /** What read_file returned in this session (a repeated identical read of an unchanged file gets a note; read-memo.ts). */
  private readMemo = new ReadMemo();
  /** The searches since the last change (the same one again gets a note; search-memo.ts). */
  private searchMemo = new SearchMemo();
  /** The project's path-scoped rules (path-rules.ts), told once each when a file tool first touches their paths. */
  private pathRules?: PathRules;
  /** The tool results sent to the model in full on its last call (see fitContext). */
  private sentInFull = new Set<string>();
  /**
   * Refuses a file change outside what the run may change (the task inbox's allowed paths): given the path relative to
   * the workspace (with `/`), it returns the refusal to tell the model, or undefined to go on. See {@link setWriteGuard}.
   */
  private writeGuard?: (path: string) => string | undefined;

  /**
   * Limits which files the write tools may change in this session (the task inbox: its allowed paths). A refused call
   * fails at once with the guard's message, so the model can change course instead of the whole run being thrown away
   * at commit time.
   *
   * @param guard - Takes the path relative to the workspace (with `/`; "" for a path outside it) and returns why it is refused, or undefined.
   */
  setWriteGuard(guard: ((path: string) => string | undefined) | undefined): void {
    this.writeGuard = guard;
  }

  private callGate?: (call: { name: string; risk: string; path?: string }) => string | undefined;

  /**
   * Looks at every tool call before it runs (self-work's exploration budget, explore-budget.ts). A refused call does not
   * run: the model gets the gate's text as its result (plain, not an error, so the same-failure loop note does not fire).
   *
   * @param gate - Takes the tool, its risk class and the path it names; returns why it is refused, or undefined.
   */
  setCallGate(gate: ((call: { name: string; risk: string; path?: string }) => string | undefined) | undefined): void {
    this.callGate = gate;
  }

  private hooks?: SessionHooks;
  private readonly delegateOf?: () => TurnDelegate | undefined;

  /** Whether a write guard or a call gate limits this session (a task's chat, a self-work run). */
  get isGated(): boolean {
    return !!(this.writeGuard || this.callGate);
  }

  /**
   * Plugin hooks for this session (Claude Code's UserPromptSubmit, PreToolUse, PostToolUse and Stop; plugin-hooks.ts in
   * core). Only the app sets them, from hooks the user approved: no tool and no model can add one.
   *
   * @param hooks - The handlers, or undefined for none.
   */
  setHooks(hooks: SessionHooks | undefined): void {
    this.hooks = hooks;
  }

  /** Pictures the tool that just ran returned, for its tool message. */
  private pendingImages?: Array<{ mimeType: string; data: string }>;
  /** The same failure seen in this run, by its key (the loop guard). */
  private failures = new Map<string, number>();
  /** What the model said in its latest answer, shown on approval cards as the reason for the action. */
  private lastSaid = "";

  /** @param opts - See {@link AgentSessionOptions}. */
  constructor(opts: AgentSessionOptions) {
    super();
    this.id = opts.id;
    this.modelId = opts.modelId;
    this.observationMasking = opts.observationMasking;
    this.distill = opts.distill;
    this.delegateOf = opts.delegate;
    this.model = opts.model;
    if (opts.external) this.external = opts.external;
    this.mode = opts.mode;
    if (opts.workspace) this.workspace = opts.workspace;
    this.systemPrompt = opts.systemPrompt;
    this.tools = new Map(opts.tools.map((t) => [t.spec.name, t]));
    this.maxSteps = opts.maxSteps ?? 60;
    this.finalStepReport = opts.finalStepReport ?? false;
    this.onChange = opts.onChange;
    this.isAlwaysAllowed = opts.isAlwaysAllowed;
    this.reviewerOf = opts.reviewer;
    this.polishAnswer = opts.polishAnswer;
    this.shortAnswers = opts.shortAnswers;
    this.sendMadeFiles = opts.sendMadeFiles;
    this.assetExists = opts.assetExists;
    this.onAlwaysScope = opts.onAlwaysScope;
    this.helperName = opts.helperName;
    this.envOf = opts.env;
    this.webOf = opts.web;
    this.runOnOf = opts.runOn;
    this.parallelOf = opts.parallelReads;
    this.debugOf = opts.debug;
    this.warnOf = opts.warn;
    this.torOf = opts.viaTor;
    this.outputFilterOf = opts.outputFilter;
    this.taintGuardOf = opts.taintGuard;
    this.contextTokens = opts.contextTokens ?? 12_000;
    this.contextAtStart = this.contextTokens;
    this.now = opts.now ?? (() => new Date());
    this.timeZone = opts.timeZone;
    this.team = opts.team;
    if (opts.undoStore) this.undoStore = opts.undoStore;
    if (opts.runUndo) this.runUndo = opts.runUndo;
    this.toolSearch = opts.toolSearch;
    this.stablePrefix = opts.stablePrefix;
    this.toolCap = opts.toolCap;
    this.route = opts.route;
    this.events = [...(opts.events ?? [])];
    this.messages = [...(opts.messages ?? [])];
    shareText(this.events, this.messages);
    this.turn = this.events.reduce((n, e) => (e.type === "assistant" ? Math.max(n, e.turn) : n), 0);
    this.savedTokens = this.events.reduce((n, e) => (e.type === "usage" && e.pruned ? n + e.pruned : n), 0);
    this.expireUnanswered();
    this.restoreTaint();
    if (opts.carried) this.takeCarried(opts.carried);
  }

  /**
   * @returns What to hand the session built again from the saved chat, when this one is let go while
   * {@link releasable}. It holds nothing of the chat's events or messages.
   */
  carry(): SessionCarry {
    const { changes, settledApprovals, nudgedCommands, readMemo, pathRules, loadedTools, toolRank, rankTick, toolsUnsupported, lastSaid, hooks, writeGuard, callGate } = this;
    return { writeGuard, callGate, changes, settledApprovals, nudgedCommands, readMemo, pathRules, loadedTools, toolRank, rankTick, taint: this.taintValue, toolsUnsupported, lastSaid, hooks };
  }

  private takeCarried(c: SessionCarry): void {
    this.writeGuard = c.writeGuard;
    this.callGate = c.callGate;
    this.changes = c.changes;
    for (const [id, decision] of c.settledApprovals) this.settledApprovals.set(id, decision);
    for (const command of c.nudgedCommands) this.nudgedCommands.add(command);
    this.readMemo = c.readMemo;
    if (c.pathRules) this.pathRules = c.pathRules;
    for (const name of c.loadedTools) this.loadedTools.add(name);
    for (const [name, rank] of c.toolRank) this.toolRank.set(name, rank);
    this.rankTick = c.rankTick;
    this.taintValue = joinTaint(this.taintValue, c.taint);
    this.toolsUnsupported = c.toolsUnsupported;
    this.lastSaid = c.lastSaid;
    this.hooks = c.hooks;
  }

  /** Whether it holds Undo steps or answered approvals: kept across a release only through {@link carry}. */
  get hasCarriedAnswers(): boolean {
    return this.changes.length > 0 || this.settledApprovals.size > 0;
  }

  /** What a restored chat already read stays read: the taint guard is not reset by a restart or an update. */
  private restoreTaint(): void {
    const inputs = new Map<string, Record<string, unknown>>();
    for (const e of this.events) {
      if (e.type === "tool_call") inputs.set(e.callId, e.input);
      // Only real tools, as in a live run (the loop's own, like find_tools, add nothing).
      if (e.type !== "tool_result" || !e.ok || !(this.tools.has(e.name) || TOOL_TAINT[e.name] || e.name.startsWith("mcp__"))) continue;
      const raised = taintRaisedBy(e.name, inputs.get(e.callId) ?? {}, this.workspace);
      if (raised) this.taintValue = joinTaint(this.taintValue, raised);
    }
  }

  /**
   * Whether building this session again from its saved events and messages, plus {@link carry}, gives the same session:
   * it is at rest and holds nothing else that lives only in memory (an open request, a queued or steering message, an
   * "allow for this chat" answer, an outside agent's process).
   */
  get releasable(): boolean {
    return (
      this.statusValue === "idle" &&
      !this.abort &&
      !this.external &&
      !this.unattended &&
      !this.approvals.size &&
      !this.questions.size &&
      !this.editChecks.size &&
      !this.alwaysAllowed.size &&
      !this.queued.length &&
      !this.queuePaused &&
      !this.inbox.length &&
      (!this.runs.size || !!this.undoStore) &&
      !this.pendingImages &&
      !this.held &&
      this.contextTokens === this.contextAtStart
    );
  }

  /** @returns The session's current state, for clients. */
  info(): AgentSessionInfo {
    return {
      id: this.id,
      status: this.statusValue,
      statusSince: this.statusSince,
      modelId: this.modelId,
      mode: this.mode,
      ...(this.workspace ? { workspace: this.workspace } : {}),
      pendingApprovals: [...this.approvals.keys()],
      pendingQuestions: [...this.questions.keys()],
      canUndo: this.changes.length > 0,
      grants: this.grants,
      queued: this.queued.map(({ id, text, steer }) => ({ id, text, ...(steer ? { steer: true } : {}) })),
      ...(this.queuePaused ? { queuePaused: true } : {}),
      ...(this.external ? { canSteer: false } : {}),
      contextTokens: this.contextTokens,
      ...(this.savedTokens > 0 ? { savedTokens: this.savedTokens } : {}),
    };
  }

  /** @returns Folders and files this conversation was given access to (from its `access` events). */
  get grants(): string[] {
    return [...new Set(this.events.filter((e): e is Extract<AgentEvent, { type: "access" }> => e.type === "access").map((e) => e.path))];
  }

  /** No one is there to answer (self-work): questions and access requests are answered at once, not waited for. */
  private unattended = false;

  /**
   * Marks the session as running with no one watching (self-work): ask_user gets "decide yourself", and a request
   * for a folder outside the project is refused, instead of the run waiting all night.
   */
  setUnattended(on: boolean): void {
    this.unattended = on;
  }

  /** Set for a task run: when it began, and the calls that only remove a temporary folder the run made. */
  private tempSince: number | undefined;
  private readonly cleanups = new Set<string>();

  /**
   * Lets a task run remove a temporary folder it made in its own folder (temp-cleanup.ts).
   *
   * @param since - When the run began (ms).
   */
  setTempCleanup(since: number): void {
    this.tempSince = since;
  }

  /** @returns Whether that call was such a removal (the run guard asks, as the folder is gone once it ran). */
  isTempCleanup(callId: string): boolean {
    return this.cleanups.has(callId);
  }

  private ownCleanup(command: string | undefined): boolean {
    return this.tempSince !== undefined && !!command && !!this.workspace && isOwnTempCleanup(command, this.workspace, this.tempSince);
  }

  /** Whether no one watches this run (self-work, the task inbox): see {@link setUnattended}. */
  get isUnattended(): boolean {
    return this.unattended;
  }

  /**
   * Gives the agent access to a folder or file outside its workspace, for
   * the rest of this conversation. The user does this by attaching a file
   * or approving a request.
   *
   * @param path - Absolute path that exists.
   * @throws Error if the path does not exist.
   */
  async grant(path: string): Promise<string> {
    const abs = resolvePath(path);
    await stat(abs).catch(() => {
      throw new Error(`${path} does not exist.`);
    });
    if (!this.grants.includes(abs)) this.push({ type: "access", path: abs });
    return abs;
  }

  /** @returns `true` while the agent is working or waiting for the user. */
  get busy(): boolean {
    return this.statusValue === "running" || this.statusValue === "waiting";
  }

  /**
   * Switches the model, e.g. when the user picks another one mid-conversation.
   *
   * @param modelId - Global model id.
   * @param model - Turn function for it.
   */
  setModel(modelId: string, model: ModelTurn): void {
    this.modelId = modelId;
    this.model = model;
    this.toolsUnsupported = false;
    this.toolsWorked = false;
    this.toolsRefusal = undefined;
    this.onChange?.(this);
  }

  /**
   * Replaces the tools (e.g. after the active models change).
   *
   * @param tools - New tool list, without `ask_user`.
   */
  setTools(tools: AgentTool[]): void {
    this.tools = new Map(tools.map((t) => [t.spec.name, t]));
  }

  /** @returns The names of the tools this session has now (sorted). */
  toolNames(): string[] {
    return [...this.tools.keys()].sort();
  }

  /**
   * @param name - A tool's name.
   * @returns That tool's spec (name, description, input schema), or undefined when the session lacks it.
   */
  toolSpec(name: string): ToolSpec | undefined {
    return this.tools.get(name)?.spec;
  }

  /** @param mode - New permission mode; applies to the next tool call. */
  setMode(mode: PermissionMode): void {
    this.mode = mode;
    this.onChange?.(this);
  }

  /**
   * Sends a user message and starts working on it in the background.
   *
   * @param text - The message.
   * @param context - Extra material for the model only (web results), shown to it after the message.
   * @param note - A line for the user about it, e.g. "Searched the web".
   * @param steps - Steps done for the message before the model starts, shown like its own.
   * @param images - Attached pictures.
   * @param bigFor - "Answer with the big model": the gate's answer this message is sent again for (the chat hides the copy).
   * @throws Error if the agent is still busy with the previous message.
   */
  send(text: string, context?: string, note?: string, steps: NewEvent[] = [], images?: Array<{ mimeType: string; data: string }>, bigFor?: number): void {
    if (this.busy) throw new Error("The agent is still working. Wait for it, or press Stop.");
    // `context` (e.g. web search results, an attached PDF's text) goes to the model with the message, not into the
    // user's bubble; `images` (attached pictures) go with it too.
    // Pictures are big: only the newest stay in the conversation (as with screenshots).
    if (images?.length) for (const m of this.messages) if (m.images) delete m.images;
    this.messages.push({ role: "user", content: context ? `${text}\n\n---\n${context}` : text, ...(images?.length ? { images } : {}) });
    this.repeats.clear();
    this.readMemo.newMessage();
    this.searchMemo.reset();
    this.rankSince = this.rankTick;
    this.loadToolsFor(text);
    this.routeText = text;
    // A job in several steps starts with the task list, like Claude's: a local model is told so with the message
    // (the end of the user's turn, so the prompt's start and its cache stay as they are).
    this.manySteps = !!this.shortAnswers?.() && asksManySteps(text) && offersTodo(this.specs().map((t) => t.name), false);
    if (this.manySteps) this.messages[this.messages.length - 1]!.content += `\n\n${STEPS_NOTE}`;
    // Today's date rides with each message, not in the system prompt: the prompt's start stays the same every day
    // (prompt cache), and the model still knows the date (PC, 0.6.526: a flight search for a date "in the past").
    this.messages[this.messages.length - 1]!.content += `\n\n${todayLine(this.now(), this.timeZone)}`;
    this.push({ type: "user", text, ...(bigFor !== undefined ? { bigFor } : {}) });
    // Steps done for the message before the model starts (the search the globe button asked for), shown like its own.
    for (const st of steps) this.push(st);
    if (note) this.push({ type: "note", text: note });
    void this.run();
  }

  /**
   * Writes the last answer again ("another answer"). The model sees the
   * conversation up to the user's last message; the earlier answer stays in
   * the events, so the user can switch between versions.
   */
  regenerate(): void {
    if (this.busy) throw new Error("The agent is still working. Wait for it, or press Stop.");
    // A steered message (sent during the turn) belongs to that turn: the turn's own message is the one answered again.
    const user = [...this.events].reverse().find((e): e is Extract<AgentEvent, { type: "user" }> => e.type === "user" && !e.steered);
    if (!user) throw new Error("There is no message to answer again.");
    let at = -1;
    for (let i = this.messages.length - 1; i >= 0; i--) {
      const m = this.messages[i]!;
      if (m.role === "user" && typeof m.content === "string" && m.content.startsWith(user.text)) {
        at = i;
        break;
      }
    }
    if (at < 0) throw new Error("That answer is too far back to write again.");
    this.messages.splice(at + 1);
    this.push({ type: "regenerated", ofUser: user.seq });
    void this.run();
  }

  /**
   * Answers an approval request.
   *
   * @param requestId - From the `approval_request` event.
   * @param decision - `allow` once, `always` for the rest of the session, or `deny`.
   * @param feedback - Optional note for the model, e.g. why you denied.
   * @returns `false` if no such request is waiting.
   */
  approve(requestId: string, decision: "allow" | "always" | "deny", feedback?: string): boolean {
    const resolve = this.approvals.get(requestId);
    if (!resolve) return false;
    this.approvals.delete(requestId);
    this.rememberSettled(requestId, decision);
    resolve({ decision, ...(feedback ? { feedback } : {}) });
    return true;
  }

  /** Keeps the first decision of an answered (or expired) request; the oldest are dropped past 200. */
  private rememberSettled(requestId: string, decision: ApprovalDecision): void {
    if (this.settledApprovals.has(requestId)) return;
    this.settledApprovals.set(requestId, decision);
    if (this.settledApprovals.size > 200) this.settledApprovals.delete(this.settledApprovals.keys().next().value as string);
  }

  /**
   * The first decision of a request that was already answered or expired (a duplicate tap from the phone and the
   * desktop gets this back and changes nothing: the step never runs twice, "allow" never turns into "deny").
   *
   * @param requestId - From the `approval_request` event.
   * @returns The first decision, or undefined when the request is still waiting or unknown.
   */
  approvalOutcome(requestId: string): ApprovalDecision | undefined {
    return this.approvals.has(requestId) ? undefined : this.settledApprovals.get(requestId);
  }

  /**
   * Answers an approval request, or reports its first decision when it was already settled.
   *
   * @param requestId - From the `approval_request` event.
   * @param decision - The answer.
   * @param feedback - Optional note for the model.
   * @returns `applied` (this answer counted), `duplicate` (settled before: `decision` is the first one) or `gone`.
   */
  answerApproval(requestId: string, decision: "allow" | "always" | "deny", feedback?: string): { status: "applied" | "duplicate" | "gone"; decision?: ApprovalDecision } {
    if (this.approve(requestId, decision, feedback)) return { status: "applied", decision };
    const first = this.approvalOutcome(requestId);
    return first ? { status: "duplicate", decision: first } : { status: "gone" };
  }

  /**
   * Answers a browser or computer approval with the owner's edit (approval card v2's "Edit"): the edited input is
   * checked again by the tool's gate (the same policy; the check logs it). A refused edit leaves the card waiting.
   * An allowed one runs once with the edited input, never as "Always".
   *
   * @param requestId - From the `approval_request` event.
   * @param edit - Builds the edited input from the tool's name and the asked input (`applyControlEdit`), or an error.
   * @param feedback - Optional note for the model.
   * @param by - Who edited: the owner (default) or a connected app.
   * @returns `ok`, or why not: `gone` (no such request waits), `invalid` (the edit itself is wrong) or `blocked`.
   */
  async approveEdited(
    requestId: string,
    edit: (name: string, input: Record<string, unknown>) => { input: Record<string, unknown>; summary: string } | { error: string },
    feedback?: string,
    by: "user" | "app" = "user",
  ): Promise<{ ok: true } | { ok: false; why: "gone" | "invalid" | "blocked"; reason: string }> {
    const check = this.editChecks.get(requestId);
    if (!this.approvals.has(requestId)) return { ok: false, why: "gone", reason: "That request is no longer waiting." };
    if (!check) return { ok: false, why: "invalid", reason: "This action cannot be edited." };
    const made = edit(check.name, check.input);
    if ("error" in made) return { ok: false, why: "invalid", reason: made.error };
    const verdict = await check.recheck(made.input, made.summary, by).catch((e: Error) => ({ action: "deny" as const, reason: `The safety check failed (${e.message}).` }));
    if (verdict.action === "deny") return { ok: false, why: "blocked", reason: verdict.reason };
    // The card may have been answered (or timed out) while the edit was checked.
    const resolve = this.approvals.get(requestId);
    if (!resolve) return { ok: false, why: "gone", reason: "That request is no longer waiting." };
    this.approvals.delete(requestId);
    this.rememberSettled(requestId, "allow");
    resolve({ decision: "allow", edited: made, ...(feedback ? { feedback } : {}) });
    return { ok: true };
  }

  /**
   * Shows another session's approval request in this chat (a sub-agent's step), so the user answers it on the chat's
   * own card, the phone and the notifications, with the same buttons. The answer comes back through `approve`.
   *
   * @param req - The sub-agent's request (its `helper` names who asks), with its own request id when it has one.
   * @param signal - Aborts when the sub-agent stops: the card is closed as expired.
   * @returns The user's decision ("expired" when the sub-agent stopped first).
   */
  relayApproval(req: Omit<Extract<AgentEvent, { type: "approval_request" }>, "type" | "requestId" | "seq" | "at"> & { requestId?: string }, signal?: AbortSignal): Promise<{ decision: ApprovalDecision; feedback?: string }> {
    const requestId = req.requestId && !this.approvals.has(req.requestId) ? req.requestId : randomUUID();
    return new Promise((resolve) => {
      let answered = false;
      const done = (d: { decision: ApprovalDecision; feedback?: string }) => {
        if (answered) return;
        answered = true;
        // `approve` already took it off the list; an expiry takes it off here.
        this.approvals.delete(requestId);
        signal?.removeEventListener("abort", expire);
        this.push({ type: "approval_result", requestId, decision: d.decision, ...(d.feedback ? { feedback: d.feedback } : {}) });
        // Back to working (the chat waits for the sub-agent) or idle, unless something else still waits for the user.
        if (this.statusValue === "waiting" && !this.approvals.size && !this.questions.size) this.setStatus(this.abort ? "running" : "idle");
        resolve(d);
      };
      const expire = () => done({ decision: "expired" });
      this.approvals.set(requestId, done);
      if (signal?.aborted) return expire();
      signal?.addEventListener("abort", expire, { once: true });
      this.push({ type: "approval_request", ...req, requestId });
      this.setStatus("waiting");
    });
  }

  /**
   * The owner's last three messages as they typed them (without attached files), oldest first. Messages KesherAI
   * adds in the user's role (a helper's report, a teammate's plan or review, nudges) and a guest's messages in a
   * shared chat are left out: the safety gate opens sites named here without asking, so page or tool text must not
   * get in (security scan 2026-11-27 night).
   */
  private askedLately(): string[] {
    const out: string[] = [];
    for (const m of this.messages) {
      if (m.role !== "user" || typeof m.content !== "string" || this.untrustedUser?.(m.content) !== undefined) continue;
      const typed = typedByUser(withoutNotes(m.content));
      if (typed !== undefined) out.push(typed.split("\n\n---\n")[0]!.trim());
    }
    return out.slice(-3);
  }

  /**
   * Answers a question the agent asked.
   *
   * @param questionId - From the `question` event.
   * @param text - The answer.
   * @returns `false` if no such question is waiting.
   */
  answer(questionId: string, text: string): boolean {
    const resolve = this.questions.get(questionId);
    if (!resolve) return false;
    this.questions.delete(questionId);
    resolve(text);
    return true;
  }

  /**
   * Shows a "Sign in needed" card (a `question` of kind `signin`) and waits for Continue or Cancel; the card closes
   * by itself as `continue:auto` when `watch` sees the page move on, and as `(timed out)` after 10 minutes.
   *
   * @param question - The card's line (notifications, the log).
   * @param signIn - The check, the site and the browser.
   * @param signal - The tool call's abort (Stop).
   * @param watch - Optional: resolves `true` when the user finished signing in.
   * @returns The answer: `continue`, `continue:auto`, `cancel` or a note in brackets.
   */
  private async handOver(question: string, signIn: SignInInfo, signal: AbortSignal, watch?: (s: AbortSignal) => Promise<boolean>): Promise<string> {
    const questionId = randomUUID();
    const watching = new AbortController();
    const onAbort = () => this.answer(questionId, "(The user pressed Stop.)");
    const timer = setTimeout(() => this.answer(questionId, "(timed out)"), SIGN_IN_WAIT_MS);
    const answer = await new Promise<string>((resolve) => {
      this.questions.set(questionId, resolve);
      this.push({ type: "question", questionId, question, kind: "signin", signIn });
      this.setStatus("waiting");
      if (signal.aborted) return onAbort();
      signal.addEventListener("abort", onAbort, { once: true });
      watch?.(watching.signal).then((done) => done && this.answer(questionId, "continue:auto"), () => undefined);
    });
    clearTimeout(timer);
    watching.abort();
    signal.removeEventListener("abort", onAbort);
    this.push({ type: "answer", questionId, text: answer });
    if (!signal.aborted) this.setStatus("running");
    return answer;
  }

  /**
   * Stops the current work: aborts the model and the running tool, denies open requests. A step that ignores the abort
   * (found 13.12: a local-model chat stayed "running" for hours after its stuck-stop and every Stop, and held the
   * update) is left behind after {@link STOP_GRACE_MS}: the chat is marked stopped so it can be used and updated again.
   */
  stop(): void {
    const abort = this.abort;
    abort?.abort();
    for (const id of [...this.approvals.keys()]) this.approve(id, "deny", "The user pressed Stop.");
    for (const id of [...this.questions.keys()]) this.answer(id, "(The user pressed Stop without answering.)");
    if (!abort) return;
    const t = setTimeout(() => {
      if (this.abort !== abort || !this.busy) return;
      this.abort = undefined;
      this.push({ type: "note", text: `${STOP_LEFT_BEHIND_NOTE} (${this.hungStep()})` });
      this.setStatus("idle");
      this.onChange?.(this);
    }, STOP_GRACE_MS);
    t.unref?.();
  }

  /** The step a Stop had to leave behind, for the note and the faults log: an open tool call by name, else the model. */
  private hungStep(): string {
    const done = new Set(this.events.flatMap((e) => (e.type === "tool_result" ? [e.callId] : [])));
    const open = this.events.findLast((e) => e.type === "tool_call" && !done.has(e.callId));
    return open?.type === "tool_call" ? `tool ${open.name}` : `model ${this.modelId}`;
  }

  /**
   * Reverts the most recent file change the agent made.
   *
   * @returns The reverted path, or `undefined` if there is nothing to undo.
   * @throws Error while the agent is busy.
   */
  async undo(): Promise<string | undefined> {
    if (this.busy) throw new Error("Stop the agent before undoing.");
    const change = this.changes.pop();
    if (!change) return undefined;
    if (change.before === null) await rm(change.path, { force: true });
    else await writeFile(change.path, change.before, "utf8");
    const path = this.workspace ? displayPath(this.workspace, change.path) : change.path;
    this.push({ type: "undo", path, restored: change.before === null ? "deleted" : "previous" });
    this.messages.push({ role: "user", content: `(The user undid your last change to ${path}.)` });
    return path;
  }

  /**
   * Remembers a file change made outside the model's tools (a sub-agent's hunks the user accepted), so the chat's
   * Undo can put the file back.
   *
   * @param path - The file's full path.
   * @param before - Its text before the change (`null` when it did not exist).
   */
  rememberChange(path: string, before: string | null): void {
    this.changes.push({ path, before });
  }

  /**
   * Hands the model a note at its next turn (a background helper's report): in this run when it is working,
   * otherwise with the next message. The user sees it in the helper's card, not as a message.
   *
   * @param text - What the model should read, already short.
   */
  deliver(text: string): void {
    this.inbox.push(text);
  }

  /**
   * Wakes the idle model with a note (a background helper ended while the chat was idle, as Claude's lead does): a
   * grey line for the user, and one run of the model with the note, so it goes on with the report. Busy, or an
   * outside agent (which only the user messages), it waits for the next turn instead, as `deliver`.
   *
   * @param text - What the model should read, already short.
   * @param note - The grey line in the thread (both languages).
   * @returns Whether the model was woken.
   */
  wake(text: string, note: string): boolean {
    this.inbox.push(text);
    if (this.busy || this.external) return false;
    this.push({ type: "note", text: note });
    void this.run();
    return true;
  }

  /**
   * Tells the clients the chat's helper runs changed (a `helpers` event, not saved).
   *
   * @param runs - All of the chat's runs now.
   */
  helpersChanged(runs: HelperRunInfo[]): void {
    this.push({ type: "helpers", runs }, false);
  }

  /**
   * Saves what one ended helper run used (a `helper_usage` event, not shown in the thread), for the Usage page.
   *
   * @param u - The run's id, type, model, how it ended and its token totals.
   */
  helperUsage(u: Omit<Extract<AgentEvent, { type: "helper_usage" }>, "type" | "seq" | "at">): void {
    this.push({ type: "helper_usage", ...u });
  }

  /**
   * Shows which model "Auto" picked for the coming reply, and why (a grey line above it).
   *
   * @param modelId - The picked model.
   * @param why - A strength id (model-router.ts) or `general`.
   * @param loadSec - With a swap of the big local model: about how long the load takes.
   */
  routed(modelId: string, why: string, loadSec?: number): void {
    this.push({ type: "routed", modelId, why, ...(loadSec ? { loadSec } : {}) });
  }

  /**
   * Posts one of the gate's status lines (an instant "got it, loading …" or a plan's progress) into the chat.
   *
   * @param e - The event (saved with the chat).
   */
  gateEvent(e: Extract<NewEvent, { type: "gate_ack" | "gate_plan" }>): void {
    this.push(e);
  }

  /**
   * The run guard (agent-watch.ts in core) thinks this turn may be stuck: a status line for the user with a hint and
   * Stop. Only the user sees it; the model's messages are not touched and the turn goes on.
   *
   * @param reason - What the guard saw (no progress, the same step again and again, …).
   */
  runGuardAdvice(reason: RunGuardReason): void {
    this.push({ type: "run_guard", reason });
  }

  /**
   * Offers the user one tap to answer through the free cloud (the local model is slow, out of memory or off).
   *
   * @param reason - What happened.
   */
  rerouteOffer(reason: RerouteReason): void {
    this.push({ type: "reroute_offer", reason });
  }

  /** Adds a short note to the conversation (shown in grey). */
  note(text: string): void {
    this.push({ type: "note", text });
  }

  /** Records a checkpoint (the app saved the project folder before the next message). */
  checkpoint(id: string, files: number): void {
    this.push({ type: "checkpoint", id, files });
  }

  /**
   * Live output of one running tool, sent to the clients at most every half second (not saved), and at most
   * the last 4000 characters of each batch, so a chatty build does not flood the page.
   */
  private liveOutput(callId: string): (text: string) => void {
    let pending = "";
    let timer: NodeJS.Timeout | undefined;
    return (text: string) => {
      pending = (pending + text).slice(-4000);
      timer ??= setTimeout(() => {
        timer = undefined;
        const t = pending;
        pending = "";
        if (t) this.push({ type: "tool_output", callId, text: t }, false);
      }, 500);
    };
  }

  /**
   * A media job's progress for one running tool, sent to the clients (not saved): the step and phase at once when they
   * change, a new preview frame at most once a second (frames are small pictures, but a fast sampler sends many).
   */
  private jobProgress(callId: string): (p: JobProgress) => void {
    let lastFrame = 0;
    let last = "";
    return (p: JobProgress) => {
      const now = Date.now();
      const frame = p.preview && now - lastFrame >= 1000 && p.preview.length <= 300_000 ? p.preview : undefined;
      const key = `${p.phase ?? ""}|${p.step ?? ""}|${p.steps ?? ""}`;
      if (!frame && key === last) return;
      if (frame) lastFrame = now;
      last = key;
      const { preview: _drop, ...rest } = p;
      this.push({ type: "tool_progress", callId, progress: { ...rest, ...(frame ? { preview: frame } : {}) } }, false);
    };
  }

  /**
   * Runs one tool now, without a model turn: the chat's inline action buttons under a result ("Upscale",
   * "4 variations", "Import to Unity"). The call goes through the same checks as the model's own (mode, always-ask
   * rules, the approval card), shows as a step in the thread, and the model reads about it on its next turn (through
   * the inbox), so pressing a button spends no tokens.
   *
   * @param name - The tool's name: one of the session's tools, or `opts.extra`'s.
   * @param input - Its arguments.
   * @param opts - `extra`: a tool only the buttons offer (not in the model's list); `times`: how many runs, 1–4
   *   (variations), each a new step.
   * @returns Each run's result.
   * @throws Error while the agent is busy, or for a tool the session does not have.
   */
  async runDirect(name: string, input: Record<string, unknown>, opts: { extra?: AgentTool; times?: number } = {}): Promise<Array<{ ok: boolean; output: string }>> {
    if (this.busy) throw new Error("The agent is still working. Wait for it, or press Stop.");
    if (opts.extra && opts.extra.spec.name !== name) throw new Error("The extra tool's name does not match.");
    if (!opts.extra && !this.tools.has(name)) throw new Error(`There is no tool called "${name}" in this chat.`);
    const had = opts.extra ? this.tools.get(name) : undefined;
    if (opts.extra) this.tools.set(name, opts.extra);
    const changedFrom = this.changes.length;
    const abort = new AbortController();
    this.abort = abort;
    this.repeats.clear();
    this.setStatus("running");
    const results: Array<{ ok: boolean; output: string }> = [];
    try {
      const times = Math.min(4, Math.max(1, Math.round(opts.times ?? 1)));
      for (let i = 0; i < times && !abort.signal.aborted; i++) {
        const id = `direct-${randomUUID()}`;
        const output = await this.execute({ id, name, arguments: { ...input } }, abort.signal);
        const done = this.events.findLast((e) => e.type === "tool_result" && e.callId === id);
        results.push({ ok: done?.type === "tool_result" ? done.ok : false, output });
      }
      if (abort.signal.aborted) this.push({ type: "note", text: "Stopped." });
      this.setStatus("idle");
    } catch (err) {
      if (abort.signal.aborted) {
        this.push({ type: "note", text: "Stopped." });
        this.setStatus("idle");
      } else {
        this.setStatus("error", err instanceof Error ? err.message : String(err));
      }
    } finally {
      if (opts.extra) {
        if (had) this.tools.set(name, had);
        else this.tools.delete(name);
      }
      if (this.abort === abort) this.abort = undefined;
      const said = results.map((r) => `${r.ok ? "ok" : "failed"}: ${r.output.slice(0, 300)}`).join("\n");
      this.inbox.push(`The user pressed a button under a result that ran ${name} ${JSON.stringify(input).slice(0, 300)} without you. ${said || "It was stopped."}`);
      await this.receipt(changedFrom).catch(() => undefined);
      this.onChange?.(this);
    }
    return results;
  }

  private push(e: NewEvent, persist = true): AgentEvent {
    const hold = this.held && (e.type === "tool_call" || e.type === "tool_result" || e.type === "tool_output") ? this.held.get(e.callId) : undefined;
    if (hold) {
      if (persist) hold.push([e, persist]);
      return { ...e, seq: 0, at: new Date().toISOString() } as AgentEvent;
    }
    const event = { ...e, seq: persist ? this.events.length + 1 : 0, at: new Date().toISOString() } as AgentEvent;
    if (persist) this.events.push(event);
    this.emit("event", event);
    if (persist) this.onChange?.(this);
    return event;
  }

  private setStatus(status: AgentStatus, message?: string): void {
    if (status !== this.statusValue) this.statusSince = Date.now();
    this.statusValue = status;
    this.push({ type: "status", status, ...(message ? { message } : {}) }, status === "error");
  }

  private expireUnanswered(): void {
    const answered = new Set(this.events.flatMap((e) => (e.type === "approval_result" ? [e.requestId] : e.type === "answer" ? [e.questionId] : [])));
    for (const e of [...this.events]) {
      if (e.type === "approval_request" && !answered.has(e.requestId)) this.push({ type: "approval_result", requestId: e.requestId, decision: "expired" });
      if (e.type === "question" && !answered.has(e.questionId)) this.push({ type: "answer", questionId: e.questionId, text: "(expired)" });
    }
  }

  /**
   * After the server rejected a malformed answer: ask the same thing once more, and if it breaks again, ask for a
   * plain answer without tools from what the steps already found (so the chat ends with an answer, not an error).
   *
   * @param conversation - What was sent.
   * @param signal - Stops it with the session.
   * @param onText - Streams the new answer.
   * @returns The model's turn.
   */
  private async recoverBrokenFormat(conversation: AgentMessage[], signal: AbortSignal, onText: (delta: string) => void): ReturnType<ModelTurn> {
    this.push({ type: "note", text: "The model wrote a step in a broken format; KesherAI asked it again." });
    try {
      return await this.model({ messages: conversation, tools: this.specs() }, signal, onText);
    } catch (again) {
      if (!BROKEN_FORMAT.test((again as Error).message) || signal.aborted) throw again;
    }
    this.push({ type: "note", text: "It broke again, so it answers from what it already found, without more steps." });
    const plain: AgentMessage = { role: "user", content: "[KesherAI] Your last reply could not be read (a tool call in a broken format). Do not call tools now: answer the user in plain text from what you already found." };
    return await this.model({ messages: [...conversation, plain], tools: [] }, signal, onText);
  }

  /**
   * Asks a teammate model (no tools) and shows its answer in the chat.
   *
   * @param member - The teammate.
   * @param system - Its role prompt.
   * @param content - What it should look at.
   * @param signal - Stops it with the session.
   * @param review - Whether this is a review (marks approval).
   * @returns Its text, or `undefined` if it failed (the work goes on without it).
   */
  private async askTeammate(member: TeamMember, system: string, content: string, signal: AbortSignal, review = false): Promise<string | undefined> {
    try {
      const asked: AgentMessage[] = [{ role: "system", content: system }, { role: "user", content }];
      const r = await member.model({ messages: asked, tools: [] }, signal, () => undefined);
      this.recordUsage(member.modelId, member.role, asked, r);
      const text = r.text.replace(/<think>[\s\S]*?<\/think>/g, "").trim();
      if (!text) return undefined;
      const approved = review ? /^\s*\**APPROVED/i.test(text) : undefined;
      this.push({ type: "teammate", role: member.role, modelId: member.modelId, text, ...(approved !== undefined ? { approved } : {}) });
      return text;
    } catch (err) {
      if (signal.aborted) throw err;
      this.push({ type: "note", text: `The ${member.role} (${member.modelId}) could not answer: ${(err as Error).message}` });
      return undefined;
    }
  }

  /**
   * Records what one model call cost, as reported by the provider or
   * estimated from the text (about 4 characters per token).
   *
   * @param modelId - The model called.
   * @param role - `main`, or a teammate's role.
   * @param sent - Messages sent.
   * @param result - What came back.
   * @param timing - How long until the first word, and how long the writing took (the main model's calls).
   * @param prefix - The stable prefix's size in tokens (the main model's own calls; see watchPrefix).
   */
  private recordUsage(modelId: string, role: "main" | TeamRole, sent: AgentMessage[], result: Awaited<ReturnType<ModelTurn>>, timing?: { waitMs: number; writeMs: number }, prefix?: number): void {
    // What the model really counted: code and Hebrew have fewer characters per token than English prose, so the
    // window is measured with this model's own ratio from now on.
    if (role === "main" && modelId === this.modelId && (result.usage?.inputTokens ?? 0) > 500) this.learnRatio(sizeOf(sent) + JSON.stringify(this.specs()).length, result.usage!.inputTokens!);
    const reported = result.usage?.inputTokens !== undefined && result.usage?.outputTokens !== undefined;
    const input = result.usage?.inputTokens ?? Math.round(sizeOf(sent) / CHARS_PER_TOKEN);
    const output = result.usage?.outputTokens ?? Math.round((result.text.length + JSON.stringify(result.toolCalls).length) / CHARS_PER_TOKEN);
    const cached = result.usage?.cachedTokens;
    const cacheWrite = result.usage?.cacheWriteTokens;
    const ttlMs = result.usage?.cacheTtlMs;
    const cacheTtl = typeof ttlMs === "number" && ttlMs > 0 ? Math.round(ttlMs / 1000) : undefined;
    // What the token budget left out of this call (main model only; teammates get their own short prompts).
    // For comparing before and after a speed change (debug only): each model step's input, cached tokens and time.
    const cachedShare = typeof cached === "number" && cached >= 0 && input > 0 ? Math.round((Math.min(cached, input) / input) * 1000) / 1000 : undefined;
    this.debugOf?.(`step ${this.id} ${role} ${modelId}: input ${input}, cached ${cached ?? "?"}${cachedShare !== undefined ? ` (${Math.round(cachedShare * 100)}%)` : ""}, output ${output}${timing ? `, wait ${timing.waitMs} ms, write ${timing.writeMs} ms` : ""}`);
    const pruned = role === "main" ? Math.round((this.lastPrunedChars + this.lastCappedChars) / this.charsPerToken) : 0;
    this.savedTokens += pruned;
    // The pictures this call carried (S4, the live scene view's per-step image budget: one after-frame by default,
    // a before + after pair on request; older pictures leave the history when new ones come, see send()).
    const images = sent.reduce((n, m) => n + (m.images?.length ?? 0), 0);
    if (images > 0) this.debugOf?.(`step ${this.id} ${role} ${modelId}: ${images} image(s)`);
    this.push({ type: "usage", modelId, role, input, output, estimated: !reported, tools: result.toolCalls.map((c) => c.name), ...(timing ? { waitMs: timing.waitMs, writeMs: timing.writeMs } : {}), ...(typeof cached === "number" && cached >= 0 ? { cached: Math.min(cached, input) } : {}), ...(cachedShare !== undefined ? { cachedShare } : {}), ...(typeof cacheWrite === "number" && cacheWrite > 0 ? { cacheWrite: Math.min(cacheWrite, input) } : {}), ...(cacheTtl ? { cacheTtl } : {}), ...(pruned > 0 ? { pruned } : {}), ...(images > 0 ? { images } : {}), ...(prefix !== undefined ? { prefix, window: this.contextTokens } : {}) });
  }

  /** The stable start of this chat's requests, from the last turn (see PrefixWatch). */
  private readonly prefixWatch = new PrefixWatch();

  /**
   * Checks the stable prefix of a main-model request (the system turn, then the tool list) against the last turn's,
   * and warns the log once per chat when a block changed: the engine's prompt cache is lost from that block on.
   *
   * @param sent - The messages about to be (or just) sent.
   * @returns The prefix's size in tokens (estimated).
   */
  private watchPrefix(sent: AgentMessage[]): number {
    const blocks = { "system prompt": sent[0]?.role === "system" ? sent[0].content : "", tools: JSON.stringify(this.specs()) };
    const changed = this.prefixWatch.check(blocks);
    if (changed.length) this.warnOf?.(`chat ${this.id}: the start of the request changed since the last turn (${changed.join(", ")}), so the prompt cache was read again from there`);
    return prefixTokens(blocks, this.charsPerToken);
  }

  /** Tokens the token budget left out of all main-model calls of this conversation (the usage events' `pruned`). */
  private savedTokens = 0;

  /** Whether the provider projection is on (AgentSessionOptions.observationMasking); off when unset. */
  private readonly observationMasking?: () => boolean;

  /** Whether the provider projection is on for this model call. */
  private masking(): boolean {
    return this.observationMasking?.() === true;
  }

  /** The distill layer's model (AgentSessionOptions.distill); off when unset. */
  private readonly distill?: AgentSessionOptions["distill"];

  /**
   * One tool result through the distill layer (distill.ts): the short answer when the setting is on and the small
   * model gave a good one, else the output unchanged. Records a `distill` event whenever the model was asked.
   *
   * @param call - The tool call.
   * @param output - Its full output.
   * @param signal - Stops the model call.
   */
  private async distilled(call: ToolCall, output: string, signal: AbortSignal): Promise<string> {
    const d = this.distill?.();
    if (!d) return output;
    const goal = this.messages.findLast((m) => isTurnStart(m))?.content ?? "";
    const r = await distillOutput({ id: call.id, tool: call.name, args: call.arguments, output, goal, ask: d.ask, ...(d.minChars ? { minChars: d.minChars } : {}), signal });
    if (r.step) this.push({ type: "distill", callId: call.id, step: r.step, tool: call.name, chars: output.length, kept: r.content.length, ...(r.reason ? { why: r.reason } : {}) });
    return r.content;
  }

  /** Characters the last fitted prompt left out (pruned tool outputs), for the usage event. */
  private lastPrunedChars = 0;

  /** The conversation as the model gets it: older tool results as summary lines, except the ones the user pinned. */
  private pruned(): ReturnType<typeof pruneToolOutputs> {
    return pruneToolOutputs(this.messages, { pinned: pinnedOutputs(this.events) });
  }

  /**
   * Pins one tool result so it is always sent to the model in full (or unpins it). Kept as a `tool_pin` event, so it
   * survives a restart and every device sees it.
   *
   * @param callId - The tool call's id.
   * @param pinned - True to pin, false to unpin.
   * @throws Error when the conversation has no result with that id.
   */
  pinOutput(callId: string, pinned: boolean): void {
    if (!this.messages.some((m) => m.role === "tool" && m.toolCallId === callId)) throw new Error("No such tool result in this chat.");
    this.push({ type: "tool_pin", callId, pinned });
  }

  /** Characters per token for this model, learned from what it reports (see {@link recordUsage}). */
  private charsPerToken = CHARS_PER_TOKEN;

  private learnRatio(chars: number, tokens: number): void {
    if (tokens > 0) this.charsPerToken = Math.min(6, Math.max(1.5, chars / tokens));
  }

  /**
   * What the reviewer sees: the request, the actions taken this request
   * (with short results), and the final answer.
   *
   * @param request - The user's message.
   * @param answer - The worker's final answer.
   * @returns The brief.
   */
  private reviewBrief(request: string, answer: string): string {
    const lastUser = this.messages.map((m) => m.role === "user" && m.content === request).lastIndexOf(true);
    const actions = this.messages
      .slice(lastUser + 1)
      .flatMap((m) =>
        m.role === "assistant" && m.toolCalls?.length
          ? m.toolCalls.map((c) => `- ${c.name} ${JSON.stringify(c.arguments).slice(0, 300)}`)
          : m.role === "tool"
            ? [`  → ${m.content.slice(0, 400).replace(/\s+/g, " ")}`]
            : [],
      )
      .slice(-40)
      .join("\n");
    return `The user's request:\n${this.untrustedUser?.(request) ?? request}\n\nWhat the worker did:\n${actions || "(no tools used)"}\n\nThe worker's answer:\n${answer}`;
  }

  /**
   * The verification state of the current run, from the exit code of the last run_command since the user's message.
   * Only a run that changed files is marked; without a command that reported an exit code it stays `unverified`.
   *
   * @returns The mark and the trimmed log tail, or `undefined` when the run changed no files.
   */
  private verificationOfRun(): { verification: "verified" | "failed" | "unverified"; verificationTail?: string } | undefined {
    const lastUser = this.events.filter((e) => e.type === "user").at(-1);
    const since = this.events.filter((e) => e.seq > (lastUser?.seq ?? -1));
    const changed = since.some((e) => e.type === "tool_result" && e.ok && (e.name === "write_file" || e.name === "edit_file"));
    if (!changed) return undefined;
    const runs = since.filter((e): e is Extract<AgentEvent, { type: "tool_result" }> => e.type === "tool_result" && e.name === "run_command");
    const last = runs.at(-1);
    const m = last ? /Exit code (\d+)\.\s*$/.exec(last.output) : null;
    if (!last || !m) return { verification: "unverified" };
    const tail = last.output.trim().split("\n").slice(-5).join("\n").slice(-400);
    return { verification: m[1] === "0" && last.ok ? "verified" : "failed", verificationTail: tail };
  }

  /**
   * Whether the agent stopped before finishing what the user asked for:
   * it was asked for a program to run (.exe) and did not build one, or it
   * tells the user to save, install or run things itself although it has
   * the tools to do that.
   *
   * @param finalText - The model's last answer.
   * @returns What to tell the model (and a note for the user), or `undefined`.
   */
  private unfinished(finalText: string, nudges: number): { message: string; note: string } | undefined {
    if (this.toolsUnsupported) return undefined;
    const users = this.events.filter((e): e is Extract<AgentEvent, { type: "user" }> => e.type === "user");
    const lastUser = users.at(-1);
    if (!lastUser) return undefined;
    const since = this.events.filter((e) => e.seq > lastUser.seq);
    const built = this.events.some((e) => e.type === "tool_result" && e.name === "build_executable" && e.ok && e.seq > (users.at(-3) ?? lastUser).seq);
    const buildFailed = since.some((e) => e.type === "tool_result" && e.name === "build_executable" && !e.ok);
    // The request may have been made a message or two earlier ("make it an exe" … "continue").
    // A file name that ends in .exe (`tasklist … llama-server.exe`) is not a request for a program.
    const wantsProgram = users.slice(-3).some((u) => /(?<![\w.-])exe\b|\b(into|as|an?|to)\s+\.exe\b|(make|build|create|compile|package|turn|convert|give me|want)\b[^.\n]{0,40}\bexecutable|installer|setup file|installable|איאקסאי|אקסה|קובץ הפעלה|קובץ הרצה|להתקנה|תוכנה שאפשר להתקין/i.test(u.text));
    if (wantsProgram && !built && buildFailed && this.tools.has("build_executable")) {
      return {
        note: "KesherAI asked the model to fix the build and try again.",
        message:
          "[KesherAI] build_executable failed. Read its error, fix the cause yourself (fix the code, install what is missing with install_tool, or use run_command), then call build_executable again. Do not hand the steps to the user.",
      };
    }
    if (wantsProgram && !built && this.tools.has("build_executable")) {
      return {
        note: "KesherAI asked the model to finish: build the program.",
        message:
          "[KesherAI] The user asked for a program they can run (an .exe), and you have not built it yet. Do it now yourself: make sure the .py file is saved with write_file, check Python with check_tools (install it with install_tool if missing), then call build_executable. Do not tell the user to save, install or build anything themselves.",
      };
    }
    void nudges;
    // The model said it would run a check (typecheck, lint, tests) and ended its turn without calling run_command: in an
    // unattended run nothing ran and the run ends there (task inbox, 27.11: "repeating typecheck and lint commands without
    // executing them"). Tell it plainly, once per command.
    const proposed = this.tools.has("run_command") ? proposedCommand(finalText) : undefined;
    if (proposed && !this.nudgedCommands.has(proposed)) {
      this.nudgedCommands.add(proposed);
      return {
        note: `KesherAI told the model that \`${proposed}\` was only written, not run.`,
        message: `[KesherAI] You wrote that you would run \`${proposed}\`, but you did not call run_command, so it did NOT run and you have no result. Call run_command with it now (or say why it cannot run), read its output, fix what it reports, then finish with your report.`,
      };
    }
    const handsOff =
      /save (the|this) (code|file)|copy (the|this) code|open (a |the )?(command prompt|terminal|cmd|powershell)|in (a |the |your )?(terminal|command prompt|cmd)|run:?\s*`?(python|py |node|java|npm|pip|pyinstaller)|pip install|pyinstaller --|run the following|type the following|install python from|שמור את הקוד|העתק את הקוד|פתח (את )?(שורת הפקודה|הטרמינל)|בטרמינל|הקלד|הרץ את הפקודה|הרץ:/i.test(finalText);
    if (handsOff && this.tools.has("run_command")) {
      return {
        note: "KesherAI asked the model to do the steps itself instead of handing them to you.",
        message:
          "[KesherAI] Do not ask the user to save files, install tools, open a terminal or run commands: you can do all of that yourself with write_file, install_tool, run_command and build_executable (the user approves commands). Do the remaining steps now, then summarise what you did and where the result is.",
      };
    }
    return undefined;
  }

  /**
   * What the model would read on the next turn, without calling it: the
   * system prompt, the tools, and each message with its size, marking the
   * ones a summary stands in for. For the context explorer.
   *
   * @returns Sizes in tokens (estimated, about 4 characters each).
   */
  contextView(): ContextView {
    const tok = (chars: number) => Math.ceil(chars / CHARS_PER_TOKEN);
    const system = this.basePrompt();
    const tools = this.specs().map((t) => ({ name: t.name, tokens: tok(JSON.stringify(t).length) }));
    const budget = this.contextTokens * this.charsPerToken - this.systemPrompt.length - JSON.stringify(this.specs()).length - 2000;
    const msgs = shortenOldToolOutputs(this.pruned().messages);
    let cut = 0;
    let summary: string | undefined;
    if (sizeOf(msgs) > budget) {
      cut = Math.max(0, cutPoint(msgs, Math.floor(budget * 0.6)));
      const last = [...this.events].reverse().find((e): e is Extract<AgentEvent, { type: "compacted" }> => e.type === "compacted");
      summary = last?.summary;
    }
    const messages = msgs.map((m, i) => ({
      role: m.role,
      tokens: tok(sizeOf([m])),
      text: m.content.length > 1200 ? `${m.content.slice(0, 900)}\n…\n${m.content.slice(-250)}` : m.content,
      ...(m.toolCalls?.length ? { toolCalls: m.toolCalls.map((c) => c.name) } : {}),
      ...(m.toolName ? { toolName: m.toolName } : {}),
      ...(m.images?.length ? { images: m.images.length } : {}),
      ...(m.content.length !== (this.messages[i]?.content.length ?? 0) ? { shortened: true } : {}),
      ...(m.role === "tool" && (m.content.startsWith(PRUNED_MARK) || m.content.startsWith(SUPERSEDED_MARK)) ? { pruned: true } : {}),
      ...(i < cut ? { summarized: true } : {}),
    }));
    const sent = messages.filter((m) => !m.summarized).reduce((n, m) => n + m.tokens, 0);
    return {
      windowTokens: this.contextTokens,
      system: { tokens: tok(system.length + (cut && summary ? summary.length : 0)), text: system },
      tools,
      messages,
      ...(cut && summary ? { summary } : {}),
      totalTokens: tok(system.length + (cut && summary ? summary.length : 0)) + tools.reduce((n, t) => n + t.tokens, 0) + sent,
    };
  }

  /**
   * The messages to send this turn: everything, or — when it is too long for
   * the model — a summary of the oldest part plus the recent turns in full.
   * The stored conversation is never changed.
   */
  private async fitContext(signal: AbortSignal): Promise<AgentMessage[]> {
    let out = this.viewMessages ? this.fitView(this.viewMessages(this.messages)) : await this.fitContextRaw(signal);
    // The provider projection: deduplicate repeated calls, mask observations outside the newest ten at the
    // task boundary, and stay under 90K tokens on Haiku 5.5 — a copy; the stored history is never changed.
    // Off unless the owner turned it on; tool results it leaves out are opened again with `tool_output`.
    if (this.masking()) {
      const summary = [...this.events].reverse().find((e): e is Extract<AgentEvent, { type: "compacted" }> => e.type === "compacted")?.summary;
      out = projectProviderHistory(out, { pinned: pinnedOutputs(this.events), modelId: this.modelId, summary }).messages;
    }
    // The tool results the model got in full this time (a repeated read is answered with a note only when it did).
    const stored = new Map(this.messages.filter((m) => m.role === "tool" && m.toolCallId).map((m) => [m.toolCallId!, m.content]));
    this.sentInFull = new Set(out.filter((m) => m.role === "tool" && m.toolCallId && stored.get(m.toolCallId) === m.content).map((m) => m.toolCallId!));
    // Local models drift into English after long tool runs: say the user's language again, last thing in the instructions.
    // By the user's own words (a user event), not the model's copy: the gate may have put that copy into English.
    const typed = [...this.events].reverse().find((e): e is Extract<AgentEvent, { type: "user" }> => e.type === "user")?.text ?? [...this.messages].reverse().find((m) => m.role === "user")?.content ?? "";
    const note = languageNote(typed);
    if (note && out[0]?.role === "system") out[0] = { ...out[0], content: `${out[0].content}\n\n${note}` };
    // The system note moves to the top with the chat's context (stabilize), far from the newest step, and steps after
    // English tool results drifted into English (PC, 0.6.526: an English answer, a rewrite and a compaction). So every
    // tool result and every user turn ends with a short reminder. The same text on every message each time, so the
    // engine's prompt cache keeps it. Not while the live translator writes the user's language from English.
    const lang = this.liveTranslate ? undefined : scriptLanguage(typed);
    // The date line leads each user turn, so the turn still ends with the user's words or KesherAI's instruction for
    // them (the steps note, the router's note): sent last, the date made the model skip the task list and answer the
    // date instead of the question (PC chat checks, 0.6.527). Stored messages keep it at the end (see send()).
    const dated = out.map((m) => (m.role === "user" ? { ...m, content: dateFirst(m.content) } : m));
    return this.stabilize(lang ? withLanguageReminder(dated, lang) : dated);
  }

  /**
   * The system prompt for this turn: the caller's, the plan-mode note, and the turn-shape block when the turn has tools
   * that do work (turn-shape.ts).
   */
  private basePrompt(): string {
    const { fixed, rest } = this.promptParts();
    return rest ? `${fixed}\n\n${rest}` : fixed;
  }

  /**
   * The system prompt in two parts: `fixed` (the same in every chat, then the turn-shape block) and `rest` (this
   * chat's own part and the plan-mode note). With `stablePrefix` only `fixed` stays in the system turn.
   */
  private promptParts(): { fixed: string; rest: string } {
    const { fixed, chat } = splitPrompt(this.systemPrompt);
    const shape = offersTodo(this.specs().map((t) => t.name), false) ? `\n\n${TURN_SHAPE_PROMPT}` : "";
    return { fixed: `${fixed}${shape}`, rest: [chat, this.mode === "plan" ? PLAN_NOTE : ""].filter(Boolean).join("\n\n") };
  }

  /**
   * Moves everything after the fixed part of the system turn (the chat's part, a summary, the language note) to the
   * front of the first user message, so the system turn and the tools after it read the same in every chat.
   * Only when `stablePrefix` is on and the first message after the system turn is the user's.
   */
  private stabilize(out: AgentMessage[]): AgentMessage[] {
    const sys = out[0];
    if (!this.stablePrefix?.() || sys?.role !== "system" || out[1]?.role !== "user") return out;
    const { fixed } = this.promptParts();
    if (!sys.content.startsWith(fixed)) return out;
    const rest = sys.content.slice(fixed.length).trim();
    if (!rest) return out;
    return [{ ...sys, content: fixed }, { ...out[1], content: `${CHAT_CONTEXT_OPEN}\n${rest}\n${chatContextLanguage(out[1].content)}\n${CHAT_CONTEXT_CLOSE}\n\n${out[1].content}` }, ...out.slice(2)];
  }

  /**
   * The system prompt and a caller's view of the conversation (viewMessages), its oldest messages left out until it
   * fits the model's window. No summary is made: a summary would read the stored conversation.
   *
   * @param view - The messages to send.
   */
  private fitView(view: AgentMessage[]): AgentMessage[] {
    const system: AgentMessage = { role: "system", content: this.basePrompt() };
    const budget = this.contextTokens * this.charsPerToken - this.systemPrompt.length - JSON.stringify(this.specs()).length - 2000;
    let msgs = view;
    // Cut at a user message, so no answer or tool result is left without what it answers.
    while (msgs.length > 1 && sizeOf(msgs) > budget) {
      const next = msgs.findIndex((m, i) => i > 0 && m.role === "user");
      if (next <= 0) break;
      msgs = msgs.slice(next);
    }
    return [system, ...msgs];
  }

  private async fitContextRaw(signal: AbortSignal): Promise<AgentMessage[]> {
    const system: AgentMessage = { role: "system", content: this.basePrompt() };
    const budget = this.contextTokens * this.charsPerToken - this.systemPrompt.length - JSON.stringify(this.specs()).length - 2000;
    // One tool output may not take more than a quarter of the window (found on the PC: a whole ScriptNodes.tsx read
    // kept a 24K local model over its limit even after the older steps were summarised).
    const cap = Math.max(4000, Math.floor(budget * 0.25));
    // Shortening older outputs saves room but makes a local engine read the conversation again from there: only
    // when the conversation takes more than half the window, and then in steps of 8 messages (see shortenOldToolOutputs).
    // Tool results from before the last two turns go as one summary line each (budget.ts); the line moves per turn.
    const pruned = this.pruned();
    this.lastPrunedChars = pruned.prunedChars;
    const roomy = sizeOf(pruned.messages) <= budget * 0.5;
    const msgs = (roomy ? pruned.messages : shortenOldToolOutputs(pruned.messages, 8, 8)).map((m) =>
      m.role === "tool" && m.content.length > cap
        ? { ...m, content: `${m.content.slice(0, Math.floor(cap * 0.65))}\n… [${m.content.length - Math.floor(cap * 0.95)} characters left out: too long for this model's context. Read the part you need (read_file with offset and limit, or search for it).] …\n${m.content.slice(-Math.floor(cap * 0.3))}` }
        : m,
    );
    // "/compact": the user asked for the earlier part as a summary; it stays in use while the rest fits.
    const pinned = [...this.events].reverse().find((e): e is Extract<AgentEvent, { type: "compacted" }> => e.type === "compacted");
    if (pinned?.manual && pinned.upTo <= msgs.length && sizeOf(msgs.slice(pinned.upTo)) <= budget) {
      // Results the user pinned in the summarised part stay in full after the summary (budget.ts pinnedBefore).
      const pins = pinnedBefore(this.messages.slice(0, pinned.upTo), pinnedOutputs(this.events), Math.max(2000, Math.floor(budget * 0.2)));
      return [{ role: "system", content: `${system.content}\n\nSummary of the earlier part of this conversation (the user still sees all of it):\n${pinned.summary}${pins ? `\n\n${pins}` : ""}` }, ...msgs.slice(pinned.upTo)];
    }
    if (sizeOf(msgs) <= budget) return [system, ...msgs];
    // A long run inside one message (self-work, a big task) cannot be cut at a user message: shorten all but the last
    // tool output instead.
    const tight = shortenOldToolOutputs(msgs, 1);
    // A rewrite of the answer just written needs no summary (a whole extra model pass): shortened outputs do.
    if (this.rewriteStep && sizeOf(tight) <= budget) return [system, ...tight];
    const cut = cutPoint(msgs, Math.floor(budget * 0.6));
    if (cut <= 0) return [system, ...(sizeOf(msgs) > budget ? tight : msgs)];
    const last = [...this.events].reverse().find((e): e is Extract<AgentEvent, { type: "compacted" }> => e.type === "compacted");
    let summary = last && last.upTo === cut ? last.summary : undefined;
    if (!summary) {
      // Summarise what is new since the last summary, together with that summary.
      const from = last && last.upTo < cut ? last.upTo : 0;
      const earlier = last && last.upTo < cut ? `Earlier summary:\n${last.summary}\n\nThen:\n` : "";
      await this.hooks?.preCompact?.("auto").catch(() => undefined);
      try {
        const r = await this.model(
          { messages: [{ role: "system", content: SUMMARY_PROMPT }, { role: "user", content: earlier + transcript(msgs.slice(from, cut), Math.floor(budget * 0.8), this.untrustedUser) }], tools: [] },
          signal,
          () => undefined,
        );
        summary = r.text.trim();
      } catch {
        summary = undefined;
      }
      if (!summary) return [system, ...msgs.slice(cut)];
      this.push({ type: "compacted", upTo: cut, summary });
    }
    const recent = msgs.slice(cut);
    return [{ role: "system", content: `${this.basePrompt()}\n\nSummary of the earlier part of this conversation (the user still sees all of it):\n${summary}` }, ...(sizeOf(recent) > budget * 0.8 ? shortenOldToolOutputs(recent, 1) : recent)];
  }

  /**
   * "/compact" (as Claude Code and Open WebUI): everything before the last message of the user's becomes a summary the
   * model reads instead, to free the context now rather than when it is full. The user still sees the whole chat.
   *
   * @returns The summary.
   * @throws Error while the agent works, when there is nothing earlier to summarise, or when the model gives none.
   */
  async compactNow(): Promise<{ summary: string }> {
    if (this.busy) throw new Error("Wait until the agent is done, then compact.");
    const cut = this.messages.map((m, i) => (m.role === "user" ? i : -1)).filter((i) => i > 0).at(-1) ?? 0;
    const last = [...this.events].reverse().find((e): e is Extract<AgentEvent, { type: "compacted" }> => e.type === "compacted");
    if (cut <= 0 || (last && last.upTo >= cut)) throw new Error("There is nothing earlier to summarise yet.");
    const from = last ? last.upTo : 0;
    const earlier = last ? `Earlier summary:\n${last.summary}\n\nThen:\n` : "";
    const budget = this.contextTokens * this.charsPerToken;
    await this.hooks?.preCompact?.("manual").catch(() => undefined);
    const r = await this.model(
      { messages: [{ role: "system", content: SUMMARY_PROMPT }, { role: "user", content: earlier + transcript(this.messages.slice(from, cut), Math.floor(budget * 0.8), this.untrustedUser) }], tools: [] },
      AbortSignal.timeout(300_000),
      () => undefined,
    );
    const summary = r.text.trim();
    if (!summary) throw new Error("The model gave no summary. Try again.");
    this.push({ type: "compacted", upTo: cut, summary, manual: true });
    return { summary };
  }

  /**
   * Tool search: the tools a message points at are loaded before the model answers, so a local model does not wander
   * looking for them (seen on the PC: asked to "use make_music", it wrote files and tried a skill before find_tools).
   * A tool the message names, one this conversation used before, or one whose own word is in the message ("music" →
   * make_music, "video" → generate_video).
   */
  private loadToolsFor(text: string): void {
    if (!this.toolSearch?.()?.length) return;
    const lower = text.toLowerCase();
    const words = new Set(lower.split(/[^\p{L}\p{N}]+/u).filter(Boolean));
    const used = new Set(this.events.flatMap((e) => (e.type === "tool_call" ? [e.name] : [])));
    for (const name of this.tools.keys()) {
      const own = name.split("_").filter((w) => w.length > 2 && !COMMON_TOOL_WORDS.has(w));
      if (lower.includes(name) || own.some((w) => words.has(w))) this.loadTool(name);
      else if (used.has(name)) this.loadedTools.add(name);
    }
  }

  /**
   * One step of the gate's model: only its own tools are offered, and its answer counts only when it said something or
   * called one of them.
   *
   * @returns The answer, or undefined when the main model should take over.
   */
  private async askGate(gate: { model: ModelTurn; tools: ReadonlySet<string> }, conversation: AgentMessage[], signal: AbortSignal, onText: (text: string) => void): Promise<Awaited<ReturnType<ModelTurn>> | undefined> {
    // Straight from the registry, not specs(): offering the light tools to the gate must not load them into the big
    // model's list (a fallback or a "big" turn then keeps its list, and the engine its prompt cache).
    const tools = sortSpecs([...this.tools.values()].map((t) => t.spec).filter((t) => gate.tools.has(t.name)));
    const r = await gate.model({ messages: gateView(conversation), tools }, signal, onText).catch(() => undefined);
    if (!r || signal.aborted) return undefined;
    if (!r.text.trim() && !r.toolCalls.length) return undefined;
    return r.toolCalls.every((c) => gate.tools.has(c.name) && tools.some((t) => t.name === c.name)) ? r : undefined;
  }

  /**
   * Routing by meaning ({@link AgentSessionOptions.route}) for the message send() just added: its tools are loaded,
   * and the router's note joins that message for the model.
   */
  private async routeMessage(signal: AbortSignal): Promise<void> {
    const text = this.routeText;
    this.routeText = undefined;
    this.gateTurn = undefined;
    this.liveTranslate = undefined;
    if (text === undefined || !this.route) return;
    const r = await this.route(text, signal).catch(() => undefined);
    this.hidden = new Set(r?.hide ?? []);
    this.gateTurn = r?.gate ? { modelId: r.gate.modelId, model: r.gate.model, tools: new Set(r.gate.tools) } : undefined;
    this.liveTranslate = r?.translate;
    if (!r) return;
    // The gate's translation: the model reads the English in place of the user's words (the context after them stays).
    const msg = this.messages.at(-1);
    if (r.input && msg?.role === "user" && typeof msg.content === "string" && msg.content.startsWith(text)) {
      msg.content = r.input + msg.content.slice(text.length);
      this.push({ type: "gate_input", text: r.input });
    }
    // The router's first pick ranks highest (loaded last).
    for (const name of [...r.tools].reverse()) if (this.tools.has(name)) this.loadTool(name);
    if (r.small && sizeOf(this.messages) <= SMALL_TURN_CHARS && !this.messages.at(-1)?.images?.length) this.smallTurn = r.small;
    const last = this.messages.at(-1);
    if (r.note && last?.role === "user") last.content += `\n\n${r.note}`;
  }

  private specs(): ToolSpec[] {
    if (this.toolsUnsupported) return [];
    // By name, not by the order tools were registered (MCP servers and plugins connect in any order), so the tool
    // list, which sits at the top of the prompt, stays the same from turn to turn and the engine keeps its cache.
    const all = sortSpecs([...this.tools.values()].map((t) => t.spec).filter((t) => this.stablePrefix?.() || !this.hidden.has(t.name)));
    const core = this.toolSearch?.();
    const list = latestTodo(this.events);
    const todo = offersTodo(all.map((t) => t.name), !!list?.length && !todoProgress(list).finished) ? [todoSpec] : [];
    // The tools every chat sends come first and never move (the chat template puts them right after the system turn,
    // so they are part of the prompt cache's start); what depends on this chat or message comes after them.
    const always = [askUserSpec, requestAccessSpec];
    const extra = [...todo, ...(this.mode === "plan" ? [presentPlanSpec] : []), ...(this.pruned().ids.length || (this.masking() && this.messages.some((m) => m.role === "tool")) ? [toolOutputSpec] : []), ...(this.messages.some((m) => m.original !== undefined) ? [restoreSpec] : [])];
    if (!core?.length) return [...always, ...all, ...extra];
    // Tool search: the core tools and the ones loaded so far in full; the rest by name only. Loaded tools come after
    // the core ones, so loading one changes only the end of the list.
    const loaded = [...all.filter((t) => core.includes(t.name)), ...all.filter((t) => !core.includes(t.name) && this.loadedTools.has(t.name))];
    // The per-turn cap: past it, the lowest-ranked tools are listed by name in more_tools like the unloaded ones.
    const { keep: full, over } = capTools(loaded, { core, rank: this.toolRank, since: this.rankSince, cap: this.toolCap?.() ?? DEFAULT_TOOL_CAP, keepCore: !!this.stablePrefix?.() });
    this.lastCappedChars = over.length ? JSON.stringify(loaded.filter((t) => over.includes(t.name))).length : 0;
    const rest = all.filter((t) => !full.includes(t));
    const stable = [...always, ...full.filter((t) => core.includes(t.name))];
    const loadedFull = full.filter((t) => !core.includes(t.name));
    if (!rest.length) return [...stable, ...extra, ...loadedFull];
    const short = (d: string) => (d.split(/(?<=\.)\s/)[0] ?? d).slice(0, 90);
    // The catalogue lists every tool, loaded or not (a core tool the cap left out is loaded from it too), so it reads
    // the same on every turn and in every chat, and it sits before what changes (the extras, then the tools loaded for
    // messages): loading a tool then changes only the end of the list, and the engine keeps its cache of what comes
    // before. It used to list only the unloaded tools, after the loaded ones, so every load rewrote it.
    const catalogue = all;
    const find: ToolSpec = {
      name: FIND_TOOLS_TOOL,
      description: `Load more tools before using them (their full instructions come with the next step; the ones already in your list are loaded). Available: ${catalogue.map((t) => `${t.name} (${short(t.description)})`).join("; ")}`,
      inputSchema: { type: "object", properties: { names: { type: "array", items: { type: "string" }, description: "Tool names from the list." } }, required: ["names"] },
    };
    return [...stable, find, ...extra, ...loadedFull];
  }

  /** One turn of an outside agent: its text, steps and approval questions, shown like KesherAI's own. */
  private async runExternal(ext: ExternalAgent): Promise<void> {
    const abort = new AbortController();
    this.abort = abort;
    this.setStatus("running");
    const turn = ++this.turn;
    let text = "";
    const seen = new Set<string>();
    let planShown = "";
    // The outside agent gets the user's words without KesherAI's notes (it has its own clock and language handling).
    const request = withoutNotes([...this.messages].reverse().find((m) => m.role === "user")?.content ?? "");
    const io: ExternalIO = {
      text: (d) => {
        if (!d) return;
        text += d;
        this.push({ type: "assistant_delta", turn, text: d }, false);
      },
      tool: (st) => {
        if (!seen.has(st.id)) {
          seen.add(st.id);
          this.push({ type: "tool_call", callId: st.id, name: st.name, input: st.input ?? {} });
        }
        if (st.ok !== undefined) this.push({ type: "tool_result", callId: st.id, name: st.name, ok: st.ok, output: truncate(st.output ?? ""), ...(st.diff ? { diff: st.diff } : {}) });
      },
      plan: (entries) => {
        const items = planItems(entries);
        const json = JSON.stringify(items);
        if (json === planShown) return;
        planShown = json;
        this.push({ type: "todo", callId: `plan-${turn}`, items });
      },
      approve: async (req) => {
        const requestId = randomUUID();
        // The card's "why" is what the agent said in this turn so far (not an older answer).
        const { decision, feedback } = await new Promise<{ decision: ApprovalDecision; feedback?: string }>((resolve) => {
          this.approvals.set(requestId, resolve);
          this.push({ type: "approval_request", requestId, callId: req.callId, name: req.name, input: {}, preview: req.preview, reason: req.reason, ...(text.trim() ? { purpose: text.trim().slice(-400) } : {}), ...(this.workspace ? { folder: this.workspace } : {}) });
          this.setStatus("waiting");
        });
        this.push({ type: "approval_result", requestId, decision, ...(feedback ? { feedback } : {}) });
        if (!abort.signal.aborted) this.setStatus("running");
        return decision === "allow" || decision === "always" ? decision : "deny";
      },
    };
    try {
      await ext.turn(request, io, abort.signal);
      if (text) {
        this.push({ type: "assistant", turn, text });
        this.messages.push({ role: "assistant", content: text });
        this.lastSaid = text;
      }
      if (abort.signal.aborted) this.push({ type: "note", text: "Stopped." });
      this.setStatus("idle");
    } catch (err) {
      if (abort.signal.aborted) {
        this.push({ type: "note", text: "Stopped." });
        this.setStatus("idle");
      } else this.setStatus("error", err instanceof Error ? err.message : String(err));
    } finally {
      if (this.abort === abort) this.abort = undefined;
      this.onChange?.(this);
    }
  }

  private async run(): Promise<void> {
    if (this.external) return this.runExternal(this.external);
    const changedFrom = this.changes.length;
    const abort = new AbortController();
    this.abort = abort;
    this.setStatus("running");
    const stats = { steps: 0, calls: 0, parallel: 0, from: Date.now() };
    // Stop hooks: how many times a hook sent the agent back to work for this message, and whether the hook ran at all.
    let stopContinues = 0;
    let stopRan = false;
    try {
      // UserPromptSubmit hooks: one may refuse the message, or add text for the model to see with it.
      const typed = typedByUser(withoutNotes([...this.messages].reverse().find((m) => m.role === "user")?.content ?? ""));
      const submitted = typed && this.hooks?.userPrompt ? await this.hooks.userPrompt(typed) : undefined;
      if (submitted?.block) {
        this.push({ type: "note", text: submitted.block });
        this.setStatus("idle");
        return;
      }
      if (submitted?.context) {
        const last = this.messages[this.messages.length - 1];
        if (last?.role === "user") last.content += `\n\n${submitted.context}`;
      }
      let nudges = 0;
      // A turn cut off at the token limit gets one nudge to answer briefly (see `truncated` below).
      let cutNudged = false;
      // The turn-shape rewrite (turn-shape.ts) is asked for once per message.
      let reshaped = false;
      // The finish-the-job nudges (open todo steps, "act, don't ask"): each kind once per message.
      const finishUsed = new Set<string>();
      // Whether this message's first output already started a tool (to record a start with no sentence before it).
      let firstOutputSeen = false;
      // The says-first nudge (turn-shape.ts sayFirstNudge): asked at most once per message.
      let sayNudged = false;
      // An empty step (only thinking, or nothing at all) is asked once for the answer (see EMPTY_ANSWER_NUDGE).
      let emptyAsked = false;
      // A step cut off while thinking is asked again; only when that one is cut off too does the message fail.
      let thinkingCut = false;
      let reviews = 0;
      const team = this.team?.() ?? [];
      const planner = team.find((m) => m.role === "planner");
      const reviewer = team.find((m) => m.role === "reviewer");
      const request = [...this.messages].reverse().find((m) => m.role === "user")?.content ?? "";
      await this.routeMessage(abort.signal);
      if (planner) {
        const plan = await this.askTeammate(planner, PLANNER_PROMPT, `The user's request:\n${request}`, abort.signal);
        if (plan) this.messages.push({ role: "user", content: `(A plan from your teammate ${planner.modelId}; follow it where it makes sense, the user's words come first.)\n${plan}` });
      }
      this.failures.clear();
      const there = await this.runDelegated(abort.signal, stats);
      if (there.done) return;
      for (let step = there.steps; step < this.maxSteps; step++) {
        abort.signal.throwIfAborted();
        const turn = ++this.turn;
        stats.steps++;
        // Background helpers that ended since the last turn: their reports go in before the model is asked.
        if (this.inbox.length) this.messages.push({ role: "user", content: `[KesherAI] ${this.inbox.splice(0).join("\n\n")}` });
        // Steering (chat-queue.ts): messages the user sent during this turn to change its course go in before the next step.
        if (step > 0) this.injectSteers();
        // The last step of a helper: no tools, only the report.
        const lastStep = this.finalStepReport && step === this.maxSteps - 1;
        if (lastStep) this.messages.push({ role: "user", content: "[KesherAI] This is your last step: no more tools. Write your report now, from what you found." });
        const conversation = await this.fitContext(abort.signal);
        this.rewriteStep = false;
        let result: Awaited<ReturnType<ModelTurn>>;
        // Reading (until the first word) and writing are timed apart: a long prompt on a big model can take half a
        // minute to read and then write fast, and one number for both made a 47 tokens/s model show "2.3 tok/s".
        const askedAt = Date.now();
        let firstAt = 0;
        const onText = (text: string) => {
          if (!firstAt) firstAt = Date.now();
          this.push({ type: "assistant_delta", turn, text }, false);
        };
        // A simple turn: the smaller model answers first, with no tools; when it fails or says nothing, the main one does.
        const small = step === 0 && !lastStep ? this.smallTurn : undefined;
        this.smallTurn = undefined;
        const quick = small ? await small.model({ messages: conversation, tools: [] }, abort.signal, onText).then((r) => (r.text.trim() && !r.toolCalls.length ? r : undefined), () => undefined) : undefined;
        // The gate's turn: its small model with only its light tools; anything else (a failure, nothing said, a tool
        // outside its set, too many steps) hands the rest of the message to the main model.
        const gate = !quick && !lastStep && step < GATE_MAX_STEPS ? this.gateTurn : undefined;
        if (this.gateTurn && !gate) this.gateTurn = undefined;
        const gated = gate ? await this.askGate(gate, conversation, abort.signal, onText) : undefined;
        if (gate && !gated) this.gateTurn = undefined;
        // The live translator: each finished sentence of the main model's answer, put into the user's language now.
        const live = !quick && !gated && this.liveTranslate ? new LiveTranslation(this.liveTranslate, (text) => this.push({ type: "translated_delta", turn, text }, false), abort.signal) : undefined;
        const write = live ? (text: string) => (onText(text), live.push(text)) : onText;
        // STATELESS RETRY BOUNDARY: All retries below wrap ONLY the stateless LLM completion call (this.model).
                  // Tool executions (shell, file, git mutations) happen AFTER this try/catch block and are NEVER re-run
                  // on retry. Retries here are safe because they only re-invoke the model with the same or adjusted
                  // conversation context; no side effects occur until tool execution begins below.
                  try {
                    result = quick ?? gated ?? (await this.model({ messages: conversation, tools: lastStep ? [] : this.specs() }, abort.signal, write));
                  } catch (err) {
          if (CUT_WHILE_THINKING.test((err as Error).message) && !thinkingCut && !lastStep && !abort.signal.aborted) {
            thinkingCut = true;
            this.push({ type: "note", text: "The model ran out of room while thinking; it was asked to answer briefly." });
            this.messages.push({ role: "user", content: CUT_OFF_NUDGE });
            continue;
          }
          // Too long for the model after all (the estimate is in characters; a local server may share its context between
          // chats): take the server's own numbers, make the window smaller and send a shorter conversation once.
          // llama.cpp also answers just "Context size has been exceeded." (found on the PC: a chat from Lichii, after two web searches).
          let over = /request \((\d+) tokens\) exceeds the available context size \((\d+) tokens\)|exceeds? (?:the )?(?:maximum )?context (?:length|size|window)|context (?:size|length|window) (?:has been |was )?exceeded/i.exec((err as Error).message);
          if (over && !abort.signal.aborted && this.contextTokens > 2000) {
            let sentChars = sizeOf(conversation) + JSON.stringify(this.specs()).length;
            // Up to two tries: learn the model's real characters per token from its own count, then fit again.
            for (let attempt = 0; over && attempt < 2; attempt++) {
              const sent = Number(over[1] ?? 0);
              const room = Number(over[2] ?? 0);
              if (sent) this.learnRatio(sentChars, sent);
              if (room) this.contextTokens = Math.min(this.contextTokens, Math.floor(room * 0.9));
              else this.contextTokens = Math.max(2000, Math.floor(this.contextTokens * 0.7));
              if (attempt === 0) this.push({ type: "note", text: `The conversation was too long for the model; KesherAI shortened it (older steps are summarised) and tried again.` });
              const shorter = await this.fitContext(abort.signal);
              sentChars = sizeOf(shorter) + JSON.stringify(this.specs()).length;
              try {
                result = await this.model({ messages: shorter, tools: this.specs() }, abort.signal, onText);
                over = null;
              } catch (again) {
                over = /request \((\d+) tokens\) exceeds the available context size \((\d+) tokens\)|context (?:size|length|window) (?:has been |was )?exceeded/i.exec((again as Error).message);
                if (!over || attempt === 1) throw again;
              }
            }
            result = result!;
          } else if (BROKEN_FORMAT.test((err as Error).message) && !abort.signal.aborted) {
            result = await this.recoverBrokenFormat(conversation, abort.signal, onText);
          } else
          // Many local models reject the `tools` field. Retry once without tools.
          if (!this.toolsUnsupported && !this.toolsWorked && /tool|function/i.test((err as Error).message) && !abort.signal.aborted) {
            this.toolsUnsupported = true;
            this.toolsRefusal = (err as Error).message.replace(/\s+/g, " ").slice(0, 200);
            this.push({ type: "note", text: "This model does not support tools, so it will answer without them (no files, commands or images)." });
            result = await this.model({ messages: conversation, tools: [] }, abort.signal, onText);
          } else throw err;
        }
        thinkingCut = false;
        result = await this.repairBrokenArguments(result, conversation, abort.signal, onText);
        if (!quick && !gated && result.toolCalls.length) this.toolsWorked = true;
        // One id per call over the whole conversation, whatever the server numbers them (call-ids.ts).
        if (result.toolCalls.length) result = { ...result, toolCalls: uniqueCallIds(this.messages, result.toolCalls) };
        // The main model's own call (not the quick or gate model, not the tool-less last step): watch its stable prefix.
        const prefix = !quick && !gated && !lastStep ? this.watchPrefix(conversation) : undefined;
        this.recordUsage(quick && small ? small.modelId : gated && gate ? gate.modelId : this.modelId, "main", conversation, result, firstAt ? { waitMs: firstAt - askedAt, writeMs: Date.now() - firstAt } : undefined, prefix);
        // The turn hit the token limit (a thinking model that reasoned without end): its tool call, if any, is cut
        // off. Ask once for a brief answer or the next step instead of running a broken call.
        if (result.truncated && !cutNudged && !abort.signal.aborted) {
          cutNudged = true;
          this.push({ type: "note", text: "The model ran out of room while thinking; it was asked to answer briefly." });
          if (result.text.trim()) this.messages.push({ role: "assistant", content: result.text });
          this.messages.push({ role: "user", content: CUT_OFF_NUDGE });
          continue;
        }
        // "One short sentence before the first tool" (turn-shape.ts): a local model that starts with a bare tool call is
        // asked once more, before the call runs. Only the first step, only when "Keep answers short like Claude" applies.
        if (!firstOutputSeen && !sayNudged && step === 0 && !quick && !gated && !lastStep && !abort.signal.aborted && this.shortAnswers?.() && needsSayFirst(result.text, result.toolCalls.map((c) => c.name))) {
          sayNudged = true;
          // A job in several steps that did not start with the list is asked again whole (the list comes first). Any
          // other first step keeps its tool calls: a short side question gets the sentence, the calls then run (no
          // second write of the arguments, which for write_file is the whole file).
          if (this.manySteps && !result.toolCalls.some((c) => c.name === TODO_TOOL)) {
            this.messages.push({ role: "user", content: SAY_FIRST_STEPS_NUDGE });
            continue;
          }
          const sayAt = Date.now();
          const said = await this.model({ messages: [...conversation, { role: "user", content: SAY_ONLY_NUDGE }], tools: this.specs() }, abort.signal, onText).catch(() => undefined);
          if (said) this.recordUsage(this.modelId, "main", conversation, said, { waitMs: Date.now() - sayAt, writeMs: 0 });
          const sentence = said ? cleanSaid(said.text) : undefined;
          if (sentence) result = { ...result, text: sentence };
        }
        // Nothing the user can see and no tool call (a step that was only thinking, or empty): the turn must never end
        // silently (seen on the PC: a Hebrew request got 81 tokens out, no text, no call, and the chat went idle).
        // Asked once more for the answer; still nothing → a clear note instead of silence.
        if (!result.text.trim() && !result.toolCalls.length && !abort.signal.aborted) {
          if (!emptyAsked) {
            emptyAsked = true;
            this.push({ type: "note", text: EMPTY_ANSWER_RETRY_NOTE });
            this.messages.push({ role: "user", content: EMPTY_ANSWER_NUDGE });
            continue;
          }
          this.push({ type: "note", text: EMPTY_ANSWER_NOTE });
          this.setStatus("idle");
          return;
        }
        if (!firstOutputSeen) {
          firstOutputSeen = true;
          // Recorded only, nothing is injected: a tool turn that starts with no sentence before its first tool.
          if (silentToolStart(result.text, result.toolCalls.length)) this.silentStarts++;
        }
        let shown = result.text;
        // The final answer without links the app cannot open (invented players and file addresses).
        // Each step that only changes how the answer is shown has a deadline (found 13.12: a routine's answer came 2.5 h
        // after the model gave it, every day; on a deadline or Stop the answer is shown as the model wrote it).
        if (result.toolCalls.length === 0 && shown) shown = (await settleWithin(neutralizeLinks(shown, this.assetExists), ANSWER_STEP_MS, abort.signal)) ?? shown;
        // The live translation of the final answer (the English original stays attached); a failed one falls back to polishAnswer.
        const translated = live && result.toolCalls.length === 0 && shown.trim() && !abort.signal.aborted ? await settleWithin(live.finish(), ANSWER_STEP_MS, abort.signal) : undefined;
        if (translated) shown = translated;
        // The final answer (no more tool calls) in the user's language, when the model wrote it in another one.
        if (!translated && !gated && result.toolCalls.length === 0 && shown.trim() && this.polishAnswer && !abort.signal.aborted) {
          const asked = [...this.messages].reverse().find((m) => m.role === "user");
          const userText = typeof asked?.content === "string" ? withoutNotes(asked.content) : "";
          const better = await settleWithin(this.polishAnswer(shown, userText, abort.signal), ANSWER_STEP_MS, abort.signal);
          if (better) shown = better;
        }
        const check = result.toolCalls.length === 0 && !gated ? this.verificationOfRun() : undefined;
        if (shown) this.push({ type: "assistant", turn, text: shown, ...(shown !== result.text ? { original: result.text } : {}), ...(gated ? { by: "gate" as const } : {}), ...(check ?? {}) });
        this.lastSaid = result.text.trim();
        this.messages.push({ role: "assistant", content: result.text, ...(result.toolCalls.length ? { toolCalls: result.toolCalls } : {}) });
        // The gate's final answer stands as it is: no nudges, rewrites or review (they are for the main model's work).
        if (result.toolCalls.length === 0 && gated) {
          this.gateTurn = undefined;
          this.setStatus("idle");
          return;
        }
        if (result.toolCalls.length === 0) {
          const nudge = nudges >= 3 ? undefined : this.unfinished(result.text, nudges);
          if (nudge) {
            // Local models often stop and tell the user to do the rest. Send them back to work (up to three times).
            nudges++;
            this.push({ type: "note", text: nudge.note });
            this.messages.push({ role: "user", content: nudge.message });
            continue;
          }
          // "Keep answers short like Claude": one rewrite, local models only, when the answer recaps its steps at
          // length or is in the wrong script (the checks cost no model call).
          const shape = !reshaped && !abort.signal.aborted ? this.shortAnswers?.() : undefined;
          // Same setting: a final answer with open `todo` steps, or one that only asks permission, is sent back once.
          if (this.shortAnswers?.()) {
            const lastUser = this.events.filter((e) => e.type === "user").at(-1);
            const asked = [...this.messages].reverse().find((m) => m.role === "user" && !(typeof m.content === "string" && m.content.startsWith("[KesherAI]")));
            const finish = finishFollowUp({
              answer: shown,
              userText: typeof asked?.content === "string" ? withoutNotes(asked.content) : "",
              todo: latestTodo(this.events),
              askedUser: this.events.some((e) => e.type === "tool_call" && e.name === ASK_USER_TOOL && e.seq > (lastUser?.seq ?? -1)),
              used: finishUsed,
              skip: abort.signal.aborted || step >= this.maxSteps - 1,
              madeFile: this.events.some((e) => e.type === "tool_call" && e.name === "write_file" && e.seq > (lastUser?.seq ?? -1)),
              sentFile: this.events.some((e) => e.type === "tool_call" && e.name === "send_file" && e.seq > (lastUser?.seq ?? -1)),
              canSend: !!this.sendMadeFiles?.() && this.tools.has("send_file") && !this.hidden.has("send_file"),
            });
            if (finish) {
              finishUsed.add(finish.kind);
              this.push({ type: "note", text: finish.kind === "open-steps" ? "The task list still has open steps: the agent was asked to continue once." : finish.kind === "send-file" ? "The file was made but not sent to the chat: the agent was asked to send it." : "The agent asked for permission for work you already asked for: it was told to do it." });
              // send_file is not a core tool: load it now so the model can call what it is asked to call.
              if (finish.kind === "send-file") this.loadTool("send_file");
              this.messages.push({ role: "user", content: finish.message });
              continue;
            }
          }
          if (shape) {
            const asked = [...this.messages].reverse().find((m) => m.role === "user" && !(typeof m.content === "string" && m.content.startsWith("[KesherAI]")));
            const fix = shapeFollowUp(shown, typeof asked?.content === "string" ? withoutNotes(asked.content) : "", shape.maxLines);
            if (fix) {
              reshaped = true;
              this.rewriteStep = true;
              this.push({ type: "note", text: fix.kind === "hebrew" ? "The answer was not in Hebrew: asked to rewrite it once." : "The answer was long and listed its steps: asked to shorten it once." });
              this.messages.push({ role: "user", content: fix.message });
              continue;
            }
          }
          if (reviewer && reviews < 2) {
            reviews++;
            const review = await this.askTeammate(reviewer, REVIEWER_PROMPT, this.reviewBrief(request, result.text), abort.signal, true);
            if (review && !/^\s*\**APPROVED/i.test(review)) {
              this.messages.push({ role: "user", content: `Your teammate ${reviewer.modelId} reviewed your answer and found problems. Fix them (use your tools), then answer the user again:\n${review}` });
              continue;
            }
          }
          if (this.hooks?.stop && !abort.signal.aborted && stopContinues < 2) {
            stopRan = true;
            const again = await this.hooks?.stop?.(stopContinues > 0).catch(() => undefined);
            if (again) {
              stopContinues++;
              this.push({ type: "note", text: "A plugin's Stop hook asked the agent to continue." });
              this.messages.push({ role: "user", content: `[KesherAI] A plugin's Stop hook asks you to keep working before you finish: ${again}` });
              continue;
            }
          }
          this.setStatus("idle");
          return;
        }
        await this.runCalls(result.toolCalls, abort.signal, stats);
        this.onChange?.(this);
      }
      this.push({ type: "note", text: `Stopped after ${this.maxSteps} steps. Send a message to let it continue.` });
      this.setStatus("idle");
    } catch (err) {
      if (abort.signal.aborted) {
        this.push({ type: "note", text: "Stopped." });
        this.setStatus("idle");
      } else {
        this.setStatus("error", err instanceof Error ? err.message : String(err));
      }
    } finally {
      if (this.abort === abort) this.abort = undefined;
      this.debugOf?.(`turn ${this.id}: ${stats.steps} steps, ${stats.calls} tool calls (${stats.parallel} steps run side by side), ${((Date.now() - stats.from) / 1000).toFixed(1)} s`);
      await this.receipt(changedFrom).catch(() => undefined);
      if (!abort.signal.aborted && !stopRan) await this.hooks?.stop?.(false).catch(() => undefined);
      this.onChange?.(this);
    }
  }

  /** Runs one step's tool calls and puts their results into the conversation. */
  private async runCalls(calls: ToolCall[], signal: AbortSignal, stats: { calls: number; parallel: number }): Promise<void> {
    stats.calls += calls.length;
    const limit = this.parallelStep(calls);
    let outputs: string[] | undefined;
    if (limit) {
      stats.parallel++;
      outputs = await this.executeTogether(calls, limit, signal);
    }
    for (const [i, call] of calls.entries()) {
      this.pendingImages = undefined;
      const raw = outputs ? outputs[i]! : await this.execute(call, signal);
      // Long command output goes to the small local model first, when the setting is on (distill.ts).
      const output = await this.distilled(call, raw, signal);
      const images = this.pendingImages as Array<{ mimeType: string; data: string }> | undefined;
      if (images) {
        // Screenshots are big: only the newest one stays in the conversation.
        for (const m of this.messages) if (m.images) delete m.images;
      }
      // While the `todo` list has open steps, its short state ends each tool result (recitation for small models).
      const open = call.name !== TODO_TOOL && this.shortAnswers?.() ? todoOpenLine(latestTodo(this.events)) : undefined;
      this.messages.push({ role: "tool", toolCallId: call.id, toolName: call.name, content: open ? `${output}\n\n${open}` : output, ...(images ? { images } : {}), ...(output !== raw ? { original: raw } : {}) });
      // The loop guard (from Microsoft's TokenEconomizer): the same step failing the same way three times gets one
      // note to stop and change course, instead of the model trying it again (small local models do).
      const key = failureKey(call.name, output);
      if (key) {
        const n = (this.failures.get(key) ?? 0) + 1;
        this.failures.set(key, n);
        if (n === 3) {
          this.push({ type: "note", text: "The same step failed the same way three times: the agent was told to change course." });
          this.messages.push({ role: "user", content: `[KesherAI] ${call.name} has now failed the same way three times (${key.split("|")[1]}). Do not run it again unchanged. Read the error, check what you assumed (open the file, list the folder, look up the API), then try a different approach, or tell the user what blocks you.` });
        }
      }
    }
  }

  /**
   * The same loop run by the other side (delegated-turn.ts): it asks the model and says what comes next; this session
   * fits the context, runs the tools and keeps the chat, as in {@link run}. Turns with what only this loop does (a
   * team, a small or gate model, live translation, a stop hook) do not go there.
   *
   * @returns Whether the turn ended there; else how many of its steps are used and this loop goes on.
   */
  private async runDelegated(signal: AbortSignal, stats: { steps: number; calls: number; parallel: number }): Promise<{ done: boolean; steps: number }> {
    const delegate = this.smallTurn || this.gateTurn || this.liveTranslate || this.hooks?.stop || this.team?.().length || this.maxSteps < 1 ? undefined : this.delegateOf?.();
    const here = { done: false, steps: 0 };
    if (!delegate) return here;
    const shape = this.shortAnswers?.();
    const link = await delegate
      .start({ maxSteps: this.maxSteps, finalStepReport: this.finalStepReport, ...(shape ? { shortAnswers: shape.maxLines } : {}), sendFiles: !!this.sendMadeFiles?.() && this.tools.has("send_file") && !this.hidden.has("send_file"), manySteps: this.manySteps, tools: [...this.tools.keys()] })
      .catch(() => undefined);
    if (!link) return here;
    const stop = () => link.cancel();
    signal.addEventListener("abort", stop, { once: true });
    let steps = 0;
    let turn = this.turn;
    let conversation: AgentMessage[] = [];
    let answer: unknown;
    // What the other side asked for and was not done yet, when it is lost: the calls of the last answer.
    let open: ToolCall[] = [];
    let finished = false;
    // An answer already shown whose message has not come yet: kept if the other side is lost now, so the model is not
    // asked for it (and it is not shown) a second time.
    let unsaved: string | undefined;
    try {
      lost: for (;;) {
        signal.throwIfAborted();
        const items = await link.next(answer);
        answer = undefined;
        signal.throwIfAborted();
        if (!items) break;
        for (const item of items) {
          // A model call is over: the engine is free again.
          if (item.reply || item.message || item.ask?.kind === "tools") delegate.release();
          if (item.delta !== undefined) {
            delegate.wrote();
            this.push({ type: "assistant_delta", turn, text: item.delta }, false);
          } else if (item.message) {
            this.messages.push(item.message);
            if (item.message.role === "assistant") {
              unsaved = undefined;
              this.lastSaid = item.message.content.trim();
              open = item.message.toolCalls ?? [];
              finished = !open.length;
            } else finished = false;
          } else if (item.load !== undefined) this.loadTool(item.load);
          else if (item.event) {
            const e = item.event;
            if (e.type === "note" && typeof e.text === "string") {
              if (e.text.startsWith("This model does not support tools")) this.toolsUnsupported = true;
              this.push({ type: "note", text: e.text });
            } else if (e.type === "assistant" && typeof e.text === "string") {
              unsaved = e.text;
              await this.delegatedAnswer(turn, e.text, open.length === 0, signal);
            }
          } else if (item.reply) {
            const { reply, extra, waitMs, writeMs } = item.reply;
            delegate.answered(reply.text.length, writeMs);
            const last = this.finalStepReport && steps === this.maxSteps;
            this.recordUsage(this.modelId, "main", conversation, reply, waitMs !== undefined && writeMs !== undefined ? { waitMs, writeMs } : undefined, last || extra ? undefined : this.watchPrefix(conversation));
            // The calls of this answer: the message that follows says so too.
            if (!extra) open = reply.toolCalls;
          } else if (item.ask?.kind === "step") {
            steps++;
            stats.steps++;
            turn = ++this.turn;
            if (this.inbox.length) this.messages.push({ role: "user", content: `[KesherAI] ${this.inbox.splice(0).join("\n\n")}` });
            if (steps > 1) this.injectSteers();
            conversation = await this.fitContext(signal);
            this.rewriteStep = false;
            const prepared = await delegate.prepare(conversation, item.ask.last ? [] : this.specs(), signal).catch(() => undefined);
            if (!prepared) {
              steps--;
              stats.steps--;
              this.turn--;
              break lost;
            }
            // What the nudges read: from the user's last message, or the task list when it is older.
            const user = this.events.findLastIndex((e) => e.type === "user" && !e.steered);
            const todo = this.events.findLastIndex((e) => e.type === "todo");
            const from = Math.max(0, todo < 0 ? user : Math.min(user, todo));
            answer = { messages: this.messages, events: this.events.slice(from), ...prepared };
            open = [];
            finished = false;
          } else if (item.ask?.kind === "again") {
            // The asked-for sentence is a call of its own, as in run(): its turn at the engine too.
            answer = { ok: await delegate.again(signal).catch(() => false) };
          } else if (item.ask?.kind === "tools") {
            open = [];
            await this.runCalls(item.ask.calls, signal, stats);
            this.onChange?.(this);
            answer = {};
          } else if (item.end) {
            if (!item.end.ok) {
              delegate.failed(item.end.error ?? "");
              break lost;
            }
            this.setStatus("idle");
            return { done: true, steps };
          }
        }
      }
    } finally {
      signal.removeEventListener("abort", stop);
      link.cancel();
      delegate.release();
      // Stopped between the two: the shown answer stays in the conversation (without calls that never ran).
      if (unsaved !== undefined && signal.aborted) this.messages.push({ role: "assistant", content: unsaved });
    }
    if (unsaved !== undefined) {
      this.lastSaid = unsaved.trim();
      this.messages.push({ role: "assistant", content: unsaved, ...(open.length ? { toolCalls: open } : {}) });
      finished = !open.length;
    }
    // Lost on the way: what was already answered is not asked again, and calls not run yet run here.
    if (finished) {
      this.setStatus("idle");
      return { done: true, steps };
    }
    const last = this.messages.at(-1);
    if (last?.role === "assistant" && last.toolCalls?.length) await this.runCalls(last.toolCalls, signal, stats);
    return { done: false, steps };
  }

  /** The other side's answer text, shown as {@link run} shows it. */
  private async delegatedAnswer(turn: number, text: string, final: boolean, signal: AbortSignal): Promise<void> {
    let shown = text;
    if (final && shown) shown = (await settleWithin(neutralizeLinks(shown, this.assetExists), ANSWER_STEP_MS, signal)) ?? shown;
    if (final && shown.trim() && this.polishAnswer && !signal.aborted) {
      const asked = [...this.messages].reverse().find((m) => m.role === "user");
      const better = await settleWithin(this.polishAnswer(shown, typeof asked?.content === "string" ? withoutNotes(asked.content) : "", signal), ANSWER_STEP_MS, signal);
      if (better) shown = better;
    }
    const check = final ? this.verificationOfRun() : undefined;
    if (shown) this.push({ type: "assistant", turn, text: shown, ...(shown !== text ? { original: text } : {}), ...(check ?? {}) });
  }

  /**
   * After a run that changed files, a receipt (as Cursor's "Review changes"): each file with the lines added and removed,
   * and "Undo all" for the run. The files as they were before are kept in the undo store.
   */
  private async receipt(from: number): Promise<void> {
    const made = this.changes.slice(from);
    if (!made.length) return;
    const first = new Map<string, string | null>();
    for (const c of made) if (!first.has(c.path)) first.set(c.path, c.before);
    const shown: Array<{ path: string; kind: "new" | "changed" | "deleted"; added: number; removed: number }> = [];
    const kept: RunFiles = { files: [] };
    for (const [path, before] of first) {
      const now = await readFile(path, "utf8").catch(() => null);
      if (now === before) continue;
      const { added, removed } = lineDelta(before ?? "", now ?? "");
      shown.push({ path: this.workspace ? displayPath(this.workspace, path) : path, kind: before === null ? "new" : now === null ? "deleted" : "changed", added, removed });
      kept.files.push({ path, before, after: print(now) });
    }
    if (!shown.length) return;
    const run = randomUUID().slice(0, 8);
    this.runs.set(run, kept);
    await this.undoStore?.save(run, kept).catch(() => undefined);
    this.push({ type: "receipt", run, files: shown });
  }

  /**
   * Every change of a run in one place (the receipt's "Review", like Zed's multibuffer): each file's diff from before
   * the run to after it, in the run's order. Large diffs are cut so the page stays light.
   *
   * @param run - The id on the run's receipt.
   */
  async runDiff(run: string): Promise<Array<{ path: string; diff: string }>> {
    const kept = this.runs.get(run) ?? (await this.undoStore?.load(run).catch(() => undefined));
    if (!kept) throw new Error("This run's earlier files are no longer kept.");
    const show = (p: string) => (this.workspace ? displayPath(this.workspace, p) : p);
    let room = 400_000;
    const out: Array<{ path: string; diff: string }> = [];
    for (const f of kept.files) {
      // Before the run (kept) to the file as it is now (only a fingerprint of "after" is kept).
      const now = await readFile(f.path, "utf8").catch(() => "");
      const d = makeDiff(show(f.path), f.before, now);
      const diff = d.length > room ? `${d.slice(0, Math.max(0, room))}\n… (cut: the diff is too long to show here)` : d;
      room = Math.max(0, room - diff.length);
      out.push({ path: show(f.path), diff });
    }
    return out;
  }

  /**
   * Puts back every file a run changed, as it was before the run. A file changed since (by the user or a later run)
   * is not touched unless `force`: its name comes back in `conflicts`.
   *
   * @param run - The id on the run's receipt.
   * @throws Error while the agent is busy, or when the run's files are no longer kept.
   */
  async undoRun(run: string, force = false, only?: string): Promise<{ files: string[]; conflicts: string[] }> {
    if (this.busy) throw new Error("Stop the agent before undoing.");
    const kept = this.runs.get(run) ?? (await this.undoStore?.load(run).catch(() => undefined));
    if (!kept) throw new Error("This run's earlier files are no longer kept.");
    const show = (p: string) => (this.workspace ? displayPath(this.workspace, p) : p);
    // One file of the run (its receipt's "undo" on that file, like Cursor's per-file reject), or all of them.
    const chosen = only === undefined ? kept.files : kept.files.filter((f) => show(f.path) === only);
    if (only !== undefined && !chosen.length) throw new Error("That file is not part of this run.");
    const there = await this.undoElsewhere(run, kept, { paths: chosen.map((f) => f.path), force });
    const conflicts: string[] = there ? there.conflicts.map(show) : [];
    if (!there) for (const f of chosen) if (print(await readFile(f.path, "utf8").catch(() => null)) !== f.after) conflicts.push(show(f.path));
    if (conflicts.length && !force) return { files: [], conflicts };
    if (!there) {
      for (const f of chosen) {
        if (f.before === null) await rm(f.path, { force: true });
        else await writeFile(f.path, f.before, "utf8");
      }
    }
    const paths = new Set(chosen.map((f) => f.path));
    this.changes = this.changes.filter((c) => !paths.has(c.path));
    const left = kept.files.filter((f) => !paths.has(f.path));
    if (left.length) {
      const rest = { ...kept, files: left };
      this.runs.set(run, rest);
      if (!there) await this.undoStore?.save(run, rest).catch(() => undefined);
    } else {
      this.runs.delete(run);
      if (!there) await this.undoStore?.remove(run).catch(() => undefined);
    }
    const files = chosen.map((f) => show(f.path));
    this.push({ type: "undo_run", run, files });
    this.messages.push({ role: "user", content: only === undefined && !left.length ? `(The user undid all your changes from one run: ${files.join(", ")}. Those files are as they were before it.)` : `(The user undid your changes to ${files.join(", ")} from one run; that file is as it was before it. Your other changes stay.)` });
    return { files, conflicts };
  }

  /**
   * Puts back one change (hunk) of one file of a run, keeping the rest (as Zed's and Cursor's per-hunk reject).
   * Hunks are counted as in {@link runDiff}'s diff of that file.
   *
   * @throws Error while the agent is busy, when the run's files are no longer kept, or the hunk no longer fits.
   */
  async undoRunHunk(run: string, only: string, hunk: number): Promise<{ files: string[] }> {
    if (this.busy) throw new Error("Stop the agent before undoing.");
    const kept = this.runs.get(run) ?? (await this.undoStore?.load(run).catch(() => undefined));
    if (!kept) throw new Error("This run's earlier files are no longer kept.");
    const show = (p: string) => (this.workspace ? displayPath(this.workspace, p) : p);
    const f = kept.files.find((x) => show(x.path) === only);
    if (!f) throw new Error("That file is not part of this run.");
    if (f.before === null) throw new Error("This file is new in this run; put back the whole file instead.");
    const there = await this.undoElsewhere(run, kept, { paths: [f.path], force: false, hunk });
    // The file's fingerprint now; undefined when it is as it was before the run.
    let after = there?.after;
    if (!there) {
      const now = await readFile(f.path, "utf8").catch(() => "");
      const next = undoHunk(f.before, now, hunk);
      if (next === undefined) throw new Error("That change no longer fits the file. Open the review again.");
      await writeFile(f.path, next, "utf8");
      after = next === f.before ? undefined : print(next);
    }
    const back = after === undefined;
    const files = after === undefined ? kept.files.filter((x) => x !== f) : kept.files.map((x) => (x === f ? { ...x, after } : x));
    if (files.length) {
      const rest = { ...kept, files };
      this.runs.set(run, rest);
      if (!there) await this.undoStore?.save(run, rest).catch(() => undefined);
    } else {
      this.runs.delete(run);
      if (!there) await this.undoStore?.remove(run).catch(() => undefined);
    }
    if (back) {
      this.changes = this.changes.filter((c) => c.path !== f.path);
      this.push({ type: "undo_run", run, files: [only] });
    }
    this.messages.push({ role: "user", content: `(The user undid one of your changes to ${only} from one run. Read the file again before changing it.)` });
    return { files: back ? [only] : [] };
  }

  /** {@link RunUndoer.undo}, when there is one. After an error the record on disk is read again next time. */
  private async undoElsewhere(run: string, kept: RunFiles, what: RunUndo): Promise<RunUndone | undefined> {
    try {
      return await this.runUndo?.undo(run, kept, what);
    } catch (e) {
      this.runs.delete(run);
      throw e;
    }
  }

  /**
   * Whether one model step may run its tool calls side by side: several calls, all of them read-only (the
   * {@link READ_ONLY_TOOLS} list, risk "read", no gate and no question first, valid arguments). Anything else in the step
   * (a write, a command, a call that may need approval) keeps the whole step in order, one call after the other.
   *
   * @param calls - The step's tool calls.
   * @returns How many may run at once, or 0 for the old one-by-one path.
   */
  private parallelStep(calls: ToolCall[]): number {
    if (calls.length < 2) return 0;
    for (const c of calls) {
      const t = this.tools.get(c.name);
      if (!t || !READ_ONLY_TOOLS.has(c.name) || (t.risk !== "read" && t.risk !== "safe") || t.gate || t.askFirst || typeof c.arguments._invalidJson === "string") return 0;
    }
    return Math.max(1, Math.min(8, Math.floor(this.parallelOf?.() ?? 3)));
  }

  /**
   * Runs read-only calls with at most `limit` at once. What the user and the model see stays in call order: the
   * events of each call are held until all are done, then pushed in order.
   *
   * @param calls - The calls (see {@link parallelStep}).
   * @param limit - How many at once.
   * @param signal - Stop.
   * @returns Each call's output, in call order.
   */
  private async executeTogether(calls: ToolCall[], limit: number, signal: AbortSignal): Promise<string[]> {
    const held = new Map<string, Array<[NewEvent, boolean]>>(calls.map((c) => [c.id, []]));
    this.held = held;
    const outputs: string[] = new Array(calls.length);
    let next = 0;
    try {
      const worker = async () => {
        while (next < calls.length) {
          const i = next++;
          outputs[i] = await this.execute(calls[i]!, signal);
        }
      };
      await Promise.all(Array.from({ length: Math.min(limit, calls.length) }, worker));
    } finally {
      this.held = undefined;
      for (const c of calls) for (const [e, persist] of held.get(c.id) ?? []) this.push(e, persist);
    }
    return outputs;
  }

  /**
   * A tool call whose arguments came back as broken JSON gets one more try before it fails the step: a local llama.cpp
   * model is held to the tool's own JSON schema (so only valid arguments can come out); any other model gets a plain
   * retry with a short "not valid JSON" note. Each broken call is tried once; a retry that fails too leaves the call as
   * it was (the step then tells the model, as before).
   *
   * @param result - The model's turn.
   * @param conversation - What was sent.
   * @param signal - Stops it with the session.
   * @param onText - Streams the new answer (not used by a constrained retry).
   * @returns The turn, with the repaired calls where the retry gave valid arguments.
   */
  private async repairBrokenArguments(result: Awaited<ReturnType<ModelTurn>>, conversation: AgentMessage[], signal: AbortSignal, onText: (delta: string) => void): ReturnType<ModelTurn> {
    if (!result.toolCalls.some((c) => typeof c.arguments._invalidJson === "string") || signal.aborted) return result;
    const toolCalls = [...result.toolCalls];
    for (const [i, call] of toolCalls.entries()) {
      if (typeof call.arguments._invalidJson !== "string" || signal.aborted) continue;
      const spec = this.tools.get(call.name)?.spec;
      const note: AgentMessage = { role: "user", content: `[KesherAI] Your last tool call (${call.name}) was not valid JSON. Send it again with valid JSON arguments.` };
      this.push({ type: "note", text: `The model's call to ${call.name} had broken JSON arguments; KesherAI asked for it again${spec ? " with the tool's JSON schema" : ""}.` });
      try {
        const again = await this.model({ messages: [...conversation, note], tools: this.specs(), ...(spec ? { jsonSchema: { name: call.name, schema: spec.inputSchema as Record<string, unknown> } } : {}) }, signal, onText);
        const fixed = again.toolCalls.find((c) => c.name === call.name && typeof c.arguments._invalidJson !== "string");
        if (fixed) toolCalls[i] = { ...call, arguments: fixed.arguments };
      } catch {
        // the retry failed: the broken call stays and the step tells the model, as before
      }
    }
    return { ...result, toolCalls };
  }

  /** Whether an identical send_file call already ran, and did not fail, since the user's last message. */
  private sentAlready(call: ToolCall): boolean {
    const lastUser = this.events.filter((e) => e.type === "user").at(-1);
    const key = JSON.stringify(call.arguments);
    return this.events.some(
      (e) =>
        e.type === "tool_call" && e.name === "send_file" && e.callId !== call.id && e.seq > (lastUser?.seq ?? -1) && JSON.stringify(e.input) === key &&
        this.events.some((r) => r.type === "tool_result" && r.callId === e.callId && r.ok),
    );
  }

  /** Runs one tool call, asking for approval when needed. Returns what the model sees. */
  private async execute(call: ToolCall, signal: AbortSignal): Promise<string> {
    // A file posted to the chat is not posted again by the same call in the same message (a model that repeats it after a
    // nudge or a todo reminder): the second one answers at once, posts nothing and is not shown. Other tools may repeat on purpose.
    if (call.name === "send_file" && this.sentAlready(call)) {
      const output = "Already sent to the chat in this message; nothing more to do for this file.";
      // No event: the repeat is not shown as a second call, and the model still gets an answer.
      return output;
    }
    // Judged before the event goes out: whoever reads the call then finds the answer.
    if (call.name === "run_command" && typeof call.arguments.command === "string" && this.ownCleanup(call.arguments.command)) this.cleanups.add(call.id);
    this.push({ type: "tool_call", callId: call.id, name: call.name, input: call.arguments });
    const fail = (message: string) => {
      this.push({ type: "tool_result", callId: call.id, name: call.name, ok: false, output: message });
      return `Error: ${message}`;
    };
    if (typeof call.arguments._invalidJson === "string") return fail("Your tool arguments were not valid JSON. Send them again as a JSON object.");

    if (call.name === RESTORE_TOOL) {
      try {
        const id = String(call.arguments.id ?? "").trim();
        const output = openOriginal(this.messages, id, { from: Number(call.arguments.from ?? 0), tail_lines: Number(call.arguments.tail_lines ?? 0), ...(typeof call.arguments.grep === "string" && call.arguments.grep ? { grep: call.arguments.grep } : {}) });
        this.push({ type: "tool_result", callId: call.id, name: call.name, ok: true, output: truncate(output) });
        // The measure counts each distilled output opened again once (a sign the short answer missed something).
        if (!this.events.some((e) => e.type === "distill" && e.step === "restored" && e.callId === id)) {
          const m = this.messages.find((x) => x.toolCallId === id);
          this.push({ type: "distill", callId: id, step: "restored", tool: m?.toolName ?? "", chars: m?.original?.length ?? 0, kept: m?.content.length ?? 0 });
        }
        return output;
      } catch (err) {
        return fail((err as Error).message);
      }
    }
    if (call.name === TOOL_OUTPUT_TOOL) {
      try {
        const output = openToolOutput(this.messages, String(call.arguments.id ?? "").trim(), Number(call.arguments.from ?? 0));
        this.push({ type: "tool_result", callId: call.id, name: call.name, ok: true, output: truncate(output) });
        return output;
      } catch (err) {
        return fail((err as Error).message);
      }
    }
    if (call.name === FIND_TOOLS_TOOL || call.name === OLD_FIND_TOOLS) {
      const names = (Array.isArray(call.arguments.names) ? call.arguments.names : [call.arguments.names]).map(String).filter((n) => this.tools.has(n));
      for (const n of names) this.loadTool(n);
      const output = names.length ? `Loaded: ${names.join(", ")}. Use them now.` : "None of those names is a tool; use names from the list.";
      this.push({ type: "tool_result", callId: call.id, name: call.name, ok: names.length > 0, output });
      return output;
    }
    if (call.name === ASK_USER_TOOL && this.unattended) {
      const output = "No one is here to answer (this run is unattended): decide yourself, say what you chose and why, and go on.";
      this.push({ type: "tool_result", callId: call.id, name: call.name, ok: true, output });
      return output;
    }
    if (call.name === REQUEST_ACCESS_TOOL && this.unattended) {
      const output = "Refused: this run is unattended, so only the project folder (and folders already shared with it) can be used. The repository's own copy of a file is inside the project folder: use that one.";
      this.push({ type: "tool_result", callId: call.id, name: call.name, ok: false, output });
      return output;
    }
    if (call.name === ASK_USER_TOOL) {
      const items = askItems(call.arguments.questions);
      const question = typeof call.arguments.question === "string" && call.arguments.question.trim() ? call.arguments.question : items[0]?.question ?? "";
      if (!question) return fail('ask_user needs a "question" (or "questions").');
      const options = Array.isArray(call.arguments.options) ? call.arguments.options.filter((o): o is string => typeof o === "string") : undefined;
      const questionId = randomUUID();
      const answer = await new Promise<string>((resolve) => {
        this.questions.set(questionId, resolve);
        this.push({ type: "question", questionId, question, ...(options?.length && !items.length ? { options } : {}), ...(items.length ? { items } : {}) });
        this.setStatus("waiting");
      });
      this.push({ type: "answer", questionId, text: answer });
      this.setStatus("running");
      this.push({ type: "tool_result", callId: call.id, name: call.name, ok: true, output: answer });
      return answer;
    }

    if (call.name === PRESENT_PLAN_TOOL) {
      const plan = typeof call.arguments.plan === "string" ? call.arguments.plan.trim() : "";
      if (!plan) return fail('present_plan needs a "plan".');
      this.push({ type: "plan", callId: call.id, text: plan });
      this.push({ type: "tool_result", callId: call.id, name: call.name, ok: true, output: "Shown to the user." });
      return "The plan is shown to the user. Stop now: reply with one short sentence and wait. They will approve it (then you carry it out) or ask for changes.";
    }

    // The live task list: the whole list goes into a `todo` event (saved with the chat), which the page draws as a card.
    if (call.name === TODO_TOOL) {
      const r = applyTodo(latestTodo(this.events) ?? [], call.arguments);
      if ("error" in r) return fail(r.error);
      this.push({ type: "todo", callId: call.id, items: r.items });
      const output = todoReply(r.items);
      this.push({ type: "tool_result", callId: call.id, name: call.name, ok: true, output });
      return output;
    }

    if (call.name === REQUEST_ACCESS_TOOL) {
      const reason = typeof call.arguments.reason === "string" ? call.arguments.reason : "";
      const path = typeof call.arguments.path === "string" && call.arguments.path.trim() ? call.arguments.path.trim() : undefined;
      const questionId = randomUUID();
      const answer = await new Promise<string>((resolve) => {
        this.questions.set(questionId, resolve);
        this.push({ type: "question", questionId, question: reason || "The agent asks for access to a folder.", kind: "access", ...(path ? { path } : {}) });
        this.setStatus("waiting");
      });
      this.push({ type: "answer", questionId, text: answer });
      this.setStatus("running");
      const chosen = answer.trim();
      if (!chosen || chosen.startsWith("(")) {
        this.push({ type: "tool_result", callId: call.id, name: call.name, ok: false, output: "Refused." });
        return "The user did not give access. Do not ask again for the same place; continue without it or ask what they prefer.";
      }
      try {
        const granted = await this.grant(chosen);
        this.push({ type: "tool_result", callId: call.id, name: call.name, ok: true, output: granted });
        return `Access granted to ${granted}. Use absolute paths inside it with the file tools.`;
      } catch (err) {
        return fail((err as Error).message);
      }
    }

    const tool = this.tools.get(call.name);
    // A name the model made up: say so plainly, so it answers with what it has instead of ending the turn.
    if (!tool) return fail(`There is no tool called "${call.name}". Do not call it again: use one of your tools, or answer in words.`);
    // A tool that exists but was not sent in full this turn (tool search): it runs, and is loaded so that its full
    // description goes with the next step.
    if (this.toolSearch?.()?.length && !this.toolSearch()!.includes(call.name) && !this.loadedTools.has(call.name)) this.loadTool(call.name);
    // With stablePrefix a held-back tool stays in the list (so the list reads the same in every chat) but is refused.
    if (this.stablePrefix?.() && this.hidden.has(call.name)) return fail(`${call.name} is not needed for this request: answer or make it directly, without looking things up.`);
    const gated = this.callGate?.({ name: call.name, risk: tool.risk, ...(typeof call.arguments.path === "string" ? { path: call.arguments.path } : {}) });
    if (gated) {
      this.push({ type: "tool_result", callId: call.id, name: call.name, ok: false, output: gated });
      return gated;
    }
    const hooked = await this.hooks?.preTool?.({ name: call.name, input: call.arguments });
    if (typeof hooked === "string") {
      this.push({ type: "tool_result", callId: call.id, name: call.name, ok: false, output: hooked });
      return hooked;
    }
    if (hooked) {
      // A plugin hook rewrote the input: the chat is told, and the new input passes the same gate again; the
      // approvals and guards below already read it.
      call = { ...call, arguments: hooked.input };
      this.push({ type: "note", text: `[${hooked.by}] changed the input of ${call.name}: ${JSON.stringify(hooked.input).slice(0, 300)}` });
      const regated = this.callGate?.({ name: call.name, risk: tool.risk, ...(typeof call.arguments.path === "string" ? { path: call.arguments.path } : {}) });
      if (regated) {
        this.push({ type: "tool_result", callId: call.id, name: call.name, ok: false, output: regated });
        return regated;
      }
    }
    const step = this.readMemo.tick();
    // A write outside what this run may change is refused now, with what it may change (not found only at commit time).
    if (this.writeGuard && tool.risk === "write" && typeof call.arguments.path === "string") {
      const abs = isAbsolute(call.arguments.path) ? resolvePath(call.arguments.path) : resolvePath(this.workspace ?? ".", call.arguments.path);
      const rel = this.workspace ? relative(resolvePath(this.workspace), abs) : call.arguments.path;
      const inside = !!this.workspace && rel !== "" && !rel.startsWith("..") && !isAbsolute(rel);
      const why = this.writeGuard(inside ? rel.split(sep).join("/") : "");
      if (why) return fail(why);
    }
    // The same read of an unchanged file, while its earlier result is still in view: a short note, not the text again.
    let readKey: { key: string; file: { size: number; mtimeMs: number } } | undefined;
    const longDoc = call.name === "read_file" && typeof call.arguments.path === "string" ? wholeLongDocNote(call.arguments.path, call.arguments) : undefined;
    if (longDoc) {
      this.push({ type: "tool_result", callId: call.id, name: call.name, ok: true, output: longDoc });
      return longDoc;
    }
    if (call.name === "read_file" && typeof call.arguments.path === "string") {
      try {
        const abs = await resolveForTool(this.workspace, this.grants, call.arguments.path);
        const st = await stat(abs);
        if (st.isFile()) {
          readKey = { key: ReadMemo.key(abs, call.arguments), file: { size: st.size, mtimeMs: st.mtimeMs } };
          const rel = call.arguments.path;
          const outline = async () => {
            const text = st.size < 5 * 1024 * 1024 ? await readFile(abs, "utf8").catch(() => "") : "";
            return text.split("\n").length >= OUTLINE_MIN_LINES ? fileOutline(text, rel, 40) : "";
          };
          const note = await this.readMemo.repeat(readKey.key, readKey.file, (id) => this.sentInFull.has(id), rel, outline);
          if (note) {
            this.push({ type: "tool_result", callId: call.id, name: call.name, ok: true, output: note });
            return note;
          }
        }
      } catch {
        // The tool itself reports a missing or unreadable file.
      }
    }
    // A task run (it has a write guard, its own folder and a request budget): the same search again while nothing changed
    // and its result is still in view gets a short note, and many searches with no edit get a nudge (search-memo.ts).
    const searchKey = call.name === "search" && this.writeGuard ? SearchMemo.key(call.arguments) : undefined;
    if (tool.risk === "write" || tool.risk === "exec") this.searchMemo.reset();
    const searched = searchKey && this.searchMemo.repeat(searchKey, (id) => this.sentInFull.has(id));
    if (searched) {
      this.push({ type: "tool_result", callId: call.id, name: call.name, ok: true, output: searched });
      return searched;
    }
    // Loop guard: the same changing action with the same arguments a third time for one message is refused
    // (seen live: a model started the same build and the same game again and again).
    if (tool.risk === "exec" || tool.risk === "write") {
      const key = `${tool.risk} ${call.name} ${JSON.stringify(call.arguments)}`;
      const n = (this.repeats.get(key) ?? 0) + 1;
      this.repeats.set(key, n);
      if (n > 2 && tool.risk === "exec") return fail(`You already ran ${call.name} with exactly these arguments twice and nothing was edited since. Its output is in the earlier results of this call above (a background command: command_output). Edit what is wrong first (after a successful write or edit you may run it again), or try something different.`);
      if (n > 2) return fail(`You already ran ${call.name} with exactly these arguments twice for this message. Do not repeat it: tell the user what happened and what you need, or try something different.`);
    }

    const ctx: ToolContext = {
      ...(this.workspace ? { workspace: this.workspace } : {}),
      extraRoots: this.grants,
      signal,
      recordChange: (path, before) => this.changes.push({ path, before }),
      progress: this.liveOutput(call.id),
      jobProgress: this.jobProgress(call.id),
      callId: call.id,
      ...(this.askedLately().at(-1) ? { lastUser: this.askedLately().at(-1)!.split("\n\n[KesherAI]")[0]! } : {}),
      ...(this.envOf ? { env: this.envOf() } : {}),
      ...(this.webOf?.() ? { web: this.webOf()! } : {}),
      ...(this.runOnOf?.() ? { runOn: this.runOnOf()! } : {}),
      ...(this.torOf?.() ? { viaTor: this.torOf()! } : {}),
      ...(this.outputFilterOf?.() ? { outputFilter: this.outputFilterOf()! } : {}),
      ...(this.unattended ? {} : { handOver: (question: string, info: SignInInfo, watch?: (s: AbortSignal) => Promise<boolean>) => this.handOver(question, info, signal, watch) }),
    };
    // A scoped tool (the browser) is "always allowed" per site, not as a whole.
    let scope: string | undefined;
    try {
      scope = await tool.scopeOf?.(call.arguments, ctx);
    } catch {
      scope = undefined;
    }
    const alwaysKey = scope ?? tool.spec.name;
    const always = this.alwaysAllowed.has(alwaysKey) || !!this.isAlwaysAllowed?.(tool.spec.name, this.modelId, tool.commandOf?.(call.arguments), scope, call.arguments);
    // The run's own temporary folder, checked again now: not held as a dangerous command.
    const cleanup = this.cleanups.has(call.id) && this.ownCleanup(tool.commandOf?.(call.arguments));
    let verdict = decide(this.mode, tool.risk, always, cleanup ? undefined : tool.commandOf?.(call.arguments), this.workspace);
    // Browser and computer tools decide themselves (safety v2: modes, sensitive sites, the origin gate, the local
    // reviewer); a gate that fails asks the user.
    const gate = tool.gate
      ? await tool.gate(call.arguments, ctx, { always, ...(scope ? { scope } : {}), ...(this.helperName ? { helper: this.helperName } : {}), asked: this.askedLately(), plan: this.mode === "plan", sessionId: this.id }).catch((e: Error): GateResult => ({ action: "ask", reason: `The safety check failed (${e.message}), so you decide.`, noAlways: true }))
      : undefined;
    if (gate) {
      verdict = gate.action === "allow" ? { action: "allow" } : { action: gate.action, reason: gate.reason };
      if (gate.note) this.push({ type: "note", text: gate.note });
    }
    // A call the tool says the person must agree to (a download of several GB), or a file tool changing KesherAI's own
    // policy files (.kesher/**, .claude/settings.json, AGENTS.md): asked every time, in every mode.
    const mustAsk = gate ? undefined : (tool.askFirst?.(call.arguments) ?? policyFileAsk(tool.risk, call.arguments, this.workspace ? [this.workspace, ...this.grants] : this.grants));
    if (mustAsk && verdict.action !== "deny") verdict = { action: "ask", reason: mustAsk };
    // Taint guard (off unless the setting is on): a session that read third-party content asks before sensitive
    // steps. Only an "allow" becomes "ask"; "ask" and "deny" stay as they are.
    const taintReason = verdict.action === "allow" && this.taintGuardOf?.() === true ? taintAsk(this.taintValue, call.name, tool.risk, call.arguments, this.workspace) : undefined;
    if (taintReason) verdict = { action: "ask", reason: taintReason };
    // Smart auto approvals: a plain command in "auto-edit" (not on the always-ask list, not one the tool insists on
    // asking about) goes to the reviewer, which sees only what the person asked and the command. "No", an error or a
    // slow answer leaves the question to the person, as before.
    const command = tool.commandOf?.(call.arguments);
    const reviewer = this.reviewerOf?.();
    if (!gate && reviewer && verdict.action === "ask" && !mustAsk && this.mode === "auto-edit" && tool.risk === "exec" && command && !dangerReason(command, this.workspace)) {
      const asked = this.askedLately();
      const review = await reviewer({ tool: tool.spec.name, command, input: call.arguments, asked, ...(this.workspace ? { folder: this.workspace } : {}) }, signal).catch(() => undefined);
      if (review?.allow) {
        this.push({ type: "note", text: `✓ Approved by the reviewer: ${command.slice(0, 120)}${review.reason ? ` (${review.reason})` : ""}` });
        verdict = { action: "allow" };
      } else if (review) {
        verdict = { action: "ask", reason: `${verdict.reason}${review.reason ? ` The reviewer left it to you: ${review.reason}` : ""}` };
      }
    }
    if (verdict.action === "deny") return fail(verdict.reason);
    // What the tool runs with: the call's own input, or the owner's edit from approval card v2 (told to the model).
    let runInput = call.arguments;
    let editNote = "";
    if (verdict.action === "ask") {
      let preview = "";
      try {
        preview = (await tool.preview?.(call.arguments, ctx)) ?? JSON.stringify(call.arguments, null, 2);
      } catch (err) {
        return fail((err as Error).message);
      }
      const requestId = randomUUID();
      // No "always" for what is always asked: a gate's sensitive step, a call the tool insists on, a dangerous command.
      const noAlways = gate?.noAlways === true || !!mustAsk || !!taintReason || (!!command && !!dangerReason(command, this.workspace));
      const { decision: answered, feedback, edited } = await new Promise<{ decision: ApprovalDecision; feedback?: string; edited?: { input: Record<string, unknown>; summary: string } }>((resolve) => {
        // A gate's time limit (browser and computer: 5 minutes): no answer counts as denied, and the model is told.
        const timer = gate?.timeoutMs
          ? setTimeout(() => {
              if (this.approvals.get(requestId) !== settle) return;
              this.approvals.delete(requestId);
              this.rememberSettled(requestId, "expired");
              settle({ decision: "expired", feedback: "No answer in 5 minutes, so it counts as denied." });
              if (this.statusValue === "waiting" && !this.approvals.size && !this.questions.size) this.setStatus(signal.aborted ? "idle" : "running");
            }, gate.timeoutMs)
          : undefined;
        timer?.unref?.();
        const settle = (d: { decision: ApprovalDecision; feedback?: string; edited?: { input: Record<string, unknown>; summary: string } }) => {
          if (timer) clearTimeout(timer);
          this.editChecks.delete(requestId);
          resolve(d);
        };
        this.approvals.set(requestId, settle);
        if (gate?.recheck && gate.control?.editField) this.editChecks.set(requestId, { name: tool.spec.name, input: call.arguments, recheck: gate.recheck });
        const given = typeof call.arguments.purpose === "string" ? call.arguments.purpose.trim() : "";
        const purpose = (given || this.lastSaid).slice(0, 400);
        const folder = tool.risk === "exec" ? this.workspace : undefined;
        this.push({ type: "approval_request", requestId, callId: call.id, name: call.name, input: call.arguments, preview, reason: verdict.reason, ...(purpose ? { purpose } : {}), ...(folder ? { folder } : {}), ...(scope ? { scope } : {}), ...(noAlways ? { noAlways: true } : {}), ...(gate?.control ? { control: gate.control } : {}) });
        this.setStatus("waiting");
        // Plugin "Notification" hook: tells the plugin the agent waits for the user (not awaited, it cannot answer).
        void this.hooks?.notification?.({ message: `KesherAI needs your permission to use ${call.name}`, kind: "permission_prompt" }).catch(() => undefined);
      });
      // "Always" where the card offers none (a sensitive site, a helper without the setting) counts as once.
      const decision: ApprovalDecision = answered === "always" && noAlways ? "allow" : answered;
      // An edited answer was logged by the gate's recheck; the run below uses the edited input.
      if (!edited) gate?.decided?.(decision, feedback?.startsWith("No answer in 5 minutes") ? "timeout" : "user");
      this.push({ type: "approval_result", requestId, decision, ...(feedback ? { feedback } : {}), ...(edited ? { edited: edited.summary } : {}) });
      if (edited) {
        runInput = edited.input;
        editNote = `[KesherAI] The user edited this action before allowing it (${edited.summary}); it ran with their version, not yours.`;
      }
      if (decision === "deny" || decision === "expired") {
        const msg = `The user denied this action.${feedback ? ` Their note: ${feedback}` : ""} Do not retry it unchanged; ask or try another way.`;
        this.push({ type: "tool_result", callId: call.id, name: call.name, ok: false, output: "Denied by you." });
        if (!signal.aborted) this.setStatus("running");
        return msg;
      }
      if (decision === "always") {
        // A site the app keeps (and can take back in Settings) is not also kept here, so taking it back works at once.
        if (scope && this.onAlwaysScope) this.onAlwaysScope(scope);
        else this.alwaysAllowed.add(alwaysKey);
      }
      this.setStatus("running");
    }

    try {
      const out = await tool.run(runInput, ctx);
      // Something changed: the same command may give another answer now (the tests after an edit).
      if (tool.risk === "write") for (const key of [...this.repeats.keys()]) if (key.startsWith("exec ")) this.repeats.delete(key);
      const raised = taintRaisedBy(call.name, runInput, this.workspace);
      if (raised) this.taintValue = joinTaint(this.taintValue, raised);
      const reread = readKey ? this.readMemo.record(readKey.key, readKey.file, call.id, step) : undefined;
      const more = reread ?? (searchKey ? this.searchMemo.record(searchKey, call.id) : undefined);
      const output = more ? `${truncate(out.output)}\n\n${more}` : truncate(out.output);
      if (out.images?.length) this.pendingImages = out.images;
      this.push({
        type: "tool_result",
        callId: call.id,
        name: call.name,
        ok: true,
        output,
        ...(out.diff ? { diff: out.diff } : {}),
        ...(out.assetIds?.length ? { assetIds: out.assetIds } : {}),
        ...(out.videoIds?.length ? { videoIds: out.videoIds } : {}),
        ...(out.audioIds?.length ? { audioIds: out.audioIds } : {}),
        ...(out.promptUsed ? { promptUsed: out.promptUsed.slice(0, 2000) } : {}),
        ...(out.files?.length ? { files: out.files } : {}),
        ...(out.cards?.length ? { cards: out.cards } : {}),
        ...(out.app ? { app: out.app } : {}),
        ...(out.surface ? { surface: out.surface } : {}),
      });
      const feedback = await this.hooks?.postTool?.({ name: call.name, input: runInput }, { ok: true, output }).catch(() => undefined);
      const rules = this.workspace && typeof runInput.path === "string" ? await (this.pathRules ??= new PathRules(this.workspace)).noteFor(runInput.path).catch(() => "") : "";
      const told = `${editNote ? `${editNote}\n${output}` : output}${rules ? `\n\n${rules}` : ""}`;
      if (feedback) {
        this.push({ type: "note", text: "A plugin's PostToolUse hook gave the agent feedback on this result." });
        return `${told}\n\n[A plugin hook says about this result] ${feedback}`;
      }
      return told;
    } catch (err) {
      if (signal.aborted) throw err;
      // A package that is not installed yet: the chat shows its one-tap Install card (the id is the installable's).
      const need = (err as { installId?: unknown } | undefined)?.installId;
      const hint = typeof need === "string" && /^[\w-]+$/.test(need) ? ` [offer_install:${need}]` : "";
      return fail(`${editNote ? `${editNote} ` : ""}${err instanceof Error ? err.message : String(err)}${hint}`);
    }
  }
}

/** How a message the user wrote while the agent worked goes to the model (their words follow it). */
const STEER_PREFIX = "[KesherAI] The user wrote this while you were working. Take it into account from now on (it may change what to do next):\n";

/** Starts of the messages KesherAI itself adds in the user's role (none of them is the user's own words). */
const SYNTHETIC_USER = ["[KesherAI]", "(A plan from your teammate ", "Your teammate ", "(The user undid "];

/**
 * The words the user typed in a user-role message, or undefined when KesherAI wrote it (a helper's report, a nudge,
 * a teammate's plan or review). A message the user wrote while the agent worked counts, without KesherAI's lead-in.
 *
 * @param content - A user-role message's text.
 */
export function typedByUser(content: string): string | undefined {
  if (content.startsWith(STEER_PREFIX)) return content.slice(STEER_PREFIX.length);
  return SYNTHETIC_USER.some((p) => content.startsWith(p)) ? undefined : content;
}

/**
 * A command the model's last answer says it will run (first person, "let me run `pnpm typecheck`") without having run
 * it: the turn ended with text only, so nothing ran.
 *
 * @param text - The model's last answer.
 * @returns The command (at most 160 characters), or undefined.
 */
export function proposedCommand(text: string): string | undefined {
  const tail = text.slice(-1500);
  if (!/\b(I'll|I will|I am going to|I'm going to|let me|let's|now I|next,? I|I need to|I should)\b[^.\n]{0,60}\b(run|execute|re-?run|check|verify)\b/i.test(tail)) return undefined;
  const cmd = /`{1,3}(?:\w*\n)?\s*((?:pnpm|npm|npx|yarn|node|tsc|eslint|vitest|jest|pytest|python|py|dotnet|cargo|go|make|cmake|gradle|mvn)\b[^`\n]{0,150})/i.exec(tail);
  return cmd?.[1]?.trim().slice(0, 160);
}

/**
 * A reminder of the language the user wrote their last message in, when it is
 * not English (by its script): Hebrew, Arabic, Russian, Greek, Chinese,
 * Japanese, Korean, Hindi, Thai.
 *
 * @param text - The user's last message.
 * @returns The line for the instructions, or "" for English and other Latin-script text.
 */
export function languageNote(text: string): string {
  const name = scriptLanguage(text);
  return name ? `The user writes in ${name}: write everything you say to them in ${name} (code, commands, file names and tool arguments stay as they are).` : "";
}

/**
 * The language of a message by its script, when it is not a Latin-script one (see {@link languageNote}).
 *
 * @param text - The user's message.
 * @returns The language's name, or undefined for English and other Latin-script text.
 */
export function scriptLanguage(text: string): string | undefined {
  const scripts: Array<[RegExp, string]> = [
    [/\p{Script=Hebrew}/u, "Hebrew"],
    [/\p{Script=Arabic}/u, "Arabic"],
    [/\p{Script=Cyrillic}/u, "Russian (or the Cyrillic-script language they use)"],
    [/\p{Script=Greek}/u, "Greek"],
    [/\p{Script=Hangul}/u, "Korean"],
    [/[\p{Script=Hiragana}\p{Script=Katakana}]/u, "Japanese"],
    [/\p{Script=Han}/u, "Chinese"],
    [/\p{Script=Devanagari}/u, "Hindi"],
    [/\p{Script=Thai}/u, "Thai"],
  ];
  const letters = text.replace(/```[\s\S]*?```|`[^`]*`|\[[^\]]*\]/g, "");
  for (const [re, name] of scripts) {
    const count = (letters.match(new RegExp(re.source, "gu")) ?? []).length;
    if (count >= 3) return name;
  }
  return undefined;
}

/**
 * The reminder at the end of each tool result and user turn the model reads (see fitContext).
 *
 * @param language - The user's language, e.g. "Hebrew".
 */
export function languageReminder(language: string): string {
  return `[KesherAI] Reply to the user in ${language.replace(/ \(.*\)$/, "")}.`;
}

/**
 * Copies of the messages with {@link languageReminder} at the end of every tool result and user message (the stored
 * conversation is not changed). The same text each time, so earlier messages read the same from step to step.
 *
 * @param messages - The messages to send.
 * @param language - The user's language.
 */
export function withLanguageReminder(messages: AgentMessage[], language: string): AgentMessage[] {
  const line = languageReminder(language);
  return messages.map((m) => (m.role === "tool" || m.role === "user" ? { ...m, content: `${m.content}\n\n${line}` } : m));
}

/**
 * Today's date and time for the model, one short line (it rides with each user message; see send()).
 *
 * @param now - The moment.
 * @param timeZone - The user's time zone (IANA name); the computer's own when absent or unknown.
 * @returns E.g. "[KesherAI] Now: Sunday, 2026-11-29 14:05 (Asia/Jerusalem)."
 */
export function todayLine(now: Date, timeZone?: string): string {
  const fmt = (tz: string | undefined) => new Intl.DateTimeFormat("en-US", { timeZone: tz, weekday: "long", year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", hourCycle: "h23" });
  let f: Intl.DateTimeFormat;
  try {
    f = fmt(timeZone);
  } catch {
    f = fmt(undefined);
  }
  const p = Object.fromEntries(f.formatToParts(now).map((x) => [x.type, x.value]));
  return `[KesherAI] Now: ${p.weekday}, ${p.year}-${p.month}-${p.day} ${p.hour}:${p.minute} (${f.resolvedOptions().timeZone}).`;
}

/**
 * What makes two tool results "the same failure": the tool and the first line that reads as an error, with numbers,
 * paths' line positions and quoted values smoothed out. Undefined for a result that is not a failure.
 *
 * @param tool - The tool's name.
 * @param output - What it returned.
 */
export function failureKey(tool: string, output: string): string | undefined {
  const lines = output.split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
  const line = lines.find((l) => /\b(error|failed|failure|cannot|could not|not found|no such|exception|denied|exit code [1-9]|exited with [1-9]|traceback)\b/i.test(l));
  if (!line) return undefined;
  const norm = line
    .replace(/(["'`]).*?\1/g, "…")
    .replace(/\(\d+,\d+\)|:\d+(:\d+)?/g, "")
    .replace(/\d+/g, "#")
    .slice(0, 160);
  return `${tool}|${norm}`;
}


/**
 * The questions of an ask_user call with `questions`, checked: 1–4, each with a question and 2–4 options (labels
 * trimmed, a line of description at most), so a model's odd arguments still show as a usable card.
 *
 * @param x - The `questions` argument.
 */
export function askItems(x: unknown): AskItem[] {
  if (!Array.isArray(x)) return [];
  const text = (v: unknown, max: number) => (typeof v === "string" ? v.trim().slice(0, max) : "");
  return x
    .map((q): AskItem | undefined => {
      const o = q as { header?: unknown; question?: unknown; options?: unknown; multiSelect?: unknown };
      const question = text(o?.question, 400);
      const options = (Array.isArray(o?.options) ? o.options : [])
        .map((v) => (typeof v === "string" ? { label: text(v, 120) } : { label: text((v as { label?: unknown })?.label, 120), description: text((v as { description?: unknown })?.description, 200) }))
        .filter((v) => v.label)
        .map((v) => (v.description ? v : { label: v.label }))
        .slice(0, 4);
      if (!question || !options.length) return undefined;
      const header = text(o.header, 24);
      return { ...(header ? { header } : {}), question, options, ...(o.multiSelect === true ? { multiSelect: true } : {}) };
    })
    .filter((q): q is AskItem => !!q)
    .slice(0, 4);
}
