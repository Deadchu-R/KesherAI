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

/** How a poll behaves while the tab is hidden: "slow" polls every 10 s at most, "pause" does not poll at all. */
export type HiddenPolling = "slow" | "pause";

/**
 * The wait before the next poll, or undefined for none until the tab shows again.
 *
 * @param baseMs - The wait while the tab is visible.
 * @param hidden - Whether the tab is hidden.
 * @param whenHidden - "slow" (default) or "pause".
 */
export function nextPollDelay(baseMs: number, hidden: boolean, whenHidden: HiddenPolling = "slow"): number | undefined {
  return hidden && whenHidden === "pause" ? undefined : pollDelay(baseMs, hidden);
}

/**
 * Calls `fn` now and then again and again, `baseMs` apart while the tab is visible and 10 s apart while it is hidden
 * (or not at all with `whenHidden: "pause"`, for the bars every page carries); coming back to the tab polls at once.
 * The next wait starts when `fn` has finished, so slow answers never pile up.
 *
 * @param fn - What to poll (a rejection is ignored; the next poll still comes).
 * @param baseMs - The wait while the tab is visible.
 * @param opts.whenHidden - "slow" (default) or "pause".
 * @returns Stops the polling.
 */
export function startPolling(fn: () => unknown, baseMs: number, opts: { whenHidden?: HiddenPolling } = {}): () => void {
  let stopped = false;
  let running = false;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const hidden = () => typeof document !== "undefined" && document.visibilityState === "hidden";
  const run = async () => {
    clearTimeout(timer);
    timer = undefined;
    // A poll already in flight (the tab came back during a slow answer) schedules the next one itself.
    if (running) return;
    running = true;
    try {
      await fn();
    } catch {
      // The next poll tries again.
    } finally {
      running = false;
    }
    const wait = nextPollDelay(baseMs, hidden(), opts.whenHidden);
    if (!stopped && wait !== undefined) timer = setTimeout(() => void run(), wait);
  };
  const onShow = () => !hidden() && !stopped && void run();
  if (typeof document !== "undefined") document.addEventListener("visibilitychange", onShow);
  // A paused poll that starts in a hidden tab waits for the tab to show (the first answer is not needed before then).
  if (!(hidden() && opts.whenHidden === "pause")) void run();
  return () => {
    stopped = true;
    clearTimeout(timer);
    if (typeof document !== "undefined") document.removeEventListener("visibilitychange", onShow);
  };
}
