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
    const line = slowRouteLine(req.method, req.routeOptions?.url ?? (req.url.split("?")[0] ?? ""), reply.elapsedTime, reply.statusCode);
    if (line) {
      log(line);
      noteSlowRoute(req.method, req.routeOptions?.url ?? (req.url.split("?")[0] ?? ""), reply.elapsedTime, Date.now());
    }
  });
}

/** How many routes the slow-route counts keep; the oldest (by last slow time) is dropped past this. */
export const SLOW_ROUTE_KEEP = 50;

/** Slow-route counts of one route since the server started. */
export interface SlowRouteStat {
  /** `METHOD /pattern`. */
  route: string;
  /** How many slow answers. */
  count: number;
  /** The slowest answer, in ms. */
  slowestMs: number;
  /** The latest slow answer, in ms. */
  lastMs: number;
  /** When the latest slow answer happened (epoch ms). */
  lastAt: number;
}

const slowRouteStats = new Map<string, SlowRouteStat>();

/**
 * Counts one slow answer for its route. The map is bounded: the route that went slow longest ago is dropped.
 *
 * @param method - The HTTP method.
 * @param route - The route's pattern.
 * @param ms - How long the answer took.
 * @param at - When it happened (epoch ms).
 * @param keep - How many routes to keep.
 */
export function noteSlowRoute(method: string, route: string, ms: number, at: number, keep = SLOW_ROUTE_KEEP): void {
  const key = `${method} ${route.slice(0, 120)}`;
  const old = slowRouteStats.get(key);
  // Delete then set, so Map order is oldest-first by last slow time.
  slowRouteStats.delete(key);
  const rounded = Math.round(ms);
  slowRouteStats.set(key, {
    route: key,
    count: (old?.count ?? 0) + 1,
    slowestMs: Math.max(old?.slowestMs ?? 0, rounded),
    lastMs: rounded,
    lastAt: at,
  });
  while (slowRouteStats.size > Math.max(1, keep)) {
    const first = slowRouteStats.keys().next();
    if (first.done) break;
    slowRouteStats.delete(first.value);
  }
}

/** The slow-route counts, slowest first (for the Health page). */
export function slowRouteSnapshot(): SlowRouteStat[] {
  return [...slowRouteStats.values()].map((s) => ({ ...s })).sort((a, b) => b.slowestMs - a.slowestMs);
}

/** Forgets all slow-route counts (tests). */
export function resetSlowRouteStats(): void {
  slowRouteStats.clear();
}
