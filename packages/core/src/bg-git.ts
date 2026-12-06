/**
 * Shared rules for the git and agent programs KesherAI runs in the background (Roee, 06.12: the app still felt close
 * to crashing on 0.6.577 while the event loop was free; main.log showed bursts of worktree add/remove, checkpoint
 * commits and rev-parse calls, each one a full git process that walks a big repo under the antivirus).
 *
 * - {@link GIT_FAST_FLAGS}: per-run settings that keep one git run light on a big Windows repo (no fsmonitor daemon to
 *   start, no automatic gc in the middle of a task, the untracked cache so `status`/`add` skip unchanged folders).
 * - {@link Limiter} and {@link backgroundGit}: at most a few background git runs at once, the rest wait in line, so a
 *   burst (a checkpoint, a task's worktree, a fetch and a sync at the same second) does not start them all together.
 */

/**
 * `-c` settings put before the git command of every background run.
 * `gc.auto=0`: no repack in the middle of a turn or a task (the checkpoint stores are packed by `Checkpoints.compact`).
 */
export const GIT_FAST_FLAGS: readonly string[] = ["-c", "core.fsmonitor=false", "-c", "gc.auto=0", "-c", "core.untrackedCache=true", "-c", "core.preloadIndex=true"];

/**
 * Puts {@link GIT_FAST_FLAGS} before git's arguments (once: arguments that already start with them are left as they are).
 *
 * @param args - git's arguments, command first (or with its own `-c` options first).
 * @returns The arguments to run.
 */
export function fastGitArgs(args: readonly string[]): string[] {
  if (args[0] === GIT_FAST_FLAGS[0] && args[1] === GIT_FAST_FLAGS[1]) return [...args];
  return [...GIT_FAST_FLAGS, ...args];
}

/** A small queue that lets at most `max` jobs run at once; the others start in the order they came. */
export class Limiter {
  private running = 0;
  private readonly waiting: Array<() => void> = [];

  /** @param max - How many jobs may run together (at least 1). */
  constructor(private readonly max: number) {}

  /** Jobs running now and jobs waiting (tests and diagnostics). */
  get load(): { running: number; waiting: number } {
    return { running: this.running, waiting: this.waiting.length };
  }

  /**
   * Runs a job when a place is free.
   *
   * @param job - The work; its result (or error) is passed through.
   */
  async run<T>(job: () => Promise<T>): Promise<T> {
    if (this.running >= Math.max(1, this.max)) await new Promise<void>((go) => this.waiting.push(go));
    else this.running++;
    try {
      return await job();
    } finally {
      const next = this.waiting.shift();
      // The place passes straight to the next job (the count stays the same), or is freed.
      if (next) next();
      else this.running--;
    }
  }
}

/** The app-wide line for background git runs (checkpoints, their packing): three at a time. */
export const backgroundGit = new Limiter(3);

/**
 * The task inbox's own line for git (fetches, pushes, task worktrees, the inbox branch, the autonomy pass): two at a
 * time, so a task start, a sync and a finished task's push never run five git processes together (Roee, 06.12).
 */
export const inboxGit = new Limiter(2);
