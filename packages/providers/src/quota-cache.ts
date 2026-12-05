/**
 * A small TTL cache for quota/stats readers (task r-20261202-64): Antigravity's local language server, Gemini CLI's
 * `/stats model`, and any other probe that should not be called on every page refresh. The cache returns the last
 * reading while it is fresh, and only calls the underlying reader when the TTL has passed.
 *
 * Pure state machine with an injected clock and runner, so tests drive time directly. The caller decides what
 * "fresh" means per provider (Antigravity: a few minutes; Gemini CLI: longer). Nothing is guessed: when the
 * reader fails or returns undefined, the previous value stays until the next successful call.
 */

/** One cached reading: the value and when it was obtained. */
export interface QuotaCacheEntry<T> {
  value: T;
  /** When the value was read (ms since epoch). */
  readAt: number;
}

/** What the wrapper needs from its environment. */
export interface QuotaCacheDeps<T> {
  /** The current time (ms). Tests pass a fake. */
  now: () => number;
  /** Calls the underlying reader. Returns undefined when the probe cannot run right now. */
  read: () => Promise<T | undefined>;
}

/**
 * Wraps a quota/stats reader with a TTL. Thread-safe in the sense that concurrent calls share one in-flight read:
 * the first caller starts it, later callers wait for the same promise instead of spawning another probe.
 */
export class QuotaCache<T> {
  private entry: QuotaCacheEntry<T> | undefined;
  private pending: Promise<T | undefined> | undefined;

  constructor(private readonly deps: QuotaCacheDeps<T>) {}

  /**
   * Returns a fresh reading when available, otherwise triggers one read (shared across concurrent callers).
   *
   * @param ttlMs - How long a reading stays fresh (ms). 0 forces a re-read.
   * @returns The value, or undefined when no reading exists yet and the probe failed.
   */
  async get(ttlMs: number): Promise<T | undefined> {
    const now = this.deps.now();
    if (this.entry && ttlMs > 0 && now - this.entry.readAt < ttlMs) return this.entry.value;
    if (!this.pending) {
      this.pending = this.deps
        .read()
        .then((v) => {
          if (v !== undefined) this.entry = { value: v, readAt: this.deps.now() };
          return v;
        })
        .finally(() => {
          this.pending = undefined;
        });
    }
    return this.pending;
  }

  /** The last successful reading, even when stale (for diagnostics and the UI's "read at" label). */
  peek(): QuotaCacheEntry<T> | undefined {
    return this.entry;
  }

  /** Drops the cached value (tests, or when the user asks for a fresh read). */
  clear(): void {
    this.entry = undefined;
  }
}