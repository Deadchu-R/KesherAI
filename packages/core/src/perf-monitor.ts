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

/** The most routes kept in the slow-route counts (the oldest is dropped when a new one comes in). */
export const SLOW_ROUTES_MAX = 200;

/** How often one route pattern was slow (for the Health page, via `/api/slow-routes`). */
export interface SlowRouteStats {
  /** The HTTP method. */
  method: string;
  /** The route's pattern (`/api/x/:id`), never the real address with its ids or query string. */
  route: string;
  /** How many answers passed the slow threshold. */
  count: number;
  /** The slowest answer (ms). */
  worstMs: number;
  /** The last slow answer (ms). */
  lastMs: number;
  /** When the last slow answer ended (epoch ms). */
  lastAt: number;
}

const slowRoutes = new Map<string, SlowRouteStats>();

/**
 * Counts one slow answer for its route pattern (in memory, at most {@link SLOW_ROUTES_MAX} routes; the oldest is
 * dropped when a new one comes in). Only answers that got a `[perf] slow route` line are counted.
 *
 * @param method - The HTTP method.
 * @param route - The route's pattern (or the path without its query when no route matched).
 * @param ms - How long the answer took.
 * @param at - When the answer ended (epoch ms).
 */
export function noteSlowRoute(method: string, route: string, ms: number, at: number = Date.now()): void {
  const pattern = route.slice(0, 120);
  const key = `${method} ${pattern}`;
  const rounded = Math.round(ms);
  const found = slowRoutes.get(key);
  if (found) {
    found.count += 1;
    found.worstMs = Math.max(found.worstMs, rounded);
    found.lastMs = rounded;
    found.lastAt = at;
    return;
  }
  if (slowRoutes.size >= SLOW_ROUTES_MAX) slowRoutes.delete(slowRoutes.keys().next().value!);
  slowRoutes.set(key, { method, route: pattern, count: 1, worstMs: rounded, lastMs: rounded, lastAt: at });
}

/**
 * The slow-route counts, worst first (then most often): copies, so the caller cannot change the counts.
 *
 * @returns The counts, at most {@link SLOW_ROUTES_MAX} entries.
 */
export function slowRoutesSnapshot(): SlowRouteStats[] {
  return [...slowRoutes.values()].map((r) => ({ ...r })).sort((a, b) => b.worstMs - a.worstMs || b.count - a.count);
}

/** Clears the slow-route counts (tests). */
export function resetSlowRoutes(): void {
  slowRoutes.clear();
}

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
      log(line);
      noteSlowRoute(req.method, route, reply.elapsedTime);
    }
  });
}
