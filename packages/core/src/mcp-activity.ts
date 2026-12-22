/**
 * MCP connector status dashboard data.
 *
 * Pure helpers that turn the raw MCP server list (as returned by the
 * `/api/mcp` routes) into a dashboard-ready summary: per-connector status,
 * counts by state, and recent activity. No I/O, no timers — the caller
 * supplies the server list and the current time, so this stays testable
 * with node:test.
 */

/** Dashboard state of one MCP connector. */
export type McpConnectorState = "connected" | "connecting" | "error" | "disabled" | "unknown";

/** One MCP server as reported by the server (see routes/mcp.ts). */
export interface McpServerInfo {
  /** Unique id of the server. */
  id: string;
  /** Display name of the server. */
  name: string;
  /** Transport kind, e.g. "stdio" or "sse". */
  transport?: string;
  /** Whether the server is enabled in settings. */
  enabled?: boolean;
  /** Last known connection state, when the server reports one. */
  status?: string;
  /** Last error message, when the server is in an error state. */
  error?: string;
  /** Unix timestamp (ms) of the last successful activity, if known. */
  lastActivityAt?: number;
}

/** Dashboard row for one connector. */
export interface McpConnectorStatus {
  id: string;
  name: string;
  transport: string;
  state: McpConnectorState;
  /** True when the connector is enabled in settings. */
  enabled: boolean;
  /** Error message, present only when state is "error". */
  error?: string;
  /** Age of the last activity in ms, or null when unknown. */
  lastActivityAgeMs: number | null;
}

/** Aggregate counts for the dashboard header. */
export interface McpStatusSummary {
  total: number;
  connected: number;
  connecting: number;
  error: number;
  disabled: number;
  unknown: number;
  /** True when at least one connector is connected. */
  anyConnected: boolean;
  /** True when at least one connector is in an error state. */
  anyError: boolean;
}

/**
 * Map a raw server entry to its dashboard state.
 *
 * Disabled servers win over any reported status; a reported "connected"
 * (or "ok"/"ready") counts as connected, "connecting"/"starting" as
 * connecting, and any other non-empty status as an error when an error
 * message is present, otherwise unknown.
 */
export function connectorState(server: McpServerInfo): McpConnectorState {
  if (server.enabled === false) return "disabled";
  const status = (server.status ?? "").toLowerCase();
  if (status === "connected" || status === "ok" || status === "ready") return "connected";
  if (status === "connecting" || status === "starting" || status === "pending") return "connecting";
  if (status === "error" || status === "failed" || server.error) return "error";
  return "unknown";
}

/**
 * Build the dashboard rows from the raw server list.
 *
 * Rows keep the input order. `now` is the current time in ms (defaults to
 * Date.now()); activity ages are clamped at 0 for future timestamps.
 */
export function buildConnectorStatus(servers: readonly McpServerInfo[], now: number = Date.now()): McpConnectorStatus[] {
  return servers.map((server) => {
    const state = connectorState(server);
    const lastActivityAgeMs =
      typeof server.lastActivityAt === "number" && Number.isFinite(server.lastActivityAt)
        ? Math.max(0, now - server.lastActivityAt)
        : null;
    return {
      id: server.id,
      name: server.name,
      transport: server.transport ?? "unknown",
      state,
      enabled: server.enabled !== false,
      ...(state === "error" && server.error ? { error: server.error } : {}),
      lastActivityAgeMs,
    };
  });
}

/** Count connectors by state and flag whether any are connected or in error. */
export function summarizeConnectors(statuses: readonly McpConnectorStatus[]): McpStatusSummary {
  const summary: McpStatusSummary = {
    total: statuses.length,
    connected: 0,
    connecting: 0,
    error: 0,
    disabled: 0,
    unknown: 0,
    anyConnected: false,
    anyError: false,
  };
  for (const status of statuses) {
    summary[status.state] += 1;
    if (status.state === "connected") summary.anyConnected = true;
    if (status.state === "error") summary.anyError = true;
  }
  return summary;
}

/**
 * Sort dashboard rows for display: errors first, then connecting, then
 * connected, then disabled, then unknown; within a state, most recent
 * activity first (unknown ages last), then by name. Returns a new array.
 */
export function sortConnectorStatus(statuses: readonly McpConnectorStatus[]): McpConnectorStatus[] {
  const rank: Record<McpConnectorState, number> = {
    error: 0,
    connecting: 1,
    connected: 2,
    disabled: 3,
    unknown: 4,
  };
  return [...statuses].sort((a, b) => {
    if (rank[a.state] !== rank[b.state]) return rank[a.state] - rank[b.state];
    const ageA = a.lastActivityAgeMs ?? Number.POSITIVE_INFINITY;
    const ageB = b.lastActivityAgeMs ?? Number.POSITIVE_INFINITY;
    if (ageA !== ageB) return ageA - ageB;
    return a.name.localeCompare(b.name);
  });
}

/**
 * Human-readable label for a connector state, in Hebrew or English.
 * `lang` defaults to "en"; any other value falls back to English.
 */
export function connectorStateLabel(state: McpConnectorState, lang: "he" | "en" = "en"): string {
  const labels: Record<McpConnectorState, { he: string; en: string }> = {
    connected: { he: "מחובר", en: "Connected" },
    connecting: { he: "מתחבר", en: "Connecting" },
    error: { he: "שגיאה", en: "Error" },
    disabled: { he: "כבוי", en: "Disabled" },
    unknown: { he: "לא ידוע", en: "Unknown" },
  };
  return lang === "he" ? labels[state].he : labels[state].en;
}
