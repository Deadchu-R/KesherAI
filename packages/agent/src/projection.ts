import type { AgentMessage } from "@kesher/shared";
import { isTurnStart, pinnedBefore, PRUNED_MARK, SUPERSEDED_MARK, TOOL_OUTPUT_TOOL } from "./budget.js";
import { CHARS_PER_TOKEN, cutPoint, sizeOf } from "./context.js";

/**
 * The provider projection (docs/RESEARCH_LOG.md, "Observation masking"): the copy of the conversation that
 * reaches the model, built from the stored conversation without ever changing it. Four passes, cheapest
 * first, so a short history costs nothing extra:
 *
 * 1. Tool-call deduplication: the same call with the same result is sent in full once, later copies as a
 *    marker line with the kept id; a changed result folds the older one only at the task boundary.
 * 2. Observation Masking with M = 10 at task boundaries: outside the newest {@link OBSERVATION_MASK_M} tool
 *    observations, the older ones become a marker line. The line moves only at a task boundary or once
 *    every M new observations ({@link maskLine}), so between those points the prompt's start stays
 *    byte-identical and the engine keeps its cache.
 * 3. Pruning at task boundaries: tasks before the previous one keep their words (the final answer is the
 *    task's summary) and lose their tool calls and results, in pairs ({@link pruneTaskBoundary}).
 * 4. Compaction: when the projection is over its budget (Haiku 5.5: under {@link HAIKU_5_5_TOKENS} tokens)
 *    the older part is replaced by the model's summary and the pinned results after it, and a restore
 *    checkpoint comes back with it. The stored conversation is never touched.
 *
 * Every pass is cache-stable: what it decides about a message never changes while the current task runs,
 * except at those fixed, deterministic points.
 */

/** How many of the newest tool observations are sent in full (Observation Masking, M = 10). */
export const OBSERVATION_MASK_M = 10;

/** Haiku 5.5's working budget: compaction keeps the projection under this many tokens. */
export const HAIKU_5_5_TOKENS = 90_000;

/** The start of a masked observation's line (how the context explorer recognises one). */
export const MASKED_MARK = "[observation masked";

/** The start of a deduplicated tool result's line. */
export const DEDUPED_MARK = "[deduplicated tool call";

/**
 * Whether a model id is Haiku 5.5 (`claude-haiku-5-5`, `claude-haiku-5.5`, …).
 *
 * @param modelId - The model the request goes to.
 * @returns True for Haiku 5.5.
 */
export function isHaiku55(modelId: string | undefined): boolean {
  return !!modelId && /haiku[-_. ]?5[-_. ]?5/i.test(modelId);
}

/**
 * Estimated tokens of a projection (about four characters each, as everywhere in the agent).
 *
 * @param messages - The copy to measure.
 * @returns The token count.
 */
export function projectionTokens(messages: readonly AgentMessage[]): number {
  return Math.ceil(sizeOf(messages) / CHARS_PER_TOKEN);
}

/**
 * Results that are never deduplicated or masked: a security or permission error (the model must keep seeing why
 * something was refused), anything that looks like a key or secret, and output the agent asked for in full
 * (a `tool_output` call, or any call made with `full: true`).
 */
const KEEP_RE =
  /permission denied|access denied|not allowed|forbidden|unauthori[sz]ed|blocked by|security|sandbox|api[_-]?key|secret|(?:access|auth|bearer|api|refresh)[ _-]?token|\btoken\s*[:=]|password|credential|private key|-----BEGIN/i;

/**
 * Whether a tool result must always be sent as it is (see {@link KEEP_RE}).
 *
 * @param content - The result's text.
 * @param call - The call that produced it, when known.
 * @returns True when it must not be masked or deduplicated.
 */
export function mustKeep(content: string, call?: { name: string; arguments?: unknown }): boolean {
  if (call?.name === TOOL_OUTPUT_TOOL) return true;
  if ((call?.arguments as { full?: unknown } | undefined)?.full === true) return true;
  return KEEP_RE.test(content);
}

/** Call id → the call, for matching a result to the call that made it. */
function callsById(messages: readonly AgentMessage[]): Map<string, { name: string; arguments?: unknown }> {
  const calls = new Map<string, { name: string; arguments?: unknown }>();
  for (const m of messages) for (const c of m.toolCalls ?? []) calls.set(c.id, c);
  return calls;
}

/** Whether a result was already left out once (pruned, superseded, masked or deduplicated). */
function isMarked(content: string): boolean {
  return (
    content.startsWith(PRUNED_MARK) ||
    content.startsWith(SUPERSEDED_MARK) ||
    content.startsWith(MASKED_MARK) ||
    content.startsWith(DEDUPED_MARK)
  );
}

