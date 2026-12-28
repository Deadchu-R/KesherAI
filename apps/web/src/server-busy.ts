/**
 * Whether KesherAI on the computer answers right now, for the small "busy / reconnecting" strip (ServerBusy.tsx).
 *
 * api.ts reports every request: an answer (any status) means the server is up; a read that timed out or found no
 * network even after its retry means it is busy or away. The strip then shows and checks `/api/health` by itself
 * until the server answers again, so the page never shows a raw "signal timeout" or a white screen.
 *
 * One slow read is not a busy computer: before the strip says so, the cheap `/api/health` is asked. When it answers,
 * only the part that waits shows its own loading.
 */
import type { NetFailure } from "./net-errors";

/** The server's state as the page sees it. */
export type ServerReach = "ok" | "slow" | "timeout" | "offline";

/** A read that waits longer than this (ms) says the server is busy: it answers, but slowly (after an update it did for minutes). */
export const SLOW_MS = 4_000;

/** How long `/api/health` may take (ms) and still count as "the computer answers" (a slow relay included). */
export const PROBE_MS = 4_000;

/** Asks the computer the cheap question; api.ts sets it (without one, every slow read counts). */
let health: (() => Promise<boolean>) | undefined;
let asking: Promise<boolean> | undefined;

/**
 * Sets how `/api/health` is asked.
 *
 * @param ask - Resolves true when the computer answered within {@link PROBE_MS}.
 */
export function setHealthProbe(ask: (() => Promise<boolean>) | undefined): void {
  health = ask;
}

/** Whether the computer answers the cheap question (one request shared by all who ask at the same time). */
function answers(): Promise<boolean> {
  if (!health) return Promise.resolve(false);
  return (asking ??= health().catch(() => false).finally(() => (asking = undefined)));
}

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
 * A read starts. If it is still waiting after {@link SLOW_MS} and `/api/health` does not answer either, the server
 * counts as busy ("slow") until the read ends, so a busy server is told to the person without the 30 s timeout. A
 * read that is slow on its own (health answers) is asked about again after another {@link SLOW_MS}.
 *
 * @param now - The clock for the "since" time (tests pass their own).
 * @param timers - setTimeout and clearTimeout (tests pass fakes, so no real wait).
 * @returns Call it when the read ends (answer or failure).
 */
export function watchRead(now: () => number = Date.now, timers: { set: (fn: () => void, ms: number) => unknown; clear: (t: unknown) => void } = { set: (fn, ms) => setTimeout(fn, ms), clear: (t) => clearTimeout(t as ReturnType<typeof setTimeout>) }): () => void {
  let slow = false;
  let ended = false;
  let t: unknown;
  const check = () =>
    void answers().then((ok) => {
      if (ended) return;
      if (ok) {
        t = timers.set(check, SLOW_MS);
        return;
      }
      slow = true;
      slowPending++;
      settle(now());
    });
  t = timers.set(check, SLOW_MS);
  return () => {
    ended = true;
    timers.clear(t);
    if (slow) {
      slow = false;
      slowPending--;
      settle(now());
    }
  };
}

/**
 * A read timed out. It says "busy and not answering" only when `/api/health` does not answer either.
 *
 * @returns Resolves when the state is settled.
 */
export async function reportTimeout(now: () => number = Date.now): Promise<void> {
  if (!(await answers())) reportReach("timeout", now());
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
