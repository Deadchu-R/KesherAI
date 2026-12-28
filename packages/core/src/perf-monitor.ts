import { monitorEventLoopDelay } from "node:perf_hooks";
import type { FastifyInstance } from "fastify";

/**
 * Cheap load signals for main.log, so a slow PC can be traced to the local server's own work (Roee, 06.12: the remote
 * barely answered and one POST took over 45 s):
 *
 * - `[perf] loop-lag ms=N max=N`: the event loop was held up (synchronous work: parsing, compressing, big loops). Checked
 *   every few seconds from Node's own delay histogram; written only when the worst delay passed the threshold.
 * - `[perf] slow route=METHOD /path ms=N status=N`: one request took long. The route's pattern (`/api/x/:id`), never
 *   the real address with its ids or query string.
 */

/** The loop delay worth a line (ms). */
export const LOOP_LAG_MS = 200;
/** A request slower than this gets a line (ms). */
export const SLOW_ROUTE_MS = 1000;

/** A lag this long also goes into the faults list (`/api/faults`), at most once per {@link LAG_FAULT_EVERY_MS}. */
export const LAG_FAULT_MS = 1000;
/** The faults list gets at most one loop-lag entry in this time (ms), so a long stall is one line, not a flood. */
export const LAG_FAULT_EVERY_MS = 5 * 60_000;

/** What the loop-lag watch saw lately (for `/api/loop-lag` and the connector's "busy" reason). */
export interface LoopLagSnapshot {
  /** The worst delay in the last window (ms). */
  lastMaxMs: number;
  /** The worst delay since the app started (ms). */
  peakMs: number;
  /** When the last window that passed the threshold ended (epoch ms), or 0 for never. */
  lastOverAt: number;
  /** How many windows passed the threshold since the app started. */
  overCount: number;
}

const lag: LoopLagSnapshot = { lastMaxMs: 0, peakMs: 0, lastOverAt: 0, overCount: 0 };

/**
 * The loop-lag watch's latest numbers.
 *
 * @returns A copy (no ids, paths or text: numbers only).
 */
export function loopLagSnapshot(): LoopLagSnapshot {
  return { ...lag };
}

/**
 * Records one sample window in the snapshot.
 *
 * @param maxMs - The worst delay in the window (ms).
 * @param at - When the window ended (epoch ms).
 * @param limitMs - The threshold.
 * @returns Whether the window passed the threshold.
 */
export function noteLoopLag(maxMs: number, at: number, limitMs = LOOP_LAG_MS): boolean {
  lag.lastMaxMs = Math.round(maxMs);
  lag.peakMs = Math.max(lag.peakMs, lag.lastMaxMs);
  if (!(maxMs > limitMs)) return false;
  lag.lastOverAt = at;
  lag.overCount += 1;
  return true;
}

/**
 * The loop-lag line for one sample window, or undefined when the loop kept up.
 *
 * @param maxMs - The worst delay in the window (ms).
 * @param p99Ms - Its 99th percentile (ms).
 * @param limitMs - The threshold.
 */
export function loopLagLine(maxMs: number, p99Ms: number, limitMs = LOOP_LAG_MS): string | undefined {
  if (!(maxMs > limitMs)) return undefined;
  return `[perf] loop-lag ms=${Math.round(maxMs)} p99=${Math.round(p99Ms)}`;
}

/**
 * The slow-route line for one request, or undefined when it was quick (or a live stream, which is meant to stay open).
 *
 * @param method - The HTTP method.
 * @param route - The route's pattern (or the path without its query when no route matched).
 * @param ms - How long the answer took.
 * @param status - The answer's status.
 * @param limitMs - The threshold.
 */
export function slowRouteLine(method: string, route: string, ms: number, status: number, limitMs = SLOW_ROUTE_MS): string | undefined {
  if (!(ms > limitMs)) return undefined;
  // Event streams and long polls stay open by design; their length is not slowness.
  if (/\/(events|stream|live|sse)\b/.test(route)) return undefined;
  return `[perf] slow route=${method} ${route.slice(0, 120)} ms=${Math.round(ms)} status=${status}`;
}

/** One route pattern's slow-answer tally (numbers only; the pattern, never the raw URL). */
export interface SlowRouteStat {
  /** The HTTP method. */
  method: string;
  /** The route's pattern (e.g. `/api/x/:id`), never the real address with its ids or query. */
  route: string;
  /** How many slow answers this route has had since the app started. */
  count: number;
  /** The slowest answer seen (ms). */
  maxMs: number;
  /** The most recent slow answer (ms). */
  lastMs: number;
  /** When the most recent slow answer finished (epoch ms). */
  lastAt: number;
}

