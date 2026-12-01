/**
 * Polling that backs off when nobody looks (2026-12): the task inbox and its neighbours asked the PC every 2 to 4 s,
 * also from a hidden tab or a phone in the pocket, and in remote every answer crosses the relay.
 */

/** The slowest a hidden tab polls (ms). */
export const HIDDEN_POLL_MS = 10_000;

/**
 * The wait before the next poll: the asked one while the tab is visible, at least 10 s while it is hidden.
 *
 * @param baseMs - The wait while the tab is visible.
 * @param hidden - Whether the tab is hidden.
 */
export function pollDelay(baseMs: number, hidden: boolean): number {
  return hidden ? Math.max(baseMs, HIDDEN_POLL_MS) : baseMs;
}

/**
 * Calls `fn` now and then again and again, `baseMs` apart while the tab is visible and 10 s apart while it is hidden;
 * coming back to the tab polls at once. The next wait starts when `fn` has finished, so slow answers never pile up.
 *
 * @param fn - What to poll (a rejection is ignored; the next poll still comes).
 * @param baseMs - The wait while the tab is visible.
 * @returns Stops the polling.
 */
export function startPolling(fn: () => unknown, baseMs: number): () => void {
  let stopped = false;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const hidden = () => typeof document !== "undefined" && document.visibilityState === "hidden";
  const run = async () => {
    clearTimeout(timer);
    try {
      await fn();
    } catch {
      // The next poll tries again.
    }
    if (!stopped) timer = setTimeout(() => void run(), pollDelay(baseMs, hidden()));
  };
  const onShow = () => !hidden() && !stopped && void run();
  if (typeof document !== "undefined") document.addEventListener("visibilitychange", onShow);
  void run();
  return () => {
    stopped = true;
    clearTimeout(timer);
    if (typeof document !== "undefined") document.removeEventListener("visibilitychange", onShow);
  };
}