/** What {@link dedupeToolCalls} returns. */
export interface DedupeResult {
  /** A copy of the messages, the older duplicate results as marker lines (same length and order). */
  messages: AgentMessage[];
  /** The call ids whose results were deduplicated. */
  ids: string[];
}

/**
 * Tool-call deduplication, kept cache-stable (the prompt's start must stay byte-identical between turns):
 *
 * - The same call with the same result: the later copy is the marker line and points at the first one. The
 *   later copy is a marker from the first time it is sent, so nothing already sent ever changes.
 * - The same call with a different result: the older result becomes the marker and the newer one stays (it
 *   has the fresher state) — but only when the newer one is before the task boundary, so the change is
 *   decided once, where a task starts, and the prompt's start stays the same for the whole task.
 *
 * Pinned results stay. The stored conversation is not changed; `tool_output` still opens the full text.
 *
 * @param messages - The stored conversation (not changed).
 * @param opts.pinned - Call ids the user pinned (never deduplicated).
 * @param opts.boundary - The current task's first message; defaults to the last turn start.
 * @returns The copy to send and the ids left out.
 */
export function dedupeToolCalls(messages: readonly AgentMessage[], opts: { pinned?: ReadonlySet<string>; boundary?: number } = {}): DedupeResult {
  const boundary = opts.boundary ?? messages.findLastIndex((x) => isTurnStart(x));
  // Call id → the tool and arguments it was made with, for matching a result to its call.
  const calls = new Map<string, { key: string; name: string; arguments: Record<string, unknown> }>();
  for (const m of messages) {
    for (const c of m.toolCalls ?? []) {
      const args = (c.arguments ?? {}) as Record<string, unknown>;
      calls.set(c.id, { key: `${c.name}\u0000${JSON.stringify(args)}`, name: c.name, arguments: args });
    }
  }
  const canFold = (m: AgentMessage, call: { name: string; arguments?: unknown }): boolean =>
    !opts.pinned?.has(m.toolCallId!) && !isMarked(m.content) && !mustKeep(m.content, call);
  const dupes = new Map<string, string>();
  // 1. Identical results, oldest first: a later copy points at the first full one.
  const first = new Map<string, string>();
  messages.forEach((m) => {
    if (m.role !== "tool" || !m.toolCallId) return;
    const call = calls.get(m.toolCallId);
    if (!call) return;
    const key = `${call.key}\u0000${m.content}`;
    const kept = first.get(key);
    if (kept === undefined) first.set(key, m.toolCallId);
    else if (canFold(m, call)) dupes.set(m.toolCallId, kept);
  });
  // 2. Changed results, newest first, decided at the boundary: only a newer result before it folds an older one.
  // A result that step 1 already folded, or that a folded copy points at, stays as step 1 left it (no chains).
  const targets = new Set(dupes.values());
  const newest = new Map<string, string>();
  for (let i = (boundary > 0 ? boundary : 0) - 1; i >= 0; i--) {
    const m = messages[i]!;
    if (m.role !== "tool" || !m.toolCallId || dupes.has(m.toolCallId) || targets.has(m.toolCallId)) continue;
    const call = calls.get(m.toolCallId);
    if (!call) continue;
    const kept = newest.get(call.key);
    if (kept === undefined) newest.set(call.key, m.toolCallId);
    else if (canFold(m, call)) dupes.set(m.toolCallId, kept);
  }
  const ids: string[] = [];
  if (!dupes.size) return { messages: [...messages], ids };
  const out = messages.map((m) => {
    if (m.role !== "tool" || !m.toolCallId) return m;
    const kept = dupes.get(m.toolCallId);
    if (kept === undefined) return m;
    const name = calls.get(m.toolCallId)?.name ?? "tool";
    ids.push(m.toolCallId);
    return { ...m, content: `${DEDUPED_MARK} "${name}": the same call's result is kept as id "${kept}" (id "${m.toolCallId}")]` };
  });
  return { messages: out, ids };
}

/** What {@link maskObservations} returns. */
export interface MaskResult {
  /** A copy of the messages, the masked observations as marker lines (same length and order). */
  messages: AgentMessage[];
  /** The call ids whose observations were masked. */
  ids: string[];
}

