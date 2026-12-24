/**
 * Visual-only polling that pauses while the window is hidden.
 *
 * Purely visual status widgets (download progress, GPU and memory gauges, provider quota bars, usage numbers)
 * only need fresh data while someone can see them. This poller fetches at once, then again every `intervalMs`
 * while the window is visible, and stops entirely while it is hidden. When the window comes back it fetches
 * once immediately, then resumes the interval. It never keeps two timers: hiding clears the pending one, and
 * showing starts exactly one.
 *
 * Only for things that may wait for the window: approvals, pairing requests, notifications, chat streams,
 * remote control, reminders and reconnect logic must keep arriving while hidden, so they do not use this.
 */

import { useEffect, useRef } from "react";

/** The clock and visibility the poller reads, injected so tests can fake them. */
export interface VisualPollEnv {
  /** Whether the window is hidden right now. */
  isHidden: () => boolean;
  /** Starts a timer; returns an opaque handle. */
  setTimer: (fn: () => void, ms: number) => unknown;
  /** Cancels a timer started with `setTimer`. */
  clearTimer: (handle: unknown) => void;
  /** Adds a listener for visibility changes; returns a function that removes it. */
  onVisibilityChange: (fn: () => void) => () => void;
}

/** The default environment: the real `document` and the global timers. */
export const realVisualPollEnv: VisualPollEnv = {
  isHidden: () => document.visibilityState === "hidden",
  setTimer: (fn, ms) => setTimeout(fn, ms),
  clearTimer: (handle) => clearTimeout(handle as ReturnType<typeof setTimeout>),
  onVisibilityChange: (fn) => {
    document.addEventListener("visibilitychange", fn);
    return () => document.removeEventListener("visibilitychange", fn);
  },
};

/** A running visual poller. */
export interface VisualPoller {
  /** Fetches now (a no-op while hidden), then keeps the interval going. */
  refresh: () => void;
  /** Stops the timer and the visibility listener. */
  stop: () => void;
}

/**
 * Starts a visual poller: fetches at once when visible, then every `intervalMs` while visible, and once
 * immediately when the window returns from hidden.
 *
 * @param fetchNow - Fetches the data now (called at once, on each interval tick, and once on return).
 * @param intervalMs - The wait between fetches while visible.
 * @param env - The clock and visibility to use (defaults to the real `document` and timers).
 * @returns A handle to refresh now or stop the poller.
 */
export function createVisualPoller(fetchNow: () => void, intervalMs: number, env: VisualPollEnv = realVisualPollEnv): VisualPoller {
  let timer: unknown;
  let stopped = false;

  const schedule = (): void => {
    if (stopped || env.isHidden()) return;
    timer = env.setTimer(() => {
      timer = undefined;
      if (stopped || env.isHidden()) return;
      fetchNow();
      schedule();
    }, intervalMs);
  };

  const onVisibility = (): void => {
    if (stopped) return;
    if (env.isHidden()) {
      // Hiding: drop the pending tick; it resumes (with one fetch) on return.
      if (timer !== undefined) {
        env.clearTimer(timer);
        timer = undefined;
      }
      return;
    }
    // Coming back: fetch once at once, and restart the interval from here (no second timer).
    if (timer !== undefined) {
      env.clearTimer(timer);
      timer = undefined;
    }
    fetchNow();
    schedule();
  };

  const removeListener = env.onVisibilityChange(onVisibility);
  if (!env.isHidden()) {
    fetchNow();
    schedule();
  }

  return {
    refresh: () => {
      if (stopped || env.isHidden()) return;
      fetchNow();
    },
    stop: () => {
      if (stopped) return;
      stopped = true;
      if (timer !== undefined) {
        env.clearTimer(timer);
        timer = undefined;
      }
      removeListener();
    },
  };
}

/**
 * Polls `fetchNow` while the window is visible and pauses while it is hidden, fetching once on return.
 * For purely visual widgets only; things that must arrive while hidden use their own polling.
 *
 * @param fetchNow - Fetches the data now. Read through a ref, so a new closure each render is fine.
 * @param intervalMs - The wait between fetches while visible.
 * @param enabled - When false, the poller does not fetch or listen (default true).
 */
export function useVisualPoll(fetchNow: () => void, intervalMs: number, enabled = true): void {
  const fetchRef = useRef(fetchNow);
  fetchRef.current = fetchNow;
  useEffect(() => {
    if (!enabled) return;
    return createVisualPoller(() => fetchRef.current(), intervalMs).stop;
  }, [enabled, intervalMs]);
}
