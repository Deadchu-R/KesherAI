/**
 * MCP connector activity: a small in-memory log of tool calls, so the
 * Connections page can show which connectors are actually being used,
 * how often, and how fast they answer. Pure functions only — no I/O —
 * so the dashboard logic is unit-testable without a server.
 */

export interface McpCallEvent {
  /** Server id as configured in the MCP manager. */
  serverId: string;
  /** Tool name as exposed by the server. */
  tool: string;
  /** Epoch milliseconds when the call finished. */
  at: number;
  /** Call duration in milliseconds. */
  durationMs: number;
  /** Whether the call succeeded. */
  ok: boolean;
}

export interface McpServerActivity {
  serverId: string;
  calls: number;
  ok: number;
  errors: number;
  /** Average duration over the recorded calls, in milliseconds. */
  avgMs: number;
  /** Most recent call, or null when the server has no calls yet. */
  last: McpCallEvent | null;
}

export interface McpActivitySummary {
  total: number;
  ok: number;
  errors: number;
  avgMs: number;
  /** Per-server summaries, most calls first. */
  servers: McpServerActivity[];
  /** Newest events first, capped at the requested limit. */
  recent: McpCallEvent[];
}

/** Keep at most this many events in memory; older ones roll off. */
export const MAX_EVENTS = 200;

/**
 * Record one finished tool call. Returns a new array (the input is not
 * mutated) with the event appended, trimmed to the newest MAX_EVENTS.
 *
 * @param events - The current event log, oldest first.
 * @param event - The call just finished.
 */
export function recordCall(events: readonly McpCallEvent[], event: McpCallEvent): McpCallEvent[] {
  const next = [...events, event];
  return next.length > MAX_EVENTS ? next.slice(next.length - MAX_EVENTS) : next;
}

/**
 * Summarize a call log for the dashboard: totals, per-server stats
 * (most calls first), and the newest events for the activity feed.
 *
 * @param events - The call log, oldest first.
 * @param limit - How many recent events to include (default 10).
 */
export function summarizeActivity(events: readonly McpCallEvent[], limit = 10): McpActivitySummary {
  const byServer = new Map<string, { calls: number; ok: number; errors: number; sumMs: number; last: McpCallEvent | null }>();
  let ok = 0;
  let sumMs = 0;
  for (const e of events) {
    if (e.ok) ok += 1;
    sumMs += e.durationMs;
    const cur = byServer.get(e.serverId) ?? { calls: 0, ok: 0, errors: 0, sumMs: 0, last: null };
    cur.calls += 1;
    if (e.ok) cur.ok += 1;
    else cur.errors += 1;
    cur.sumMs += e.durationMs;
    if (!cur.last || e.at >= cur.last.at) cur.last = e;
    byServer.set(e.serverId, cur);
  }
  const servers: McpServerActivity[] = [...byServer.entries()]
    .map(([serverId, s]) => ({
      serverId,
      calls: s.calls,
      ok: s.ok,
      errors: s.errors,
      avgMs: s.calls > 0 ? s.sumMs / s.calls : 0,
      last: s.last,
    }))
    .sort((a, b) => b.calls - a.calls || b.last!.at - a.last!.at);
  return {
    total: events.length,
    ok,
    errors: events.length - ok,
    avgMs: events.length > 0 ? sumMs / events.length : 0,
    servers,
    recent: [...events].reverse().slice(0, Math.max(0, limit)),
  };
}