/**
 * How many of the oldest tool observations are masked: a line that moves only at a task boundary or once
 * every `step` new observations, never one by one, so the prompt's start stays byte-identical between turns
 * (the engine keeps its cache). Always leaves at least `m` observations in full (at most `m + step - 1`).
 *
 * - At the boundary: of the observations before it, all but the newest `m` (frozen for the whole task).
 * - In steps: `floor((n - m) / step) * step` of all `n` observations.
 *
 * @param n - Tool observations in the conversation.
 * @param before - Of them, those before the current task's boundary.
 * @param m - Observations kept in full.
 * @param step - How many new observations move the line once (1 = every observation, as before).
 * @returns How many of the oldest observations to mask.
 */
export function maskLine(n: number, before: number, m: number, step: number): number {
  const atBoundary = Math.max(0, before - m);
  const inSteps = Math.max(0, Math.floor((n - m) / step) * step);
  return Math.max(atBoundary, inSteps);
}

/**
 * Observation Masking with M = 10, cache-stable: the oldest observations outside the newest `m` are sent as
 * one marker line with their id (the model opens them again with `tool_output`). The masked count is
 * {@link maskLine}: decided at the task boundary (the current task's first message by default) and moved
 * inside a task only once every `step` observations (default `m`), so between those points every turn's
 * prompt starts with exactly the same bytes as the turn before. Pinned and already-marked results stay.
 *
 * @param messages - The stored conversation (not changed).
 * @param opts.m - Observations kept in full (default {@link OBSERVATION_MASK_M}).
 * @param opts.step - New observations that move the line once (default `m`; 1 masks one per new one).
 * @param opts.pinned - Call ids the user pinned (never masked).
 * @param opts.boundary - The current task's first message; defaults to the last turn start.
 * @returns The copy to send and the ids left out.
 */
export function maskObservations(
  messages: readonly AgentMessage[],
  opts: { m?: number; step?: number; pinned?: ReadonlySet<string>; boundary?: number } = {},
): MaskResult {
  const m = Math.max(1, opts.m ?? OBSERVATION_MASK_M);
  const step = Math.max(1, opts.step ?? m);
  const boundary = opts.boundary ?? messages.findLastIndex((x) => isTurnStart(x));
  const calls = callsById(messages);
  const observations: number[] = [];
  messages.forEach((x, i) => {
    if (x.role === "tool") observations.push(i);
  });
  const before = boundary > 0 ? observations.filter((i) => i < boundary).length : 0;
  const masked = new Set(observations.slice(0, maskLine(observations.length, before, m, step)));
  const ids: string[] = [];
  const out = messages.map((x, i) => {
    if (x.role !== "tool" || !x.toolCallId || !masked.has(i)) return x;
    if (opts.pinned?.has(x.toolCallId)) return x;
    if (isMarked(x.content) || mustKeep(x.content, calls.get(x.toolCallId))) return x;
    ids.push(x.toolCallId);
    const content = `${MASKED_MARK} (id "${x.toolCallId}"): older than the last ${m} observations; open it with ${TOOL_OUTPUT_TOOL}]`;
    return { ...x, content };
  });
  return { messages: out, ids };
}

/** The assistant line that stands for a pruned task whose steps said nothing. */
export const PRUNED_TASK_LINE = "[earlier task's tool steps pruned at the task boundary]";

/** What {@link pruneTaskBoundary} returns. */
export interface TaskPruneResult {
  /** A copy without the older tasks' tool calls and results (shorter than the input when anything went). */
  messages: AgentMessage[];
  /** The call ids whose call and result were dropped. */
  ids: string[];
}

/**
 * Pruning at task boundaries: the tasks before the newest `keepTasks + 1` lose their tool steps — every tool
 * call and its result is dropped as a pair (the provider never sees a result without its call) — while their
 * user messages and the assistant's own words stay, so each finished task is kept as its summary (the final
 * answer). What an older task holds no longer changes once the next task starts, so the prompt's start stays
 * the same for the whole current task. Pinned results and results that must stay ({@link mustKeep}) keep
 * their call. The stored conversation is not changed; `tool_output` still opens a dropped result.
 *
 * @param messages - The stored conversation (not changed).
 * @param opts.keepTasks - Earlier tasks whose tool steps stay (default 1: the previous one; 0 prunes all).
 * @param opts.pinned - Call ids the user pinned (never dropped).
 * @returns The copy to send and the call ids dropped.
 */