/** The most route patterns the tally keeps; the least recently seen one is dropped when a new one arrives. */
export const SLOW_ROUTE_CAP = 50;

/** The most entries a snapshot hands out (the health answer's top list). */
export const SLOW_ROUTE_TOP = 10;

const slowRoutes = new Map<string, SlowRouteStat>();

/**
 * Records one slow answer in the tally, keyed by method + route pattern (never the raw URL).
 *
 * @param method - The HTTP method.
 * @param route - The route's pattern (or the path without its query when no route matched).
 * @param ms - How long the answer took.
 * @param at - When it finished (epoch ms).
 */
export function noteSlowRoute(method: string, route: string, ms: number, at: number): void {
  const key = `${method} ${route}`;
  const entry = slowRoutes.get(key);
  if (entry) {
    entry.count += 1;
    entry.maxMs = Math.max(entry.maxMs, Math.round(ms));
    entry.lastMs = Math.round(ms);
    entry.lastAt = at;
    // Re-insert so the map's order is recency: the least recently seen route sits first.
    slowRoutes.delete(key);
    slowRoutes.set(key, entry);
    return;
  }
  slowRoutes.set(key, { method, route, count: 1, maxMs: Math.round(ms), lastMs: Math.round(ms), lastAt: at });
  if (slowRoutes.size > SLOW_ROUTE_CAP) slowRoutes.delete(slowRoutes.keys().next().value!);
}

/**
 * The slow-route tally, most frequent first (ties: most recent first), at most `limit` entries.
 *
 * @param limit - The most entries to return (default {@link SLOW_ROUTE_TOP}).
 * @returns Copies, so callers cannot change the tally.
 */
export function slowRouteSnapshot(limit = SLOW_ROUTE_TOP): SlowRouteStat[] {
  return [...slowRoutes.values()].sort((a, b) => b.count - a.count || b.lastAt - a.lastAt).slice(0, Math.max(0, limit)).map((e) => ({ ...e }));
}

/** Clears the slow-route tally (tests). */
export function resetSlowRoutes(): void {
  slowRoutes.clear();
}

/**
 * Starts the loop-lag watch (one histogram, read every `everyMs`; unref'd, so it never keeps the app alive).
 *
 * @param log - Where lines go (console.info by default).
 * @param everyMs - The sample window.
 * @param onSerious - Called (at most once per {@link LAG_FAULT_EVERY_MS}) with a window that held the loop up for
 *   {@link LAG_FAULT_MS} or more: the server puts it into the faults list.
 * @returns A function that stops it.
 */
export function startLoopLagMonitor(log: (line: string) => void = console.info, everyMs = 5000, onSerious?: (maxMs: number, p99Ms: number) => void): () => void {
  const h = monitorEventLoopDelay({ resolution: 20 });
  h.enable();
  let lastFault = 0;
  const timer = setInterval(() => {
    // The histogram is in nanoseconds.
    const maxMs = h.max / 1e6;
    const p99Ms = h.percentile(99) / 1e6;
    const line = loopLagLine(maxMs, p99Ms);
    h.reset();
    noteLoopLag(maxMs, Date.now());
    if (line) log(line);
    if (onSerious && maxMs >= LAG_FAULT_MS && Date.now() - lastFault >= LAG_FAULT_EVERY_MS) {
      lastFault = Date.now();
      onSerious(maxMs, p99Ms);
    }
  }, everyMs);
  timer.unref();
  return () => {
    clearInterval(timer);
    h.disable();
  };
}

/**
 * Adds the slow-route line to every answer of the server (one onResponse hook; no work for quick answers).
 *
 * @param app - The server.
 * @param log - Where lines go (console.info by default).
 */
export function logSlowRoutes(app: FastifyInstance, log: (line: string) => void = console.info): void {
  app.addHook("onResponse", async (req, reply) => {
    const route = req.routeOptions?.url ?? (req.url.split("?")[0] ?? "");
    const line = slowRouteLine(req.method, route, reply.elapsedTime, reply.statusCode);
    if (line) {
      noteSlowRoute(req.method, route, reply.elapsedTime, Date.now());
      log(line);
    }
  });
}
