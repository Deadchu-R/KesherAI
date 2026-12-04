import { test } from "node:test";
import assert from "node:assert/strict";
import { mcpDashLine, mcpDashTiles, mcpDashboard, type McpDashServer, type McpState } from "./mcp-dashboard.js";

const server = (id: string, name: string, state: McpState, tools: number, enabled = true): McpDashServer => ({
  id,
  name,
  transport: state === "error" ? "http" : "stdio",
  enabled,
  status: { state, tools: Array.from({ length: tools }, (_, i) => ({ name: `t${i}` })) },
});

test("mcp dashboard: counts by state and the tool totals", () => {
  const d = mcpDashboard([
    server("notion", "Notion", "ready", 7),
    server("github", "GitHub", "ready", 12),
    server("jira", "Jira", "needs-sign-in", 4),
    server("unity", "Unity", "error", 0),
    server("linear", "Linear", "off", 0),
  ]);
  assert.deepEqual([d.total, d.active, d.waiting, d.failed, d.off, d.tools], [5, 2, 1, 1, 1, 19]);
  assert.equal(d.flow, 0.4, "the data-flow bar is the share of connectors that are connected");
});

test("mcp dashboard: connected connectors come first, share adds to 1", () => {
  const d = mcpDashboard([server("jira", "Jira", "needs-sign-in", 4), server("github", "GitHub", "ready", 12), server("notion", "Notion", "ready", 7)]);
  assert.deepEqual(d.rows.map((r) => r.id), ["github", "notion", "jira"], "connected first, by tools; the rest by name");
  assert.deepEqual(d.rows.map((r) => r.level), ["ok", "ok", "warn"]);
  assert.ok(Math.abs(d.rows.reduce((n, r) => n + r.share, 0) - 1) < 1e-9);
  assert.ok(Math.abs(d.rows[0]!.share - 12 / 19) < 1e-9);
  assert.deepEqual(d.rows.map((r) => r.tools), [12, 7, 0], "a connector that is not connected shows no tools");
});

test("mcp dashboard: nothing connected, or nothing at all", () => {
  const empty = mcpDashboard([]);
  assert.deepEqual([empty.total, empty.active, empty.flow], [0, 0, 0]);
  assert.deepEqual(empty.rows, []);
  assert.equal(mcpDashLine(empty, words), "No connectors");
  const only = mcpDashboard([server("github", "GitHub", "connecting", 0)]);
  assert.equal(only.flow, 0);
  assert.equal(only.waiting, 1);
});

test("mcp dashboard: tiles and the summary line, Hebrew and English", () => {
  const d = mcpDashboard([
    server("notion", "Notion", "ready", 7),
    server("jira", "Jira", "needs-sign-in", 4),
    server("unity", "Unity", "error", 0),
    server("linear", "Linear", "connecting", 0),
  ]);
  assert.deepEqual(mcpDashTiles(d).map((t) => [t.id, t.value, t.level]), [
    ["active", 1, "ok"],
    ["waiting", 2, "warn"],
    ["failed", 1, "bad"],
    ["tools", 7, "idle"],
  ]);
  assert.equal(mcpDashLine(d, words), "1 connected · 2 waiting · 1 failed · 7 tools");
  assert.equal(mcpDashLine(d, wordsHe), "1 מחובר · 2 ממתינות · 1 תקלה · 7 כלים");
});

test("MCP dashboard updates: the data flows live as connectors come and go", async () => {
  /** The live feed: `/api/mcp` is read again every 3 seconds (McpSection's interval). */
  const feed: McpDashServer[][] = [
    [server("notion", "Notion", "connecting", 0)],
    [server("notion", "Notion", "ready", 7), server("jira", "Jira", "needs-sign-in", 4)],
    [server("notion", "Notion", "ready", 7), server("jira", "Jira", "ready", 12)],
    [server("notion", "Notion", "error", 7), server("jira", "Jira", "ready", 12), server("unity", "Unity", "ready", 3)],
  ];
  const seen: Array<[number, number, number, number]> = [];
  for (const servers of feed) {
    // The page re-reads and re-renders on every tick; each render re-computes from the new list.
    const d = await Promise.resolve(mcpDashboard(servers));
    seen.push([d.active, d.waiting, d.tools, Math.round(d.flow * 100)]);
  }
  // Nothing ready yet, then Notion connects, then Jira too, then Notion fails and Unity appears.
  assert.deepEqual(seen, [
    [0, 1, 0, 0],
    [1, 1, 7, 50],
    [2, 0, 19, 100],
    [2, 0, 15, 67],
  ]);
  const last = mcpDashboard(feed[3]!);
  assert.deepEqual(mcpDashTiles(last).map((t) => [t.id, t.value]), [["active", 2], ["waiting", 0], ["failed", 1], ["tools", 15]]);
  assert.equal(last.flow, 2 / 3, "the flow bar follows the share of connected connectors on every update");
});

const words: Parameters<typeof mcpDashLine>[1] = { connected: ["connected", "connected"], waiting: ["waiting", "waiting"], failed: ["failed", "failed"], tools: ["tool", "tools"], none: "No connectors" };
const wordsHe: Parameters<typeof mcpDashLine>[1] = { connected: ["מחובר", "מחוברים"], waiting: ["ממתינה", "ממתינות"], failed: ["תקלה", "תקלות"], tools: ["כלי", "כלים"], none: "אין מחברים" };
