import assert from "node:assert/strict";
import { mkdtemp } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { AgentSession, type AgentTool, type ModelTurn } from "@kesher/agent";
import { CLOUD_TOOL_BUDGET, cloudNeedsToolSearch, toolSpecChars } from "./cloud-tool-search.js";

/** A tool with a schema of `props` properties, each with its own description (as an engine MCP server sends). */
const tool = (name: string, props = 2): AgentTool => ({
  risk: "safe",
  spec: {
    name,
    description: `The ${name} tool. It does one engine thing and explains its inputs at length so the model can use it.`,
    inputSchema: { type: "object", properties: Object.fromEntries(Array.from({ length: props }, (_, i) => [`arg_${i}`, { type: "string", description: `Argument ${i} of ${name}: what it is, its unit and its allowed values.` }])) },
  },
  run: async () => ({ output: "" }),
});

const CORE = ["read_file", "write_file", "web_search"];
/** The everyday tools plus a big engine server (~140 tools with ten arguments each, like Unreal's toolsets). */
const withEngine = () => [...CORE.map((n) => tool(n)), ...Array.from({ length: 140 }, (_, i) => tool(`mcp__unreal__tool_${i}`, 10))];

test("cloud tool search: on only past the budget, and never when the setting is off", () => {
  assert.equal(cloudNeedsToolSearch(CORE.map((n) => tool(n)), undefined), false);
  assert.ok(toolSpecChars(withEngine()) > CLOUD_TOOL_BUDGET);
  assert.equal(cloudNeedsToolSearch(withEngine(), undefined), true);
  assert.equal(cloudNeedsToolSearch(withEngine(), false), false);
  assert.equal(cloudNeedsToolSearch(CORE.map((n) => tool(n)), true, 10), true);
});

test("cloud tool search: with a big engine server attached, the first request's tools fit the budget; a tool loads when asked", async () => {
  const workspace = await mkdtemp(join(tmpdir(), "kesher-cloudts-"));
  const seen: Array<Parameters<ModelTurn>[0]["tools"]> = [];
  let step = 0;
  const model: ModelTurn = async (req, _signal, onText) => {
    seen.push(structuredClone(req.tools));
    step++;
    if (step === 1) return { text: "", toolCalls: [{ id: "c1", name: "more_tools", arguments: { names: ["mcp__unreal__tool_7"] } }] };
    onText("ok");
    return { text: "ok", toolCalls: [] };
  };
  const tools = withEngine();
  const session = new AgentSession({ id: "c", modelId: "cloud/m", model, mode: "auto", workspace, tools, systemPrompt: "sys", toolSearch: () => (cloudNeedsToolSearch(tools, undefined) ? CORE : undefined) });
  const idle = new Promise<void>((resolve) => {
    const on = (e: { type: string; status?: string }) => {
      if (e.type === "status" && (e.status === "idle" || e.status === "error")) {
        session.off("event", on);
        resolve();
      }
    };
    session.on("event", on);
  });
  void session.send("move the cube");
  await idle;
  const first = JSON.stringify(seen[0]).length;
  assert.ok(first < CLOUD_TOOL_BUDGET / 2, `first request carried ${first} characters of tools`);
  assert.ok(!seen[0]!.some((t) => t.name === "mcp__unreal__tool_7"));
  assert.ok(seen.at(-1)!.some((t) => t.name === "mcp__unreal__tool_7"), "the asked tool is sent in full on the next step");
});
