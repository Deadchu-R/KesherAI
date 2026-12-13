/**
 * The trace of one `fanout_synthesize` run, stored with the chat (research gemini-2026-12-01-kesherai-agents-models-
 * talking, "Agent trace": the user can inspect every hop). The core tool (packages/core/src/fanout-tool.ts) puts it in
 * its step's `surface` field; the chat shows it as a card in the message and a details panel (apps/web FanoutTrace.tsx),
 * on the PC, the phone and over remote alike. It is data only: the parser here is tolerant and caps every field, so a
 * stored chat from an older or damaged run still opens.
 */

/** The surface data kind of a fan-out trace. */
export const FANOUT_TRACE_KIND = "fanout-trace";

/** One hop as stored: who it was, its small question, what it wrote and its typed report. */
export interface FanoutTraceHop {
  role: "planner" | "worker" | "synthesizer";
  /** The worker's number (0-based). */
  index?: number;
  /** The worker's small question. */
  subtask?: string;
  /** The model that ran this hop. */
  model?: string;
  /** Milliseconds from the start of the run until this hop finished. */
      ms?: number;
      /** Tokens this hop used (input + output), when reported. */
      tokens?: number;
      failed?: boolean;
  /** What the role wrote (cut). */
  text?: string;
  /** The worker's report: findings, confidence 0-1 and open questions. */
  findings?: string[];
  confidence?: number;
  openQuestions?: string[];
}

/** A whole run: the question, the total time and the hops in the order they finished. */
export interface FanoutTrace {
  question: string;
  /** When it finished (ms since the epoch); also the item's id. */
  at: number;
  /** Total milliseconds. */
  ms: number;
  hops: FanoutTraceHop[];
}

/** Caps that keep a stored trace small (a run has at most 8 hops). */
export const FANOUT_TRACE_LIMITS = { hops: 8, question: 1200, subtask: 300, text: 2000, model: 120, items: 8, itemChars: 400 } as const;

const ROLES = new Set(["planner", "worker", "synthesizer"]);

/** @returns `v` as a trimmed string cut to `max`, or undefined when it is not a non-empty string. */
function str(v: unknown, max: number): string | undefined {
  if (typeof v !== "string") return undefined;
  const t = v.trim();
  return t ? t.slice(0, max) : undefined;
}

/** @returns `v` as a list of short strings (at most `FANOUT_TRACE_LIMITS.items`), or undefined when none. */
function strs(v: unknown): string[] | undefined {
  if (!Array.isArray(v)) return undefined;
  const out = v.map((x) => str(x, FANOUT_TRACE_LIMITS.itemChars)).filter((x): x is string => !!x).slice(0, FANOUT_TRACE_LIMITS.items);
  return out.length ? out : undefined;
}

/** @returns `v` as a non-negative whole number, or undefined. */
function nonNeg(v: unknown): number | undefined {
  return typeof v === "number" && Number.isFinite(v) && v >= 0 ? Math.round(v) : undefined;
}

/**
 * Reads one stored hop.
 *
 * @param raw - The hop as stored.
 * @returns The hop with every field checked and cut, or undefined when its role is unknown.
 */
function parseHop(raw: unknown): FanoutTraceHop | undefined {
  if (!raw || typeof raw !== "object") return undefined;
  const h = raw as Record<string, unknown>;
  if (typeof h.role !== "string" || !ROLES.has(h.role)) return undefined;
  const hop: FanoutTraceHop = { role: h.role as FanoutTraceHop["role"] };
  const index = nonNeg(h.index);
  if (index !== undefined) hop.index = Math.min(index, 99);
  const subtask = str(h.subtask, FANOUT_TRACE_LIMITS.subtask);
  if (subtask) hop.subtask = subtask;
  const model = str(h.model, FANOUT_TRACE_LIMITS.model);
  if (model) hop.model = model;
  const ms = nonNeg(h.ms);
      if (ms !== undefined) hop.ms = ms;
      const tokens = nonNeg(h.tokens);
      if (tokens !== undefined) hop.tokens = tokens;
      if (h.failed === true) hop.failed = true;
  const text = str(h.text, FANOUT_TRACE_LIMITS.text);
  if (text) hop.text = text;
  const findings = strs(h.findings);
  if (findings) hop.findings = findings;
  if (typeof h.confidence === "number" && Number.isFinite(h.confidence)) hop.confidence = Math.min(1, Math.max(0, h.confidence));
  const open = strs(h.openQuestions);
  if (open) hop.openQuestions = open;
  return hop;
}

/**
 * Reads a stored fan-out trace (a step's `surface.data`).
 *
 * @param raw - The data as stored.
 * @returns The trace with every field checked and cut, or undefined when it has no question, time or hops.
 */
export function parseFanoutTrace(raw: unknown): FanoutTrace | undefined {
  if (!raw || typeof raw !== "object") return undefined;
  const t = raw as Record<string, unknown>;
  const question = str(t.question, FANOUT_TRACE_LIMITS.question);
  const at = nonNeg(t.at);
  if (!question || !at || !Array.isArray(t.hops)) return undefined;
  const hops = t.hops.slice(0, FANOUT_TRACE_LIMITS.hops).map(parseHop).filter((h): h is FanoutTraceHop => !!h);
  if (!hops.length) return undefined;
  return { question, at, ms: nonNeg(t.ms) ?? 0, hops };
}

/**
 * A short count of a trace for the card's head.
 *
 * @param t - The trace.
 * @returns How many workers ran and how many of them failed.
 */
export function fanoutCounts(t: FanoutTrace): { workers: number; failed: number } {
  const workers = t.hops.filter((h) => h.role === "worker");
  return { workers: workers.length, failed: workers.filter((h) => h.failed).length };
}
