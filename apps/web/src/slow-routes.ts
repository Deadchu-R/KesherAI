/**
 * The slow-route counts the Health page shows (NS2, page half of board task r-20261228-106).
 *
 * The core counts slow answers per route pattern in `perf-monitor.ts` (`slowRouteSnapshot()`):
 * `route` is `METHOD /pattern` (e.g. `POST /api/task-inbox/:id/run`), `count` how many slow answers,
 * `slowestMs` the worst one. The page reads them from `GET /api/perf/slow-routes`; this module only
 * cleans and orders what came back, so no id or query string ever reaches the screen.
 */

/** One route's slow answers, as the core counts them. */
export interface SlowRouteStat {
  /** `METHOD /pattern`, e.g. `GET /api/chats/:id`. */
  route: string;
  /** How many slow answers. */
  count: number;
  /** The slowest answer, in ms. */
  slowestMs: number;
  /** The latest slow answer, in ms. */
  lastMs?: number;
  /** When the latest slow answer happened (epoch ms). */
  lastAt?: number;
}

/** How many slow routes the Health page lists at most. */
export const SLOW_ROUTES_MAX = 10;

/**
 * Cleans one route for display: drops any query string or hash, and masks a bare number segment
 * (a live id that slipped through) as `:id`, so no personal id is shown.
 *
 * @param route - The route as the core sent it, e.g. `GET /api/chats/42?x=1`.
 * @returns The route without query/hash and with numeric segments masked.
 */
export function cleanRoute(route: string): string {
  const [method = "", path = ""] = route.split(" ");
  const clean = path.split(/[?#]/)[0] ?? "";
  const masked = clean
    .split("/")
    .map((seg) => (/^\d+$/.test(seg) ? ":id" : seg))
    .join("/");
  return method ? `${method} ${masked}` : masked;
}

/**
 * Validates and orders the core's slow-route answer for the Health page.
 *
 * @param data - What `GET /api/perf/slow-routes` answered (unknown shape).
 * @returns The cleaned stats, slowest first, at most {@link SLOW_ROUTES_MAX}; empty when nothing is slow.
 */
export function parseSlowRoutes(data: unknown): SlowRouteStat[] {
  if (!Array.isArray(data)) return [];
  const rows: SlowRouteStat[] = [];
  for (const item of data) {
    if (!item || typeof item !== "object") continue;
    const r = item as Record<string, unknown>;
    if (typeof r.route !== "string" || !r.route.trim()) continue;
    const count = typeof r.count === "number" && Number.isFinite(r.count) ? Math.max(0, Math.floor(r.count)) : 0;
    const slowestMs = typeof r.slowestMs === "number" && Number.isFinite(r.slowestMs) ? Math.max(0, Math.round(r.slowestMs)) : 0;
    if (count <= 0 || slowestMs <= 0) continue;
    rows.push({
      route: cleanRoute(r.route),
      count,
      slowestMs,
      ...(typeof r.lastMs === "number" && Number.isFinite(r.lastMs) ? { lastMs: Math.round(r.lastMs) } : {}),
      ...(typeof r.lastAt === "number" && Number.isFinite(r.lastAt) ? { lastAt: Math.round(r.lastAt) } : {}),
    });
  }
  return rows.sort((a, b) => b.slowestMs - a.slowestMs || b.count - a.count).slice(0, SLOW_ROUTES_MAX);
}

/**
 * A slow time in words: seconds when it is a second or more, ms below that.
 *
 * @param ms - The time in milliseconds.
 * @param he - Hebrew when true, English otherwise.
 * @returns e.g. `1.5 שניות` / `1.5 s`, or `900 מ״ש` / `900 ms`.
 */
export function formatSlowMs(ms: number, he: boolean): string {
  if (ms >= 1000) {
    const sec = (ms / 1000).toFixed(1).replace(/\.0$/, "");
    return he ? `${sec} שניות` : `${sec} s`;
  }
  return he ? `${Math.round(ms)} מ״ש` : `${Math.round(ms)} ms`;
}
