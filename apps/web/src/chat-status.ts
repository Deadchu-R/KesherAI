/** "/status" in the message box: the chat's model, how much context the last call used, and the tokens so far. */

/** The usage events this reads (as the chat sends them). */
export type UsageLike = { type: string } & ({ type: "usage"; role: string; input: number; output: number; cached?: number } | object);

/**
 * Adds up a chat's usage.
 *
 * @param events - The chat's events.
 * @returns The last main call's prompt size (the context in use), and all input and output tokens.
 */
export function chatStatus(events: UsageLike[]): { context: number; input: number; output: number; cached: number; calls: number } {
  let context = 0;
  let input = 0;
  let output = 0;
  let cached = 0;
  let calls = 0;
  for (const e of events) {
    if (e.type !== "usage" || !("input" in e)) continue;
    const u = e as { role: string; input: number; output: number; cached?: number };
    calls++;
    input += u.input;
    output += u.output;
    if (u.cached) cached += u.cached;
    if (u.role === "main") context = u.input;
  }
  return { context, input, output, cached, calls };
}

/** 12345 → "12.3K". */
export const kTokens = (n: number) => (n >= 1000 ? `${(n / 1000).toFixed(n >= 100_000 ? 0 : 1)}K` : String(n));

/** The share of the context in use from which the composer offers to compact (as Cursor and Claude Code warn). */
export const COMPACT_AT = 0.8;

/**
 * How full the model's context is, for the composer's ring.
 *
 * @param context - The last main call's prompt size (from {@link chatStatus}).
 * @param window - Tokens the model can read (the session's `contextTokens`).
 * @returns 0–1, or `undefined` before the first call or when the window is unknown.
 */
export function contextShare(context: number, window?: number): number | undefined {
  if (!window || window <= 0 || context <= 0) return undefined;
  return Math.min(1, context / window);
}

/** The events the image-fork and cache helpers read (as the chat sends them). */
export type TimedLike = { type: string; seq: number; at?: string; role?: string; images?: number; cacheTtl?: number; text?: string };

/**
 * Where to offer "Continue without the picture" (task r-20261203-34, as Claude and ChatGPT advise: a picture is
 * paid for again on every later turn while it stays in the history). A branch rebuilds the model's memory from the
 * text alone (conversations.ts `branch`), so forking at the answer keeps the analysis and drops the picture.
 *
 * @param events - The chat's events.
 * @returns The seq of the last answer when the main call that wrote it carried a picture; otherwise undefined.
 */
export function imageForkAt(events: readonly TimedLike[]): number | undefined {
  let images = 0;
  let answer: number | undefined;
  for (const e of events) {
    if (e.type === "user") {
      images = 0;
      answer = undefined;
    } else if (e.type === "usage" && e.role === "main") images = e.images ?? 0;
    else if (e.type === "assistant" && e.text?.trim()) answer = images > 0 ? e.seq : undefined;
  }
  return answer;
}

/** The prompt cache's clock: how long until it runs out (negative: ran out that long ago). */
export interface CacheClock {
  /** Milliseconds left; at or below 0 the cache is gone. */
  leftMs: number;
  /** `fresh`: more than {@link CACHE_WARN_MS} left; `soon`: inside the last {@link CACHE_WARN_MS}; `expired`: gone (shown for {@link CACHE_EXPIRED_SHOW_MS}). */
  state: "fresh" | "soon" | "expired";
}

/** From how long before the end the chat warns that the prompt cache is about to run out. */
export const CACHE_WARN_MS = 60_000;
/** How long after it ran out the chat still says so (afterwards the note would only be noise). */
export const CACHE_EXPIRED_SHOW_MS = 30 * 60_000;

/**
 * The prompt cache's expiry for the composer's chip: taken from the last main call when its provider said the
 * cache runs out on its own (`cacheTtl`, cloud OpenAI-style servers). Runs over the whole TTL: `fresh` while
 * plenty of time is left, `soon` in the last minute, `expired` for the next half hour.
 *
 * @param events - The chat's events.
 * @param now - The current time in ms.
 * @returns The clock while any of the three states applies; undefined otherwise (no timed cache, or long gone).
 */
export function cacheClock(events: readonly TimedLike[], now: number): CacheClock | undefined {
  let last: TimedLike | undefined;
  for (const e of events) if (e.type === "usage" && e.role === "main") last = e;
  if (!last?.cacheTtl || !last.at) return undefined;
  const at = Date.parse(last.at);
  if (!Number.isFinite(at)) return undefined;
  const leftMs = at + last.cacheTtl * 1000 - now;
  if (leftMs < -CACHE_EXPIRED_SHOW_MS) return undefined;
  return { leftMs, state: leftMs > CACHE_WARN_MS ? "fresh" : leftMs > 0 ? "soon" : "expired" };
}
