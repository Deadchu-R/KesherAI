/**
 * The MCP connector status dashboard (docs/research/r-20261127-09.md, T8): the connectors of
 * `/api/mcp` turned into a live overview of the integrations and their data flow — how many are
 * connected, how many are waiting or failed, how many tools they give the chats, and how the tools
 * are spread between them (the share bar of each connector). Shown above the connector list on the
 * Connections page (built for a 390 px phone); the page re-reads every 3 seconds, so it is real time.
 * Pure (no React, no network), so it is tested on its own.
 */

/** The states `/api/mcp` reports for one connector (the `status.state` of the page's own Server type). */
export type McpState = "off" | "connecting" | "ready" | "needs-sign-in" | "error";

/** One connector, the part the dashboard reads. */
export interface McpDashServer {
  id: string;
  name: string;
  transport: "stdio" | "http";
  /** The connector is switched on (not turned off by the user). */
  enabled: boolean;
  status: { state: McpState; error?: string; tools: unknown[] };
}

/** How a connector stands: ok connected, warn waiting, bad failed, idle off or connecting. */
export type McpDashLevel = "ok" | "warn" | "bad" | "idle";

/** One connector's row in the dashboard. */
export interface McpDashRow {
  id: string;
  name: string;
  state: McpState;
  level: McpDashLevel;
  /** Tools the connector offers now. */
  tools: number;
  /** Its part of the connected connectors' tools, 0-1 (the flow bar's width). */
  share: number;
  transport: "stdio" | "http";
}

/** The whole dashboard. */
export interface McpDashboard {
  /** Every connector, connected first, then the others by name. */
  rows: McpDashRow[];
  /** Connectors in all. */
  total: number;
  /** Connected connectors (state `ready`). */
  active: number;
  /** Waiting for a sign-in or still connecting. */
  waiting: number;
  /** Failed connectors. */
  failed: number;
  /** Connectors switched off. */
  off: number;
  /** Tools the connected connectors give the chats. */
  tools: number;
  /** The connected connectors' tools as one bar: 0-1 (100% when every connector is connected). */
  flow: number;
}

/** A connector's level from its state. */
export function mcpLevel(state: McpState): McpDashLevel {
  if (state === "ready") return "ok";
  if (state === "error") return "bad";
  if (state === "needs-sign-in") return "warn";
  return "idle";
}

/**
 * Builds the dashboard from `/api/mcp`'s servers.
 *
 * @param servers - Every configured connector, with its state and tools.
 * @returns The counts, the per-connector rows and the data-flow bars.
 */
export function mcpDashboard(servers: McpDashServer[]): McpDashboard {
  const rows: McpDashRow[] = servers.map((s) => ({
    id: s.id,
    name: s.name,
    state: s.status.state,
    level: mcpLevel(s.status.state),
    tools: s.status.state === "ready" ? s.status.tools.length : 0,
    share: 0,
    transport: s.transport,
  }));
  const active = rows.filter((r) => r.state === "ready");
  const tools = active.reduce((n, r) => n + r.tools, 0);
  for (const r of active) r.share = tools > 0 ? r.tools / tools : 0;
  const flow = servers.length > 0 ? active.length / servers.length : 0;
  return {
    rows: [...active, ...rows.filter((r) => r.state !== "ready").sort((a, b) => a.name.localeCompare(b.name))],
    total: servers.length,
    active: active.length,
    waiting: rows.filter((r) => r.state === "needs-sign-in" || r.state === "connecting").length,
    failed: rows.filter((r) => r.state === "error").length,
    off: rows.filter((r) => r.state === "off").length,
    tools,
    flow,
  };
}

/** A count with its label, for the dashboard's tiles. */
export interface McpDashTile {
  id: "active" | "waiting" | "failed" | "tools";
  value: number;
  level: McpDashLevel;
}

/**
 * The dashboard's tiles: how many connectors are connected, waiting, failed, and how many tools
 * the connected ones give. A connector switched off or still connecting is left out of the tiles.
 *
 * @param d - The dashboard (from {@link mcpDashboard}).
 * @returns The tiles in the order they are shown.
 */
export function mcpDashTiles(d: McpDashboard): McpDashTile[] {
  return [
    { id: "active", value: d.active, level: "ok" },
    { id: "waiting", value: d.waiting, level: "warn" },
    { id: "failed", value: d.failed, level: "bad" },
    { id: "tools", value: d.tools, level: "idle" },
  ];
}

/**
 * The dashboard's one-line summary, for a title and for assistive technology.
 *
 * @param d - The dashboard (from {@link mcpDashboard}).
 * @param words - The words of the summary in the interface's language, each as a pair: the word for
 * one ({@code "ממתינה"}, {@code "tool"}) and the word for more ({@code "ממתינות"}, {@code "tools"}).
 * @returns The line, empty when there is no connector at all.
 */
export function mcpDashLine(
  d: McpDashboard,
  words: {
    connected: [one: string, more: string];
    waiting: [one: string, more: string];
    failed: [one: string, more: string];
    tools: [one: string, more: string];
    none: string;
  },
): string {
  if (d.total === 0) return words.none;
  const at = (n: number, [one, more]: [string, string]) => `${n} ${n === 1 ? one : more}`;
  return [
    at(d.active, words.connected),
    ...(d.waiting ? [at(d.waiting, words.waiting)] : []),
    ...(d.failed ? [at(d.failed, words.failed)] : []),
    at(d.tools, words.tools),
  ].join(" · ");
}
