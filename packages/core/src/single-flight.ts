/**
 * Work that is asked for again while it still runs is done once (2026-12, after an update the task list piled up:
 * every page and phone polled /api/task-inbox every 3 s and each poll redid the same heavy state while the last one
 * had not ended, so the server got slower the more it was asked).
 */

/** Shares one running call per key. */
export class SingleFlight {
  private readonly running = new Map<string, Promise<unknown>>();

  /**
   * Runs `fn`, or joins the call with the same key that is still running (both get its answer, or its error).
   *
   * @param key - What makes two calls the same work (for example the viewer kind and the time zone).
   * @param fn - The work.
   * @returns The answer of the shared call.
   */
  run<T>(key: string, fn: () => Promise<T>): Promise<T> {
    const old = this.running.get(key);
    if (old) return old as Promise<T>;
    const p = fn().finally(() => {
      if (this.running.get(key) === p) this.running.delete(key);
    });
    this.running.set(key, p);
    return p;
  }

  /** How many calls run now (for tests). */
  get size(): number {
    return this.running.size;
  }
}

/**
 * Keeps the last answer of a slow reading for `ttlMs` and shares a call that is still running, so a reading that many
 * polls ask for runs once per period. A failed reading is not kept.
 *
 * @param read - The reading.
 * @param ttlMs - How long an answer is reused.
 * @param now - The clock (ms), for tests.
 * @returns A function that gives the reading's newest answer.
 */
export function cachedReading<T>(read: () => Promise<T>, ttlMs: number, now: () => number = Date.now): () => Promise<T> {
  let kept: { at: number; value: T } | undefined;
  const flight = new SingleFlight();
  return async () => {
    if (kept && now() - kept.at < ttlMs) return kept.value;
    return flight.run("r", async () => {
      const value = await read();
      kept = { at: now(), value };
      return value;
    });
  };
}
