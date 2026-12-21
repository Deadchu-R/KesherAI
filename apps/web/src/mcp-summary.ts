export type McpState = "off" | "connecting" | "ready" | "needs-sign-in" | "error";

/** Counts for the connector status strip (Settings › Connections › MCP). */
export interface McpSummary { total: number; ready: number; connecting: number; needsSignIn: number; error: number; off: number; tools: number }

/** Sums the connectors by state, and the tools of the ones that are ready. Disabled servers count as off. */
export function summarizeMcp(servers: Array<{ enabled: boolean; status: { state: McpState; tools: unknown[] } }>): McpSummary {
  const r: McpSummary = { total: servers.length, ready: 0, connecting: 0, needsSignIn: 0, error: 0, off: 0, tools: 0 };
  for (const s of servers) {
    const state = s.enabled ? s.status.state : "off";
    if (state === "ready") { r.ready++; r.tools += s.status.tools.length; }
    else if (state === "connecting") r.connecting++;
    else if (state === "needs-sign-in") r.needsSignIn++;
    else if (state === "error") r.error++;
    else r.off++;
  }
  return r;
}
