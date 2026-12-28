/**
 * Keeps the last answer of a slow async read (NS4 helper).
 *
 * When a value is already kept, callers get it immediately with the time it was measured;
 * once it is older than `maxAgeMs`, a background refresh starts. When no value is kept yet,
 * callers wait at most `waitMs` before getting `{ ready: false, measuring: true }`.
 * At most one load runs at a time, and a failed refresh keeps the old value.
 */

/** Options for {@link lastAnswer}. */
export interface LastAnswerOptions {
  /** How long (ms) to wait on a cold start before returning `{ ready: false, measuring: true }`. */
  waitMs?: number;
  /** How old (ms) a kept answer may be before the next read triggers a background refresh. */
  maxAgeMs?: number;
  /** Clock function returning the current time in ms (defaults to `Date.now`). */
  now?: () => number;
}

/** Result returned by the reader produced by {@link lastAnswer}. */
export type LastAnswer<T> =
  | { ready: true; value: T; at: number }
  | { ready: false; measuring: true };

interface KeptEntry<T> {
  value: T;
  at: number;
}

const WAIT_TIMEOUT = Symbol("last-answer-wait-timeout");

/**
 * Wraps a slow async reader so callers get the last kept answer with its timestamp
 * instead of blocking on refreshes.
 *
 * @param load - The slow async reader to call.
 * @param options - Timing and clock options (`waitMs`, `maxAgeMs`, `now`).
 * @returns An async function yielding either the kept answer and its timestamp, or a measuring state.
 */
export function lastAnswer<T>(
  load: () => Promise<T>,
  options: LastAnswerOptions = {},
): () => Promise<LastAnswer<T>> {
  const waitMs = options.waitMs ?? 250;
  const maxAgeMs = options.maxAgeMs ?? 30_000;
  const now = options.now ?? Date.now;

  let kept: KeptEntry<T> | undefined;
  let running: Promise<KeptEntry<T>> | undefined;

  const startLoad = (): Promise<KeptEntry<T>> => {
    if (running) return running;
    let raw: Promise<T>;
    try {
      raw = load();
    } catch (err) {
      raw = Promise.reject(err);
    }
    const job = raw.then(
      (value) => {
        const entry: KeptEntry<T> = { value, at: now() };
        kept = entry;
        if (running === job) running = undefined;
        return entry;
      },
      (err: unknown) => {
        if (running === job) running = undefined;
        throw err;
      },
    );
    running = job;
    // Prevent unhandled rejections when callers receive the old value or time out.
    job.catch(() => undefined);
    return job;
  };

  return async (): Promise<LastAnswer<T>> => {
    if (kept) {
      if (now() - kept.at >= maxAgeMs) startLoad();
      return { ready: true, value: kept.value, at: kept.at };
    }

    const job = startLoad();
    if (waitMs <= 0) return { ready: false, measuring: true };

    let timer: ReturnType<typeof setTimeout> | undefined;
    const timeout = new Promise<typeof WAIT_TIMEOUT>((resolve) => {
      timer = setTimeout(() => resolve(WAIT_TIMEOUT), waitMs);
    });
    try {
      const outcome = await Promise.race([job, timeout]);
      if (outcome === WAIT_TIMEOUT) return { ready: false, measuring: true };
      return { ready: true, value: outcome.value, at: outcome.at };
    } finally {
      if (timer !== undefined) clearTimeout(timer);
    }
  };
}
