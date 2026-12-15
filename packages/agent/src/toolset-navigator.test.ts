import assert from "node:assert/strict";
import { test } from "node:test";
import { CHARS_PER_TOKEN } from "./context.js";
import { AgentSession, type ModelTurn } from "./session.js";
import type { AgentTool } from "./tools.js";

test("an Unreal-sized MCP server stays below the first-request budget and describes schemas on demand", async () => {
  const firstTurnBudget = 1_000;
  const toolset = { id: "unreal-editor-connector-with-a-long-id", label: "Unreal Editor" };
  const schema = {
    type: "object",
    properties: Object.fromEntries(Array.from({ length: 12 }, (_, i) => [
      `setting_${i}`, { type: "string", description: "An editor setting with its full explanation and supported values." },
    ])),
  };
  const inputs: Record<string, unknown>[] = [];
  const engine: AgentTool[] = Array.from({ length: 140 }, (_, i) => ({
    toolset: { ...toolset, name: `Editor.Tool${i}` },
    spec: { name: `mcp_unreal_editor_tool${i}`, description: "An Unreal Editor operation.", inputSchema: schema },
    risk: "read",
    ...(i === 8 ? { gate: async () => ({ action: "deny" as const, reason: "Editor operation blocked" }) } : {}),
    run: async (input) => {
      inputs.push(input);
      return { output: "Read from the editor" };
    },
  }));
  const small: AgentTool = {
    ...engine[0]!,
    toolset: { id: "small", label: "Small connector", name: "ping" },
    spec: { name: "mcp_small_ping", description: "Ping", inputSchema: { type: "object", properties: {} } },
  };
  const seen: Parameters<ModelTurn>[0][] = [];
  const model: ModelTurn = async (req) => {
    seen.push(structuredClone(req));
    const next = (verb: string, args: Record<string, unknown>) => ({
      text: "",
      toolCalls: [{ id: String(seen.length), name: req.tools.find((t) => t.name.endsWith(`_${verb}_nav`))!.name, arguments: args }],
    });
    switch (seen.length) {
      case 1: return next("list_toolsets", {});
      case 2: return next("describe_toolsets", { query: "tool7" });
      case 3: return next("describe_tools", { tool: "Editor.Tool7" });
      case 4: return next("call_tool", { tool: "Editor.Tool7", arguments: { setting_0: "Cube" } });
      case 5: return next("call_tool", { tool: "Editor.Tool8", arguments: {} });
      default: return { text: "Done", toolCalls: [] };
    }
  };
  const session = new AgentSession({
    id: "unreal", modelId: "test", model, mode: "ask", tools: [...engine, small], systemPrompt: "sys",
    toolSearch: () => ["mcp_small_ping"],
  });
  const idle = new Promise<void>((resolve) => {
    session.on("event", (e) => {
      if (e.type === "status" && (e.status === "idle" || e.status === "error")) resolve();
    });
  });
  session.send("Read the cube in Unreal.");
  await idle;

  const first = seen[0]!;
  const estimatedTokens = Math.ceil(JSON.stringify({ messages: first.messages, tools: first.tools }).length / CHARS_PER_TOKEN);
  assert.ok(estimatedTokens < firstTurnBudget, `first request used an estimated ${estimatedTokens} tokens`);
  const navigation = first.tools.filter((t) => t.name.startsWith("mcp_unreal-"));
  assert.equal(navigation.length, 4);
  assert.ok(navigation.every((t) => /^[a-zA-Z0-9_-]{1,64}$/.test(t.name)));
  assert.ok(first.tools.some((t) => t.name === small.spec.name));
  assert.ok(!JSON.stringify(first).includes("Editor.Tool7"));
  assert.ok(!JSON.stringify(seen.slice(0, 3)).includes("setting_11"));
  assert.ok(JSON.stringify(seen[2]!.messages).includes("Editor.Tool7"));
  assert.ok(JSON.stringify(seen[3]!.messages).includes("setting_11"));
  assert.deepEqual(inputs, [{ setting_0: "Cube" }]);
  assert.ok(JSON.stringify(seen.at(-1)!.messages).includes("Editor operation blocked"));

  session.setTools([small]);
  assert.deepEqual(session.toolNames(), [small.spec.name]);
});
