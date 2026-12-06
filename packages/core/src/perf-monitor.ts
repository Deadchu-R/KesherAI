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
 * @returns A function that stops it.
 */
export function startLoopLagMonitor(log: (line: string) => void = console.info, everyMs = 5000): () => void {
  const h = monitorEventLoopDelay({ resolution: 20 });
  h.enable();
  const timer = setInterval(() => {
    // The histogram is in nanoseconds.
    const line = loopLagLine(h.max / 1e6, h.percentile(99) / 1e6);
    h.reset();
    if (line) log(line);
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
    if (line) log(line);
  });
}
