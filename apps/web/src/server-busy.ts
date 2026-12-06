/**
 * Whether KesherAI on the computer answers right now, for the small "busy / reconnecting" strip (ServerBusy.tsx).
 *
 * api.ts reports every request: an answer (any status) means the server is up; a read that timed out or found no
 * network even after its retry means it is busy or away. The strip then shows and checks `/api/health` by itself
 * until the server answers again, so the page never shows a raw "signal timeout" or a white screen.
 */
import type { NetFailure } from "./net-errors";

/** The server's state as the page sees it. */
export type ServerReach = "ok" | "timeout" | "offline";

let state: ServerReach = "ok";
let since = 0;
const listeners = new Set<(s: ServerReach) => void>();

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
  const next: ServerReach = kind ?? "ok";
  if (next === state) return;
  state = next;
  since = next === "ok" ? 0 : now;
  for (const fn of listeners) fn(state);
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
