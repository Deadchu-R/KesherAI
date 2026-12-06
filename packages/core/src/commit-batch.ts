/**
 * Batches the task inbox's git commits (Roee, 06.12: 91 `git commit` calls in two hours, then ~28 in 17 minutes, each
 * with an add, a pull, a push and a credential lookup). The files themselves are written at once (readable right
 * away); only the commit waits. It goes out when no write came for `quietMs` (a trailing debounce), and at the latest
 * `maxWaitMs` after the first write it carries, so a steady stream of results still lands every few minutes. One
 * commit stages every pending path together; a batch whose files changed nothing makes no commit at all.
 */

/**
 * Makes the commit for a batch: stages every pending path, commits with the message and pushes. It is expected to do
 * nothing (no commit, no pull, no push) when nothing changed.
 */
export type BatchCommit = (message: string) => Promise<void>;

/** The timing of a {@link CommitBatcher}. */
export interface BatchTiming {
  /** How long after the last write the commit goes out (0: at once, with the write; the default for tests). */
  quietMs: number;
  /** The longest a write waits for its commit while more keep coming (default: 5 minutes). */
  maxWaitMs?: number;
}

/**
 * Joins the messages of the writes in a batch into one commit message.
 *
 * @param messages - The messages, in the order they arrived.
 * @returns The one message itself, or `inbox: N updates` with the messages listed (at most 20 lines).
 */
export function batchMessage(messages: readonly string[]): string {
  const unique = [...new Set(messages)];
  if (unique.length === 1) return unique[0]!;
  const shown = unique.slice(0, 20).map((m) => `- ${m.replace(/^inbox: /, "")}`);
  if (unique.length > shown.length) shown.push(`- and ${unique.length - shown.length} more`);
  return `inbox: ${unique.length} updates\n\n${shown.join("\n")}`;
}

/**
 * Collects the inbox's writes and commits them together. Writes and commits run one at a time through
 * {@link CommitBatcher.exclusive}, so a file is never written while a commit pulls or rebases its folder.
 */
export class CommitBatcher {
  /** The messages of the writes that wait for a commit. */
  private pending: string[] = [];
  /** When the first of them came (the max-wait clock), or undefined when none waits. */
  private firstAt: number | undefined;
  private timer: unknown;
  /** Writes and commits, one after another. */
  private chain: Promise<unknown> = Promise.resolve();
  private readonly maxWaitMs: number;

  /**
   * @param commit - Makes one commit for a batch.
   * @param timing - The debounce and the longest wait.
   * @param onError - Told when a commit fails (its writes stay pending and go out with the next batch).
   * @param now - The clock (tests pass a fake).
   * @param setTimer - A timer (tests pass a fake). Unref'd: a write no longer waits on it, and a commit missed when
   *   the app ends is made by the next one (the files stay in the folder, and every pending path is staged).
   * @param clearTimer - Cancels it.
   */
  constructor(
    private readonly commit: BatchCommit,
    private readonly timing: BatchTiming,
    private readonly onError: (e: unknown) => void = () => undefined,
    private readonly now: () => number = Date.now,
    private readonly setTimer: (fn: () => void, ms: number) => unknown = (fn, ms) => setTimeout(fn, ms).unref(),
    private readonly clearTimer: (t: unknown) => void = (t) => clearTimeout(t as ReturnType<typeof setTimeout>),
  ) {
    this.maxWaitMs = Math.max(timing.quietMs, timing.maxWaitMs ?? 5 * 60_000);
  }

  /**
   * Runs `fn` when no commit or other write is running (for writing the files of a batch).
   *
   * @param fn - The work.
   * @returns What `fn` returns.
   */
  exclusive<T>(fn: () => Promise<T>): Promise<T> {
    const run = this.chain.then(fn, fn);
    this.chain = run.catch(() => undefined);
    return run;
  }

  /**
   * Notes a write whose files are already in place; its commit goes out with the batch.
   *
   * @param message - Its commit message.
   * @returns Settles at once, or (with `quietMs` 0) when the commit was made; a failed commit rejects only then.
   */
  async mark(message: string): Promise<void> {
    const at = this.now();
    this.pending.push(message);
    this.firstAt ??= at;
    if (this.timing.quietMs <= 0) return this.flush(true);
    if (this.timer !== undefined) this.clearTimer(this.timer);
    const wait = Math.max(0, Math.min(this.timing.quietMs, this.firstAt + this.maxWaitMs - at));
    this.timer = this.setTimer(() => void this.flush(), wait);
  }

  /** How many writes wait for a commit. */
  get waiting(): number {
    return this.pending.length;
  }

  /**
   * Commits what waits now (also called when the app closes, so nothing is left uncommitted).
   *
   * @param rethrow - Reject when the commit fails (it is reported to `onError` either way).
   */
  async flush(rethrow = false): Promise<void> {
    if (this.timer !== undefined) this.clearTimer(this.timer);
    this.timer = undefined;
    if (!this.pending.length) return;
    const batch = this.pending;
    this.pending = [];
    this.firstAt = undefined;
    await this.exclusive(async () => {
      try {
        await this.commit(batchMessage(batch));
      } catch (e) {
        // Kept for the next batch (not retried on a timer of its own, so a lasting failure is not a loop).
        this.pending = [...batch, ...this.pending];
        this.firstAt ??= this.now();
        this.onError(e);
        if (rethrow) throw e;
      }
    });
  }
}
