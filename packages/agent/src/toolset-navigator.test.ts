import assert from "node:assert/strict";
import { test } from "node:test";
import type { ToolCall } from "@kesher/shared";
import { CHARS_PER_TOKEN, sizeOf } from "./context.js";
import { AgentSession, type ModelTurn } from "./session.js";
import type { AgentTool } from "./tools.js";

test("an Unreal-sized MCP toolset fits the first request and reveals one schema on demand", async () => {
  const toolset = { id: "unreal", name: "Unreal Editor" };
  const name = "mcp_unreal_move_actor";
  const hidden = "mcp_unreal_tool_5";
  const applied: Record<string, unknown>[] = [];
  const member = (toolName: string): AgentTool => ({
    toolset,
    spec: {
      name: toolName, description: "Unreal Editor operation.",
      inputSchema: { type: "object", properties: Object.fromEntries(Array.from({ length: 10 }, (_, i) => [
        `arg_${i}`, { type: "string", description: `Schema for argument ${i} of ${toolName}, including its unit and allowed values.` },
      ])) },
    },
    risk: "exec",
    run: async (input) => {
      applied.push(input);
      return { output: "Actor moved." };
    },
  });
  const tools = [member(name), ...Array.from({ length: 139 }, (_, i) => member(`mcp_unreal_tool_${i}`))];
  const seen: Parameters<ModelTurn>[0][] = [];
  const pick = { toolset: toolset.id, tool: name };
  const calls: ToolCall[][] = [
    [
      { id: "list", name: "list_toolsets", arguments: {} },
      { id: "browse", name: "describe_toolsets", arguments: { toolset: toolset.id, query: "move_actor" } },
      { id: "hidden", name: "describe_tools", arguments: { toolset: toolset.id, tool: hidden } },
      { id: "guess", name: "call_tool", arguments: { ...pick, arguments: { arg_0: "too soon" } } },
      { id: "direct", name, arguments: { arg_0: "too soon" } },
      { id: "load", name: "more_tools", arguments: { names: [name] } },
    ],
    [{ id: "describe", name: "describe_tools", arguments: pick }],
    [
      { id: "blocked", name: "call_tool", arguments: { ...pick, arguments: { path: "blocked" } } },
      { id: "run", name: "call_tool", arguments: { ...pick, arguments: { arg_0: "Cube" } } },
    ],
  ];
  const model: ModelTurn = async (request) => {
    seen.push(structuredClone(request));
    const toolCalls = calls[seen.length - 1] ?? [];
    return { text: toolCalls.length ? "" : "Done.", toolCalls };
  };
  const session = new AgentSession({
    id: "unreal", modelId: "cloud/test", model, mode: "auto", tools, systemPrompt: "Help with the editor.",
    route: async () => ({ tools: [name], hide: [hidden] }),
  });
  const gated: Array<{ name: string; risk: string; path?: string }> = [];
  session.setCallGate((call) => {
    gated.push(call);
    return call.path === "blocked" ? "Blocked by the chat." : undefined;
  });
  const idle = new Promise<void>((resolve, reject) => {
    session.on("event", (event) => {
      if (event.type === "status" && event.status === "idle") resolve();
      if (event.type === "status" && event.status === "error") reject(new Error(event.message));
    });
  });
  session.send("Move the cube in Unreal.");
  await idle;

  const first = seen[0]!;
  const baseline = JSON.stringify(tools.map((item) => item.spec)).length / CHARS_PER_TOKEN;
  const tokens = Math.ceil((sizeOf(first.messages) + JSON.stringify(first.tools).length) / CHARS_PER_TOKEN);
  assert.ok(baseline > 20_000);
  assert.ok(tokens < 1_000, `estimated ${tokens} tokens in the first request`);
  assert.equal(seen.length, 4);
  assert.deepEqual(first.tools.filter((spec) => ["list_toolsets", "describe_toolsets", "describe_tools", "call_tool"].includes(spec.name)).map((spec) => spec.name),
    ["list_toolsets", "describe_toolsets", "describe_tools", "call_tool"]);
  assert.ok(seen.every((request) => !JSON.stringify(request.tools).includes("mcp_unreal_")));
  const result = (step: number, id: string) => seen[step]!.messages.find((message) => message.toolCallId === id)?.content ?? "";
  assert.deepEqual(JSON.parse(result(1, "list")), [{ ...toolset, tools: 139 }]);
  assert.deepEqual(JSON.parse(result(1, "browse")), { tools: [{ name, description: "Unreal Editor operation." }] });
  assert.match(result(1, "hidden"), /^Error:/);
  assert.match(result(1, "guess"), /Run describe_tools/);
  assert.match(result(1, "direct"), /^Error:/);
  assert.match(result(1, "load"), /None of those names/);
  assert.ok(!JSON.stringify(seen[1]!.messages).includes("Schema for argument"));
  assert.deepEqual(JSON.parse(result(2, "describe")), tools[0]!.spec);
  assert.match(result(3, "blocked"), /Blocked by the chat/);
  assert.equal(result(3, "run"), "Actor moved.");
  assert.deepEqual(gated, [{ name, risk: "exec", path: "blocked" }, { name, risk: "exec" }]);
  assert.deepEqual(applied, [{ arg_0: "Cube" }]);
});
