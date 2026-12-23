import type { McpServerStatus } from "./mcp.js";

/** One connector row of the status dashboard. */
export interface McpDashboardRow {
  id: string;
  state: McpServerStatus["state"];
  /** Short label in Hebrew. */
  he: string;
  /** Short label in English. */
  en: string;
  /** Tools offered to the model (none while off, signed out, in error or waiting for approval). */
  tools: number;
  /** True while the connector can answer a call (ready, or a packaged program asleep that starts on the first call). */
  active: boolean;
  error?: string;
}

/** The dashboard: rows plus totals. */
export interface McpDashboard {
  rows: McpDashboardRow[];
  total: number;
  active: number;
  failing: number;
  needSignIn: number;
  tools: number;
}

const LABELS: Record<McpServerStatus["state"], { he: string; en: string }> = {
  off: { he: "כבוי", en: "Off" },
  connecting: { he: "מתחבר", en: "Connecting" },
  ready: { he: "פעיל", en: "Ready" },
  "needs-sign-in": { he: "נדרשת התחברות", en: "Sign-in needed" },
  error: { he: "שגיאה", en: "Error" },
};

/**
 * Sums the state of every MCP connector for the status dashboard.
 *
 * @param statuses - One status per connector ({@link McpServerStatus}).
 * @returns Rows (sorted: errors first, then by id) and totals.
 */
export function buildMcpDashboard(statuses: McpServerStatus[]): McpDashboard {
  const rows: McpDashboardRow[] = statuses.map((st) => {
    const blocked = !!st.pinChanged;
    const l = blocked ? { he: "ממתין לאישור כלים", en: "Tools need approval" } : LABELS[st.state];
    const row: McpDashboardRow = {
      id: st.id,
      state: st.state,
      he: st.asleep && !blocked ? "ישן (יופעל בקריאה)" : l.he,
      en: st.asleep && !blocked ? "Asleep (starts on call)" : l.en,
      tools: st.state === "ready" && !blocked ? st.tools.length : 0,
      active: st.state === "ready" && !blocked,
    };
    if (st.error) row.error = st.error;
    return row;
  });
  const rank = (r: McpDashboardRow) => (r.state === "error" ? 0 : 1);
  rows.sort((a, b) => rank(a) - rank(b) || a.id.localeCompare(b.id));
  return {
    rows,
    total: rows.length,
    active: rows.filter((r) => r.active).length,
    failing: rows.filter((r) => r.state === "error").length,
    needSignIn: rows.filter((r) => r.state === "needs-sign-in").length,
    tools: rows.reduce((n, r) => n + r.tools, 0),
  };
}
