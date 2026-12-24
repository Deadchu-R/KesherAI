/**
 * A turn whose loop runs outside the session (kesherd, design D5 stage D): the other side asks the local model and
 * decides what happens next; the session keeps the chat and does everything else, so tool calls, permission rules,
 * approvals, taint labels, hooks, events and context fitting are the same code as in its own loop. No answer from the
 * other side never runs a tool: the session then goes on with its own loop.
 */
import type { AgentMessage, ToolCall, ToolSpec } from "@kesher/shared";

/** What the other side is told when a turn starts. */
export interface DelegatedStart {
  maxSteps: number;
  finalStepReport: boolean;
  /** "Keep answers short": the most lines, when it applies. */
  shortAnswers?: number;
  sendFiles: boolean;
  manySteps: boolean;
  /** Every tool's name. */
  tools: string[];
}

/** One thing the loop did, or asks for. */
export interface DelegatedItem {
  delta?: string;
  event?: { type?: string; text?: string; by?: string };
  message?: AgentMessage;
  load?: string;
  reply?: { reply: { text: string; toolCalls: ToolCall[]; usage?: { inputTokens?: number; outputTokens?: number; cachedTokens?: number; cacheWriteTokens?: number; cacheTtlMs?: number }; truncated?: boolean }; extra?: boolean; waitMs?: number; writeMs?: number };
  ask?: { kind: "step"; last: boolean } | { kind: "again" } | { kind: "tools"; calls: ToolCall[] };
  end?: { ok: boolean; error?: string };
}

/** A running turn on the other side. */
export interface DelegatedLink {
  /**
   * Hands over the answer to the last question and waits for what comes next.
   *
   * @param answer - The answer, when a question is open.
   * @returns The items; undefined when the turn is lost (the session goes on itself).
   */
  next(answer?: unknown): Promise<DelegatedItem[] | undefined>;
  /** Stops it. */
  cancel(): void;
}

/** Where a turn can run. */
export interface TurnDelegate {
  /** @returns The running turn; undefined to run it here. */
  start(spec: DelegatedStart): Promise<DelegatedLink | undefined>;
  /**
   * The model request for this step, as this app's provider would send it, after the same wait for the engine.
   *
   * @returns The answer's `request` (`bare`: the same with no tools, for a retry that offers none; `llama` for
   *   llama.cpp); undefined when this step cannot run there.
   */
  prepare(messages: AgentMessage[], tools: ToolSpec[], signal: AbortSignal): Promise<{ request: unknown; bare?: unknown; llama?: { slots: number; parallelChats: number } } | undefined>;
  /**
   * The same wait again, before a second model call of one step.
   *
   * @returns False when the call should be left out.
   */
  again(signal: AbortSignal): Promise<boolean>;
  /** A word of the answer came (the other side's model is not silent). */
  wrote(): void;
  /**
   * A model call ended.
   *
   * @param chars - The answer's length.
   * @param writeMs - From its first word to its end; unset when no word came.
   */
  answered(chars: number, writeMs?: number): void;
  /** The turn ended there in this error (this app's loop goes on from here). */
  failed(message: string): void;
  /** The step's model call ended, or will not happen: the engine is free again. Safe to call twice. */
  release(): void;
}
