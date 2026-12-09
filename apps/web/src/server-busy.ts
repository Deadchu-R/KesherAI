/**
 * Whether KesherAI on the computer answers right now, for the small "busy / reconnecting" strip (ServerBusy.tsx).
 *
 * api.ts reports every request: an answer (any status) means the server is up; a read that timed out or found no
 * network even after its retry means it is busy or away. The strip then shows and checks `/api/health` by itself
 * until the server answers again, so the page never shows a raw "signal timeout" or a white screen.
 */
import type { NetFailure } from "./net-errors";

/** The server's state as the page sees it. */
export type ServerReach = "ok" | "slow" | "timeout" | "offline";

/** A read that waits longer than this (ms) says the server is busy: it answers, but slowly (after an update it did for minutes). */
export const SLOW_MS = 4_000;

/** The last hard result: an answer ("ok"), or a read that failed without one. */
let hard: ServerReach = "ok";
/** How many reads have waited longer than {@link SLOW_MS} and are still waiting. */
let slowPending = 0;
let state: ServerReach = "ok";
let since = 0;
const listeners = new Set<(s: ServerReach) => void>();

/** Sets the shown state from the hard result and the slow reads, and tells the listeners when it changed. */
function settle(now: number): void {
  const next: ServerReach = hard !== "ok" ? hard : slowPending > 0 ? "slow" : "ok";
  if (next === state) return;
  state = next;
  since = next === "ok" ? 0 : now;
  for (const fn of listeners) fn(state);
}

/**
 * A read starts. If it is still waiting after {@link SLOW_MS} the server counts as busy ("slow") until it ends, so a
 * server that answers after many seconds is told to the person at once, not only after the 30 s timeout.
 *
 * @param now - The clock for the "since" time (tests pass their own).
 * @param timers - setTimeout and clearTimeout (tests pass fakes, so no real wait).
 * @returns Call it when the read ends (answer or failure).
 */
export function watchRead(now: () => number = Date.now, timers: { set: (fn: () => void, ms: number) => unknown; clear: (t: unknown) => void } = { set: (fn, ms) => setTimeout(fn, ms), clear: (t) => clearTimeout(t as ReturnType<typeof setTimeout>) }): () => void {
  let slow = false;
  const t = timers.set(() => {
    slow = true;
    slowPending++;
    settle(now());
  }, SLOW_MS);
  return () => {
    timers.clear(t);
    if (slow) {
      slow = false;
      slowPending--;
      settle(now());
    }
  };
}

/** The current state. */
export function serverReach(): { state: ServerReach; since: number } {
  return { state, since };
}

/**
 * A request got an answer, or failed without one.
 *
 * @param kind - Undefined: the server answered. Otherwise the failure (a stop the caller asked for is ignored).
 * @param now - Milliseconds now (tests pass their own).
 */
export function reportReach(kind: NetFailure | undefined, now = Date.now()): void {
  if (kind === "aborted") return;
  hard = kind ?? "ok";
  settle(now);
}

/**
 * Listens to changes.
 *
 * @param fn - Gets the new state.
 * @returns A function that stops listening.
 */
export function onReach(fn: (s: ServerReach) => void): () => void {
  listeners.add(fn);
  return () => listeners.delete(fn);
}
