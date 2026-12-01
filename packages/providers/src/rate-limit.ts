/**
 * Rate and concurrency limits of a model service: telling them from real failures, how long to wait, and keeping one
 * request in flight per service. A limit is not a failure: the request goes again after a wait, or on another model.
 */

/** Words an answer uses when the service is busy or limited, not broken. */
const LIMIT_RE = /concurrent|concurrency|rate[\s_-]?limit|too many requests|\b429\b|quota exceeded|requests? per (minute|second)|try again (later|in)/i;

/**
 * Whether an error text means the service is limiting us (too many parallel chats, too many requests) and the same
 * request is worth repeating after a wait.
 *
 * @param message - The error text (an HTTP answer, a chat's last error).
 * @returns True for a concurrency or rate limit.
 */
export function isRateLimitError(message: string | undefined): boolean {
  return !!message && LIMIT_RE.test(message);
}

/**
 * The wait before retry number `attempt` of a limited request: 30 s, then growing to 90 s, with a small spread so
 * several waiting callers do not return together.
 *
 * @param attempt - 1 for the first retry.
 * @param random - A number in [0, 1) (injectable for tests).
 * @returns Milliseconds, between 30 000 and 90 000.
 */
export function limitBackoffMs(attempt: number, random: () => number = Math.random): number {
  const base = Math.min(90_000, 30_000 + Math.max(0, attempt - 1) * 20_000);
  return Math.min(90_000, Math.round(base + random() * 5_000));
}

/**
 * Lets one holder at a time through per key (first come, first served). Used so only one request to a service that
 * limits parallel chats (GhostCLI) is in flight across self-work, the dispatcher and the inbox lanes.
 */
export class KeyedSerializer {
  private readonly tails = new Map<string, Promise<void>>();

  /**
   * Waits for the turn of `key`, then returns the function that gives the turn up (call it exactly once, in a `finally`).
   *
   * @param key - The service.
   * @param signal - Leaves the line when aborted (rejects with the abort reason).
   * @returns The release function.
   */
  async acquire(key: string, signal?: AbortSignal): Promise<() => void> {
    const before = this.tails.get(key) ?? Promise.resolve();
    let release!: () => void;
    const mine = new Promise<void>((r) => (release = r));
    const tail = before.then(() => mine);
    this.tails.set(key, tail);
    const cleanup = () => {
      if (this.tails.get(key) === tail) this.tails.delete(key);
    };
    void tail.then(cleanup);
    try {
      await new Promise<void>((resolve, reject) => {
        if (signal?.aborted) return reject(signal.reason ?? new Error("Aborted"));
        const onAbort = () => reject(signal!.reason ?? new Error("Aborted"));
        signal?.addEventListener("abort", onAbort, { once: true });
        before.then(() => {
          signal?.removeEventListener("abort", onAbort);
          resolve();
        });
      });
    } catch (e) {
      release();
      throw e;
    }
    let done = false;
    return () => {
      if (done) return;
      done = true;
      release();
    };
  }

  /**
   * Runs `fn` when it is `key`'s turn.
   *
   * @param key - The service.
   * @param fn - The work.
   * @param signal - Leaves the line when aborted.
   */
  async run<T>(key: string, fn: () => Promise<T>, signal?: AbortSignal): Promise<T> {
    const release = await this.acquire(key, signal);
    try {
      return await fn();
    } finally {
      release();
    }
  }
}

/** The one line shared by every provider instance in this process. */
export const providerLine = new KeyedSerializer();

/** Providers whose parallel chats are limited by the service: one request at a time (GhostCLI: "concurrent conversation limit"). */
export const SERIAL_PROVIDERS: ReadonlySet<string> = new Set(["ghostcli"]);
