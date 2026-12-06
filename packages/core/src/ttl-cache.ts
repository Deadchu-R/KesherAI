/**
 * A small time-to-live cache for slow readers (Roee, 06.12: PowerShell, nvidia-smi and tailscale programs started on a
 * timer made the PC feel overloaded). The reader runs at most once per TTL; callers that arrive while it runs share
 * its answer; a failure is not remembered.
 */

/**
 * Wraps an async reader so its answer is kept for a while.
 *
 * @param read - The slow reader (starts a program, reads a registry value...).
 * @param ttlMs - How long an answer is kept (ms), or a function of the answer (a "found nothing" may be kept shorter).
 * @param now - The clock (tests pass a fake).
 * @returns The cached reader, with `clear()` to forget the answer (a user pressed Refresh).
 */
export function ttlCached<T>(read: () => Promise<T>, ttlMs: number | ((value: T) => number), now: () => number = Date.now): (() => Promise<T>) & { clear: () => void } {
  let kept: { value: T; until: number } | undefined;
  let running: Promise<T> | undefined;
  const cached = (): Promise<T> => {
    if (kept && now() < kept.until) return Promise.resolve(kept.value);
    running ??= read()
      .then((value) => {
        kept = { value, until: now() + (typeof ttlMs === "function" ? ttlMs(value) : ttlMs) };
        return value;
      })
      .finally(() => {
        running = undefined;
      });
    return running;
  };
  cached.clear = () => {
    kept = undefined;
  };
  return cached;
}

/** One hour, in ms. */
export const HOUR_MS = 3_600_000;
