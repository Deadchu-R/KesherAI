/**
 * Polling that backs off when nobody looks (2026-12): the task inbox and its neighbours asked the PC every 2 to 4 s,
 * also from a hidden tab or a phone in the pocket, and in remote every answer crosses the relay.
 */

import { serverReach } from "./server-busy";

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

/** The slowest a poll is stretched to while the server is slow (ms); a poll that is slower by its own choice stays as asked. */
export const SLOW_POLL_CAP_MS = 30_000;

/**
 * The wait after a poll when the server is slow: the asked wait stretched by how bad things are (busy x3, no answer x5),
 * and never shorter than twice what the last poll took, so polls do not pile on a server that is already struggling
 * (after an in-app update the server was busy for minutes while the page kept asking every few seconds).
 *
 * @param waitMs - The wait the caller asked for (already adjusted for a hidden tab).
 * @param lastMs - How long the last poll took.
 * @param reach - The server's state as the page sees it (server-busy.ts).
 * @returns The wait to use.
 */
export function backoffWait(waitMs: number, lastMs: number, reach: "ok" | "slow" | "timeout" | "offline"): number {
  const stretch = reach === "ok" ? 1 : reach === "slow" ? 3 : 5;
  const cap = Math.max(waitMs, SLOW_POLL_CAP_MS);
  return Math.min(cap, Math.max(waitMs * stretch, lastMs * 2));
}

/** How a poll behaves while the tab is hidden: "slow" polls every 10 s at most, "pause" does not poll at all. */
export type HiddenPolling = "slow" | "pause";

/**
 * The wait before the next poll, or undefined for none until the tab shows again.
 *
 * @param baseMs - The wait while the tab is visible.
 * @param hidden - Whether the tab is hidden.
 * @param whenHidden - "slow" (default) or "pause".
 * @param hiddenMs - The slowest pace while hidden for "slow" (default 10 s).
 */
export function nextPollDelay(baseMs: number, hidden: boolean, whenHidden: HiddenPolling = "slow", hiddenMs = HIDDEN_POLL_MS): number | undefined {
  if (!hidden) return baseMs;
  return whenHidden === "pause" ? undefined : Math.max(baseMs, hiddenMs);
}

/**
 * Calls `fn` now and then again and again, `baseMs` apart while the tab is visible and 10 s apart while it is hidden
 * (or not at all with `whenHidden: "pause"`, for the bars every page carries); coming back to the tab polls at once.
 * The next wait starts when `fn` has finished, so slow answers never pile up.
 *
 * @param fn - What to poll (a rejection is ignored; the next poll still comes).
 * @param baseMs - The wait while the tab is visible.
 * @param opts.whenHidden - "slow" (default) or "pause". Use "slow" for anything that must reach the person while the
 *   window is hidden or in the tray (pairing requests, the guard); "pause" only for purely visual bars.
 * @param opts.hiddenMs - The slowest pace while hidden for "slow" (default 10 s).
 * @param opts.skipFirst - Do not call `fn` now, only after the first wait (the caller already loaded once; this is
 *   what a plain `setInterval` did, so pages that moved from one keep their first reading as it was).
 * @returns Stops the polling.
 */
export function startPolling(fn: () => unknown, baseMs: number, opts: { whenHidden?: HiddenPolling; hiddenMs?: number; skipFirst?: boolean } = {}): () => void {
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
    const began = Date.now();
    try {
      await fn();
    } catch {
      // The next poll tries again.
    } finally {
      running = false;
    }
    const asked = nextPollDelay(baseMs, hidden(), opts.whenHidden, opts.hiddenMs);
    const wait = asked === undefined ? undefined : backoffWait(asked, Date.now() - began, serverReach().state);
    if (!stopped && wait !== undefined) timer = setTimeout(() => void run(), wait);
  };
  const onShow = () => !hidden() && !stopped && void run();
  if (typeof document !== "undefined") document.addEventListener("visibilitychange", onShow);
  // A paused poll that starts in a hidden tab waits for the tab to show (the first answer is not needed before then).
  if (opts.skipFirst) {
    if (!(hidden() && opts.whenHidden === "pause")) timer = setTimeout(() => void run(), baseMs);
  } else if (!(hidden() && opts.whenHidden === "pause")) void run();
  return () => {
    stopped = true;
    clearTimeout(timer);
    if (typeof document !== "undefined") document.removeEventListener("visibilitychange", onShow);
  };
}

/**
 * The old answer when a poll brought the same one, else the new answer: `setX((old) => keepIfSame(old, next))` keeps
 * React from re-drawing a whole page (the task inbox: hundreds of rows every 3 s) when nothing changed.
 *
 * @param prev - The answer on screen.
 * @param next - The new answer.
 * @returns `prev` when both are equal as JSON, otherwise `next`.
 */
export function keepIfSame<T>(prev: T, next: T): T {
  if (prev === next || prev === undefined || prev === null) return next;
  // An answer with a state tag (`rev`, the task inbox: a hash of the whole state) is compared by it, without turning a
  // list of hundreds of tasks into text twice every poll.
  const a = (prev as { rev?: unknown }).rev;
  const b = (next as { rev?: unknown } | null)?.rev;
  if (typeof a === "string" && typeof b === "string") return a === b ? prev : next;
  try {
    return JSON.stringify(prev) === JSON.stringify(next) ? prev : next;
  } catch {
    return next;
  }
}
