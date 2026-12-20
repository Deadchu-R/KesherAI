/**
 * Provider batch APIs (r-20261205-236): many prompts sent at once, answered within a day, at about half the normal
 * price. The {@link BatchProvider} interface is what the task inbox's batch runner (packages/core/src/batch-runner.ts)
 * uses; each provider's adapter lives in its own small file (`batch-anthropic.ts`, `batch-gemini.ts`).
 *
 * Safety: every adapter takes an injectable `fetch` (tests never touch the network) and reads its key through a
 * function, so the key is never stored on the object, logged, or put in an error text.
 */

/** The `fetch` an adapter uses (the global one by default; a fake in tests). */
export type BatchFetch = (url: string, init: { method: string; headers: Record<string, string>; body?: string; signal?: AbortSignal }) => Promise<{ ok: boolean; status: number; text: () => Promise<string> }>;

/** One prompt of a batch. */
export interface BatchRequest {
  /** The caller's id for the item (a task id); comes back with its result. */
  id: string;
  /** The model to answer with (the provider's own id). */
  model: string;
  /** The user prompt. */
  prompt: string;
  /** An optional system prompt. */
  system?: string;
  /** The answer's token limit (default 8000). */
  maxTokens?: number;
}

/** One item's outcome. */
export interface BatchItemResult {
  id: string;
  ok: boolean;
  /** The answer's text, when ok. */
  text?: string;
  /** Why it failed, when not ok (the provider's words, short; never a key). */
  error?: string;
  /** Tokens the provider reported for the item. */
  inputTokens?: number;
  outputTokens?: number;
}

/** A batch's state: still working, ended (results ready), or ended without results. */
export type BatchRunState = "running" | "ended" | "failed" | "cancelled" | "expired";

/** What a poll learned. */
export interface BatchPoll {
  state: BatchRunState;
  /** Per-item results, once `ended`. */
  results?: BatchItemResult[];
  /** Why the whole batch failed, when it did. */
  error?: string;
}

/** A provider's batch endpoint. */
export interface BatchProvider {
  /** "anthropic", "gemini" … (the planner's provider names, shared batch-plan.ts). */
  readonly provider: string;
  /** Sends the items as one batch; resolves with the provider's batch id. */
  submit(items: readonly BatchRequest[], signal?: AbortSignal): Promise<string>;
  /** Reads a batch's state, and its results once it ended. */
  poll(batchId: string, signal?: AbortSignal): Promise<BatchPoll>;
  /** Asks the provider to stop a batch (best effort). */
  cancel(batchId: string, signal?: AbortSignal): Promise<void>;
}

/** What every adapter takes. */
export interface BatchAdapterOptions {
  /** Reads the provider's key when a request is made (never kept on the adapter). */
  key: () => string | undefined;
  /** The `fetch` to use; default the global one. */
  fetch?: BatchFetch;
  /** The API's base URL (tests and proxies); each adapter has its own default. */
  baseUrl?: string;
}

/** The global fetch as a {@link BatchFetch}. */
export const globalBatchFetch: BatchFetch = (url, init) => fetch(url, init);

/**
 * One JSON request with a readable error that never holds the key (only the status and the start of the body).
 *
 * @param f - The fetch.
 * @param what - A short name for the error ("Anthropic batch submit").
 * @param url - The URL (the key is never in it: every adapter sends it as a header).
 * @param init - Method, headers and body.
 * @returns The parsed JSON (or the raw text when `raw`).
 */
export async function batchCall(f: BatchFetch, what: string, url: string, init: Parameters<BatchFetch>[1], raw = false): Promise<unknown> {
  const r = await f(url, init);
  const text = await r.text();
  if (!r.ok) throw new Error(`${what} → ${r.status}: ${errorWords(text)}`);
  if (raw) return text;
  try {
    return text ? JSON.parse(text) : {};
  } catch {
    throw new Error(`${what}: the answer was not JSON.`);
  }
}

/**
 * The provider's error message from a JSON error body (`{error:{message}}`), else the body's start; cut to 300.
 *
 * @param text - The body.
 * @returns A short reason.
 */
export function errorWords(text: string): string {
  try {
    const j = JSON.parse(text) as { error?: { message?: unknown } | string; message?: unknown };
    const m = typeof j.error === "string" ? j.error : typeof j.error?.message === "string" ? j.error.message : typeof j.message === "string" ? j.message : undefined;
    if (m) return m.slice(0, 300);
  } catch {
    /* not JSON */
  }
  return text.replace(/\s+/g, " ").trim().slice(0, 300) || "no details";
}

/**
 * Item ids the providers accept (letters, digits, `_` and `-`, at most 64): a task id like `r-20261205-236` passes as
 * is; anything else is made safe and must be mapped back by the caller.
 *
 * @param id - The caller's id.
 * @returns The id the provider gets.
 */
export function batchCustomId(id: string): string {
  return id.replace(/[^A-Za-z0-9_-]/g, "_").slice(0, 64) || "item";
}
