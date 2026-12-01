/**
 * The watchdog's brain: decides when the Companion restarts KesherAI after a crash. Pure (no timers, no processes):
 * the caller feeds it "is KesherAI running" samples with the clock, and does what it answers.
 *
 * Rules (Roee 1.12): restart with a growing wait (10 s, then 30 s, then 2 min after the previous try), at most 3
 * restarts in any hour, then give up (and say so once) until the hour has passed or the user starts KesherAI by hand.
 * A stop the user asked for (tray, phone, Claude) is never "repaired", and neither is an update in progress.
 */

/** Waits before restart try 1, 2 and 3 (try 1 counts from when KesherAI was first seen down). */
export const RESTART_WAITS_MS = [10_000, 30_000, 120_000] as const;
/** The most restarts in one rolling window. */
export const MAX_RESTARTS = 3;
/** The rolling window the limit counts in: one hour. */
export const RESTART_WINDOW_MS = 60 * 60_000;

/** What the caller should do after a sample. */
export type WatchdogAction =
  | { kind: "ok" }
  | { kind: "idle" }
  | { kind: "wait"; msLeft: number }
  | { kind: "restart"; attempt: number }
  | { kind: "gave-up" };

/** Decides restarts from samples; keeps the times of the last restarts. */
export class Watchdog {
  private downSince: number | undefined;
  private attempts: number[] = [];
  private pausedUntil = 0;
  private stoppedByUser = false;
  private gaveUpTold = false;

  /**
   * Feeds one sample.
   *
   * @param up - KesherAI's process is running now.
   * @param now - The clock in ms.
   * @returns What to do: nothing, wait, restart (the attempt number, 1-3) or give up (returned once per give-up).
   */
  tick(up: boolean, now: number): WatchdogAction {
    this.attempts = this.attempts.filter((t) => now - t < RESTART_WINDOW_MS);
    if (up) {
      this.downSince = undefined;
      this.gaveUpTold = false;
      return { kind: "ok" };
    }
    if (this.stoppedByUser || now < this.pausedUntil) {
      // Down on purpose (or being updated): the clock of the crash starts only when it is no longer on purpose.
      this.downSince = undefined;
      return { kind: "idle" };
    }
    this.downSince ??= now;
    if (this.attempts.length >= MAX_RESTARTS) {
      if (this.gaveUpTold) return { kind: "idle" };
      this.gaveUpTold = true;
      return { kind: "gave-up" };
    }
    const index = this.attempts.length;
    // The wait counts from the later of: the crash being seen, and the previous try (a crash long after a try waits too).
    const from = index === 0 ? this.downSince : Math.max(this.downSince, this.attempts[index - 1]!);
    const left = from + RESTART_WAITS_MS[index]! - now;
    if (left > 0) return { kind: "wait", msLeft: left };
    this.attempts.push(now);
    return { kind: "restart", attempt: this.attempts.length };
  }

  /** The user (or the phone, or Claude) stopped KesherAI: do not restart it until it is started again. */
  userStopped(): void {
    this.stoppedByUser = true;
    this.downSince = undefined;
  }

  /** KesherAI was started by hand (or by a command): watching resumes and the give-up is forgotten. */
  userStarted(): void {
    this.stoppedByUser = false;
    this.attempts = [];
    this.gaveUpTold = false;
    this.downSince = undefined;
  }

  /**
   * Holds the watchdog while KesherAI is down on purpose for a while (an update installing, a restart).
   *
   * @param now - The clock in ms.
   * @param ms - How long to stay quiet.
   */
  pauseFor(now: number, ms: number): void {
    this.pausedUntil = Math.max(this.pausedUntil, now + ms);
    this.downSince = undefined;
  }

  /** Restarts used in the window ending at `now`, and the limit (for the status). */
  usage(now: number): { used: number; max: number; stoppedByUser: boolean } {
    return { used: this.attempts.filter((t) => now - t < RESTART_WINDOW_MS).length, max: MAX_RESTARTS, stoppedByUser: this.stoppedByUser };
  }
}
