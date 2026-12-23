import test from "node:test";
import assert from "node:assert/strict";
import { buildMcpDashboard } from "./mcp-dashboard.js";
import type { McpServerStatus } from "./mcp.js";

const tool = (name: string) => ({ name, inputSchema: { type: "object" } }) as unknown as McpServerStatus["tools"][number];

test("buildMcpDashboard counts states and sorts errors first", () => {
  const d = buildMcpDashboard([
    { id: "b", state: "ready", tools: [tool("x"), tool("y")] },
    { id: "a", state: "ready", tools: [tool("z")], asleep: true },
    { id: "c", state: "error", error: "boom", tools: [] },
    { id: "d", state: "needs-sign-in", tools: [] },
  ]);
  assert.equal(d.total, 4);
  assert.equal(d.active, 2);
  assert.equal(d.failing, 1);
  assert.equal(d.needSignIn, 1);
  assert.equal(d.tools, 3);
  assert.equal(d.rows[0]?.id, "c");
  assert.equal(d.rows[0]?.error, "boom");
  assert.equal(d.rows[1]?.id, "a");
  assert.match(d.rows[1]?.he ?? "", /ישן/);
});

test("buildMcpDashboard hides tools of a server whose tool list changed", () => {
  const d = buildMcpDashboard([{ id: "p", state: "ready", tools: [tool("x")], pinChanged: { added: ["x"], removed: [], approvedAt: 0 } }]);
  assert.equal(d.active, 0);
  assert.equal(d.tools, 0);
  assert.equal(d.rows[0]?.en, "Tools need approval");
});
