/**
 * Batches the task inbox's git commits (Roee, 06.12: 91 `git commit` calls in two hours, each with a pull, a push and a
 * credential lookup). Writes that arrive within a short window go out as one commit; every caller's promise settles
 * when that commit does, so "written" still means "committed".
 */

/** One file of the inbox branch: its path and text. */
export type BatchFile = [path: string, text: string];

/** Makes the commit for a batch (files merged, one message). */
export type BatchCommit = (files: BatchFile[], message: string) => Promise<void>;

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

/** Collects writes for `delayMs`, then commits them together. */
export class CommitBatcher {
  private pending: Array<{ files: BatchFile[]; message: string; ok: () => void; fail: (e: unknown) => void }> = [];
  private timer: unknown;

  /**
   * @param commit - Makes one commit for a batch.
   * @param delayMs - How long a write waits for others (0: only writes of the same moment are joined).
   * @param setTimer - A timer (tests pass a fake).
   * @param clearTimer - Cancels it.
   */
  constructor(
    private readonly commit: BatchCommit,
    private readonly delayMs: number,
    // Not unref'd: callers wait on this timer, so the process stays up until the batch is committed (a few seconds).
    private readonly setTimer: (fn: () => void, ms: number) => unknown = (fn, ms) => setTimeout(fn, ms),
    private readonly clearTimer: (t: unknown) => void = (t) => clearTimeout(t as ReturnType<typeof setTimeout>),
  ) {}

  /**
   * Queues a write.
   *
   * @param files - Its files (a later write of the same path replaces an earlier one in the batch).
   * @param message - Its commit message.
   * @returns Settles when the batch it went out in was committed (or failed).
   */
  add(files: BatchFile[], message: string): Promise<void> {
    return new Promise<void>((ok, fail) => {
      this.pending.push({ files, message, ok, fail });
      this.timer ??= this.setTimer(() => void this.flush(), this.delayMs);
    });
  }

  /** Commits what waits now (also called when the app closes, so nothing is lost). */
  async flush(): Promise<void> {
    if (this.timer !== undefined) this.clearTimer(this.timer);
    this.timer = undefined;
    const batch = this.pending;
    this.pending = [];
    if (!batch.length) return;
    const files = new Map<string, string>();
    for (const w of batch) for (const [path, text] of w.files) files.set(path, text);
    // One commit at a time: a batch that fills while another is being pushed waits for it.
    const run = this.chain.then(async () => {
      try {
        await this.commit([...files], batchMessage(batch.map((w) => w.message)));
        for (const w of batch) w.ok();
      } catch (e) {
        for (const w of batch) w.fail(e);
      }
    });
    this.chain = run;
    await run;
  }

  private chain: Promise<void> = Promise.resolve();
}
