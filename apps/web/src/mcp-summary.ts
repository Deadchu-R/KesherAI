/** What the connector status strip in Settings › Connections › MCP shows: counts by state and the tools on offer. */
export interface McpSummary { total: number; ready: number; needSignIn: number; failed: number; connecting: number; off: number; tools: number }

/**
 * Counts connectors by state. A disabled connector counts as off whatever its last state was, and only
 * connectors that are ready add their tools.
 *
 * @param servers - The connectors from `/api/mcp` (only `enabled` and `status` are read).
 */
export function summarizeMcp(servers: ReadonlyArray<{ enabled: boolean; status: { state: string; tools: ReadonlyArray<unknown> } }>): McpSummary {
  const out: McpSummary = { total: servers.length, ready: 0, needSignIn: 0, failed: 0, connecting: 0, off: 0, tools: 0 };
  for (const s of servers) {
    const state = s.enabled ? s.status.state : "off";
    if (state === "ready") { out.ready++; out.tools += s.status.tools.length; }
    else if (state === "needs-sign-in") out.needSignIn++;
    else if (state === "error") out.failed++;
    else if (state === "connecting") out.connecting++;
    else out.off++;
  }
  return out;
}
