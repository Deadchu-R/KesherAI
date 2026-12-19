/** One connector as the dashboard sees it (a subset of the `/api/mcp` server). */
export interface DashServer { enabled: boolean; status: { state: string; tools: unknown[] } }

/** What the MCP dashboard strip shows. */
export interface DashSummary { total: number; ready: number; waiting: number; failed: number; off: number; tools: number }

/**
 * Counts connectors by state for the dashboard strip. Disabled ones count as off; tools are counted only for ready ones.
 *
 * @param servers - The servers from `/api/mcp`.
 * @returns The counts.
 */
export function summarizeMcp(servers: DashServer[]): DashSummary {
  const r: DashSummary = { total: servers.length, ready: 0, waiting: 0, failed: 0, off: 0, tools: 0 };
  for (const s of servers) {
    const st = s.enabled ? s.status.state : "off";
    if (st === "ready") { r.ready++; r.tools += s.status.tools.length; }
    else if (st === "connecting" || st === "needs-sign-in") r.waiting++;
    else if (st === "error") r.failed++;
    else r.off++;
  }
  return r;
}
