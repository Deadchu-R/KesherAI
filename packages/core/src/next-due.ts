const SAFETY_MS = 10 * 60_000;
const MAX_TIMEOUT_MS = 2 ** 31 - 1;

/** A single wake-up for the next deadline and periodic wall-clock checks. */
export class NextDue {
  private timer?: NodeJS.Timeout;
  private safetyAt?: number;

  /** @param wake - Checks what is due and schedules the next wake-up. */
  constructor(private readonly wake: () => void) {}

  /**
   * Replaces the pending wake-up. The safety deadline uses elapsed time and survives replanning.
   * @param due - Earliest wall-clock deadline, Infinity for a safety-only wake-up, or undefined when empty.
   * @param now - Current wall-clock time in milliseconds.
   */
  plan(due: number | undefined, now: number): void {
    if (due === undefined) {
      this.stop();
      return;
    }
    if (this.timer) clearTimeout(this.timer);
    const elapsed = performance.now();
    this.safetyAt ??= elapsed + SAFETY_MS;
    const delay = Math.max(1, Math.min(Math.ceil(due - now), Math.floor(this.safetyAt - elapsed), MAX_TIMEOUT_MS));
    this.timer = setTimeout(() => {
      this.timer = undefined;
      this.safetyAt = undefined;
      this.wake();
    }, delay);
    this.timer.unref();
  }

  /** Cancels the wake-up and resets the safety deadline. */
  stop(): void {
    if (this.timer) clearTimeout(this.timer);
    this.timer = undefined;
    this.safetyAt = undefined;
  }
}
