/**
 * A plain `setInterval` poll that stops asking while the window is hidden.
 * Unlike `startPolling` (poll.ts) it keeps the exact interval length and the
 * first tick timing of a `setInterval`: no call at once, first call after one
 * interval, and a call on every tick while visible. Hidden ticks are skipped
 * and the page refreshes once when it becomes visible again.
 */

/**
 * Starts a poll that calls `fn` every `ms` while the page is visible, skipping
 * ticks while `document.hidden` is true, and calls `fn` once when the page
 * becomes visible again.
 *
 * @param fn - What to fetch on each tick.
 * @param ms - The interval length, as with `setInterval`.
 * @returns A cleanup that clears the timer and removes the listener.
 */
export function startVisiblePoll(fn: () => void, ms: number): () => void {
  const id = setInterval(() => {
    if (typeof document !== "undefined" && document.hidden) return;
    fn();
  }, ms);
  const onVisible = () => {
    if (typeof document !== "undefined" && !document.hidden) fn();
  };
  if (typeof document !== "undefined") document.addEventListener("visibilitychange", onVisible);
  return () => {
    clearInterval(id);
    if (typeof document !== "undefined") document.removeEventListener("visibilitychange", onVisible);
  };
}