export function pruneTaskBoundary(
  messages: readonly AgentMessage[],
  opts: { keepTasks?: number; pinned?: ReadonlySet<string> } = {},
): TaskPruneResult {
  const keepTasks = Math.max(0, opts.keepTasks ?? 1);
  const starts = messages.flatMap((m, i) => (isTurnStart(m) ? [i] : []));
  const line = starts.length > keepTasks ? starts[starts.length - 1 - keepTasks]! : 0;
  if (line <= 0) return { messages: [...messages], ids: [] };
  const calls = callsById(messages);
  const results = new Map<string, string>();
  for (const m of messages) if (m.role === "tool" && m.toolCallId) results.set(m.toolCallId, m.content);
  const drop = new Set<string>();
  for (let i = 0; i < line; i++) {
    for (const c of messages[i]!.toolCalls ?? []) {
      if (opts.pinned?.has(c.id) || mustKeep(results.get(c.id) ?? "", calls.get(c.id))) continue;
      drop.add(c.id);
    }
  }
  if (!drop.size) return { messages: [...messages], ids: [] };
  const out: AgentMessage[] = [];
  // A task whose every step went would leave two user turns side by side: one fixed line stands between them.
  const push = (m: AgentMessage): void => {
    if (m.role === "user" && out.at(-1)?.role === "user") out.push({ role: "assistant", content: PRUNED_TASK_LINE });
    out.push(m);
  };
  messages.forEach((m, i) => {
    if (i >= line) return void (i === line ? push(m) : out.push(m));
    if (m.role === "tool" && m.toolCallId && drop.has(m.toolCallId)) return;
    if (!m.toolCalls?.length) return void push(m);
    const kept = (m.toolCalls ?? []).filter((c) => !drop.has(c.id));
    if (kept.length === m.toolCalls!.length) return void out.push(m);
    if (kept.length) return void out.push({ ...m, toolCalls: kept });
    // Only the assistant's words remain: a step that said nothing goes with its calls.
    if (m.content.trim() || m.images?.length) {
      const { toolCalls: _drop, ...rest } = m;
      void _drop;
      out.push(rest);
    }
  });
  return { messages: out, ids: [...drop] };
}

/** A compaction's checkpoint: what to put back when the model needs the earlier part again. */
export interface Checkpoint {
  /** The projection as it was before compaction — a snapshot; the stored conversation is untouched. */
  before: AgentMessage[];
  /** Messages before this index were replaced by the summary. */
  upTo: number;
  /** The summary (pinned results included) that stands in for them. */
  summary: string;
}

/**
 * Puts a projection back as it was before its compaction.
 *
 * @param checkpoint - The checkpoint a compaction returned.
 * @returns The pre-compaction copy (a new array; the stored conversation is untouched).
 */
export function restoreCheckpoint(checkpoint: Checkpoint): AgentMessage[] {
  return [...checkpoint.before];
}

/** What {@link compactProjection} returns. */
export interface Compaction {
  /** The copy to send: the older part as a summary, the recent part word for word. */
  messages: AgentMessage[];
  /** Estimated tokens of `messages`. */
  tokens: number;
  /** Where the summary starts (0 when nothing was compacted). */
  upTo: number;
  /** The checkpoint that puts the view back. */
  checkpoint: Checkpoint;
}

/**
 * Compaction to a token budget: when the copy is over it (Haiku 5.5: 90K tokens), the older part is cut at
 * a turn boundary and replaced by the model's summary of it plus the pinned results inside it; the recent
 * turns are sent word for word. Nothing is dropped without a checkpoint, and the stored conversation is
 * never changed — only the copy.
 *
 * @param messages - The copy to fit (not changed).
 * @param opts.pinned - Call ids the user pinned: their results are kept, in the summary when they are cut.
 * @param opts.modelId - The model the request goes to; Haiku 5.5 gets the 90K budget.
 * @param opts.tokens - A budget in tokens (overrides the model's default).
 * @param opts.summary - The model's own summary of the earlier part.
 * @returns The fitted copy, its size, the cut, and the checkpoint.
 */
