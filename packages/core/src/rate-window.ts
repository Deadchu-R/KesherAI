/**
 * A small sliding-window counter for routes that queue work: at most `max` calls in `windowMs`.
 * Memory is bounded by `max` (only the last `max` call times are kept).
 */

/**
 * Makes a limiter.
 *
 * @param max - How many calls are allowed inside the window.
 * @param windowMs - The window length in milliseconds.
 * @returns `take(now)` records a call and answers true, or answers false (and records nothing) when the window is full.
 */
export function rateWindow(max: number, windowMs: number): { take(now?: number): boolean } {
  const times: number[] = [];
  return {
    take(now = Date.now()) {
      while (times.length && now - times[0]! >= windowMs) times.shift();
      if (times.length >= max) return false;
      times.push(now);
      return true;
    },
  };
}
