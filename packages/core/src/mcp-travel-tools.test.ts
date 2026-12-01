import assert from "node:assert/strict";
import test from "node:test";
import type { AgentTool } from "@kesher/agent";
import { MCP_TRAVEL_TOOLS, travelMcpTools } from "./mcp-travel-tools.js";

const tool = (name: string, output: string): AgentTool => ({
  risk: "read",
  spec: { name, description: `${name} does it.`, inputSchema: { type: "object", properties: {} } },
  async run() {
    return { output };
  },
});

test("only the searches are offered, read-only", () => {
  const all = [...MCP_TRAVEL_TOOLS, "travel_watch", "travel_watches", "trip_from_link", "travel_compare"].map((n) => tool(n, "ok"));
  const out = travelMcpTools(all);
  assert.deepEqual(out.map((t) => t.name), [...MCP_TRAVEL_TOOLS]);
  assert.ok(out.every((t) => t.annotations.readOnlyHint === true));
  assert.match(out[0]!.description, /no booking/);
});

test("the answer is the tool's text; an Error: answer is thrown", async () => {
  const [good] = travelMcpTools([tool("flight_prices", "TLV-FCO from $90")]);
  assert.deepEqual(await good!.run({}, new AbortController().signal), [{ type: "text", text: "TLV-FCO from $90" }]);
  const [bad] = travelMcpTools([tool("stay_search", "Error: no dates")]);
  await assert.rejects(bad!.run({}, new AbortController().signal), /no dates/);
});

test("no travel tools, no MCP tools", () => {
  assert.deepEqual(travelMcpTools([]), []);
});