export function compactProjection(
  messages: readonly AgentMessage[],
  opts: { pinned?: ReadonlySet<string>; modelId?: string; tokens?: number; summary?: string } = {},
): Compaction {
  const before = [...messages];
  const budget = opts.tokens ?? (isHaiku55(opts.modelId) ? HAIKU_5_5_TOKENS : undefined);
  const tokens = projectionTokens(before);
  if (budget === undefined || tokens <= budget) {
    return { messages: before, tokens, upTo: 0, checkpoint: { before, upTo: 0, summary: "" } };
  }
  const budgetChars = budget * CHARS_PER_TOKEN;
  const note =
    opts.summary ??
    `The earlier part of this conversation was compacted to fit this model's context: ${before.length} messages, about ${tokens} tokens.`;
  // The summary plus the pinned results of the removed part; recomputed per cut, since it grows with it.
  const blockAt = (cut: number): string => {
    const pinned = opts.pinned?.size ? pinnedBefore(before.slice(0, cut), opts.pinned) : "";
    return [note, pinned].filter(Boolean).join("\n\n");
  };
  // The system turn (the base prompt) is never cut; it carries the summary instead.
  const head = before[0]?.role === "system" ? 1 : 0;
  const merge = (cut: number): AgentMessage[] => {
    const summary = blockAt(cut);
    return head === 1
      ? [{ ...before[0]!, content: `${before[0]!.content}\n\n${summary}` }, ...before.slice(cut)]
      : [{ role: "system", content: summary }, ...before.slice(cut)];
  };
  // Start at a turn boundary, then move the cut until the kept part and the summary together fit the
  // budget — measured in tokens, so "under 90K" really is under 90K. At least the newest message stays.
  let cut = Math.max(cutPoint(before, Math.floor(budgetChars * 0.6)), head);
  if (cut >= before.length) cut = Math.max(before.length - 1, head);
  // The kept part may not start on a tool result: its assistant call would be cut away and the provider
  // rejects a result with no call.
  const safe = (c: number): number => {
    while (c < before.length - 1 && before[c]?.role === "tool") c++;
    return c;
  };
  cut = safe(cut);
  let out = merge(cut);
  while (cut < before.length - 1 && projectionTokens(out) >= budget) {
    cut = safe(cut + 1);
    out = merge(cut);
  }
  const checkpoint: Checkpoint = { before, upTo: cut, summary: blockAt(cut) };
  return { messages: out, tokens: projectionTokens(out), upTo: cut, checkpoint };
}

/** What {@link projectProviderHistory} returns. */
export interface Projection {
  /** The copy to send; the stored conversation is not changed. */
  messages: AgentMessage[];
  /** Estimated tokens of `messages`. */
  tokens: number;
  /** The call ids left out by deduplication. */
  deduped: string[];
  /** The call ids left out by masking. */
  masked: string[];
  /** The call ids whose call and result were dropped at a task boundary. */
  pruned: string[];
  /** Where compaction cut (0 when nothing was compacted). */
  upTo: number;
  /** The view as it was before compaction — the checkpoint's snapshot, a new array. */
  restore(): AgentMessage[];
}

/** Options of {@link projectProviderHistory}. */
export interface ProjectionOptions {
  /** Call ids the user pinned: never deduplicated, masked or compacted away. */
  pinned?: ReadonlySet<string>;
  /** The model the request goes to: Haiku 5.5 gets the 90K budget. */
  modelId?: string;
  /** Compaction budget in tokens (overrides the model's default). */
  tokens?: number;
  /** The model's own summary of the earlier part, used when compaction runs. */
  summary?: string;
  /** The current task's first message; defaults to the last turn start. */
  boundary?: number;
  /** Observations kept in full (default {@link OBSERVATION_MASK_M}). */
  m?: number;
  /** New observations that move the mask line once (default `m`; see {@link maskLine}). */
  step?: number;
  /** Earlier tasks whose tool steps stay (default 1); older ones keep only their words (see {@link pruneTaskBoundary}). */
  keepTasks?: number;
}

/**
 * Builds the provider projection of a stored conversation: tool-call deduplication, Observation Masking
 * with M = 10 at task boundaries, pruning of older tasks' tool steps, and compaction to the budget (Haiku 5.5: under 90K tokens) with a restore
 * checkpoint. Every pass copies; the canonical local history is never mutated, and `restore()` puts the
 * view back as it was before compaction.
 *
 * @param messages - The stored conversation (not changed).
 * @param opts - Pinned ids, model, budget, summary, boundary, M, step and kept tasks (see {@link ProjectionOptions}).
 * @returns The copy to send, what it saved, and the restore checkpoint.
 */
export function projectProviderHistory(messages: readonly AgentMessage[], opts: ProjectionOptions = {}): Projection {
  const deduped = dedupeToolCalls(messages, { pinned: opts.pinned, boundary: opts.boundary });
  const masked = maskObservations(deduped.messages, { m: opts.m, step: opts.step, pinned: opts.pinned, boundary: opts.boundary });
  const pruned = pruneTaskBoundary(masked.messages, { keepTasks: opts.keepTasks, pinned: opts.pinned });
  const compacted = compactProjection(pruned.messages, {
    pinned: opts.pinned,
    modelId: opts.modelId,
    tokens: opts.tokens,
    summary: opts.summary,
  });
  return {
    messages: compacted.messages,
    tokens: compacted.tokens,
    deduped: deduped.ids,
    masked: masked.ids,
    pruned: pruned.ids,
    upTo: compacted.upTo,
    restore: () => restoreCheckpoint(compacted.checkpoint),
  };
}
