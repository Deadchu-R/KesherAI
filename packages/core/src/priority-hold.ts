/**
 * The light profile's "lower priority" action (heavy-app.ts): while a game or heavy program runs, the model processes
 * KesherAI keeps running (ComfyUI with its editor open, a server that was not unloaded) get a below-normal processor
 * priority, so the game wins the cores. When the profile ends, each process gets back the priority it had before (so
 * the guard's own "gentle" setting, gpu-guard.ts, is not undone). Processes that ended meanwhile are skipped.
 */
import { constants, getPriority, setPriority } from "node:os";

/** The OS calls (tests pass fakes). */
export interface PriorityOs {
  get(pid: number): number;
  set(pid: number, priority: number): void;
}

const realOs: PriorityOs = { get: (pid) => getPriority(pid), set: (pid, p) => setPriority(pid, p) };

/** Lowers and restores the priority of a changing set of processes. */
export class PriorityHold {
  /** The processes lowered by this hold, with the priority each had before. */
  private readonly before = new Map<number, number>();

  /**
   * @param pids - The processes to lower now (read at each call: a model started during the game is lowered too).
   * @param os - The OS calls.
   */
  constructor(private readonly pids: () => number[], private readonly os: PriorityOs = realOs) {}

  /**
   * Lowers every process in the list that is not lowered yet (and is not already as low or lower). Safe to call often.
   *
   * @returns How many processes were lowered now.
   */
  lower(): number {
    const low = constants.priority.PRIORITY_BELOW_NORMAL;
    let n = 0;
    for (const pid of new Set(this.pids())) {
      if (this.before.has(pid)) continue;
      try {
        const was = this.os.get(pid);
        // Higher numbers are lower priority (nice values); already that low: left as it is, and not restored later.
        if (was >= low) continue;
        this.os.set(pid, low);
        this.before.set(pid, was);
        n++;
      } catch {
        // the process just ended, or it is not ours to change
      }
    }
    return n;
  }

  /**
   * Gives each lowered process back the priority it had.
   *
   * @returns How many were restored (ended processes are not counted).
   */
  restore(): number {
    let n = 0;
    for (const [pid, was] of this.before) {
      try {
        this.os.set(pid, was);
        n++;
      } catch {
        // ended meanwhile
      }
    }
    this.before.clear();
    return n;
  }

  /** @returns How many processes this hold keeps lowered now. */
  get size(): number {
    return this.before.size;
  }
}
