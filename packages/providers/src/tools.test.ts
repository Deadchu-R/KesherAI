import { test } from "node:test";
import assert from "node:assert/strict";
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import { once } from "node:events";
import { OpenAICompatibleProvider, toOpenAIMessages } from "./openai-compatible.js";
import { AnthropicProvider, addCacheBreakpoints, toAnthropicMessages } from "./anthropic.js";
import { parseToolArguments } from "./tool-args.js";
import type { AgentMessage } from "@kesher/shared";

/** Starts a server that records the last JSON body and answers with SSE lines. */
async function sseServer(lines: unknown[]) {
  let lastBody: Record<string, unknown> = {};
  const server = createServer(async (req: IncomingMessage, res: ServerResponse) => {
    let raw = "";
    for await (const c of req) raw += c;
    lastBody = raw ? (JSON.parse(raw) as Record<string, unknown>) : {};
    res.writeHead(200, { "content-type": "text/event-stream" });
    for (const l of lines) res.write(`data: ${typeof l === "string" ? l : JSON.stringify(l)}\n\n`);
    res.end();
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const { port } = server.address() as { port: number };
  return { url: `http://127.0.0.1:${port}`, body: () => lastBody, close: () => server.close() };
}

const history: AgentMessage[] = [
  { role: "system", content: "Be brief." },
  { role: "user", content: "Read a.txt" },
  { role: "assistant", content: "", toolCalls: [{ id: "c1", name: "read_file", arguments: { path: "a.txt" } }] },
  { role: "tool", toolCallId: "c1", toolName: "read_file", content: "hello" },
];

test("OpenAI tool calls are assembled from streamed fragments", async () => {
  const srv = await sseServer([
    { choices: [{ delta: { content: "Let me " } }] },
    { choices: [{ delta: { content: "check." } }] },
    { choices: [{ delta: { tool_calls: [{ index: 0, id: "call_9", function: { name: "write_file", arguments: '{"path":' } }] } }] },
    { choices: [{ delta: { tool_calls: [{ index: 0, function: { arguments: '"b.txt","content":"x"}' } }] } }] },
    "[DONE]",
  ]);
  try {
    const p = new OpenAICompatibleProvider({ id: "t", type: "openai-compatible", baseUrl: `${srv.url}/v1` });
    const deltas: string[] = [];
    const out = await p.chatWithTools(
      { providerModelId: "m", messages: history, tools: [{ name: "write_file", description: "d", inputSchema: { type: "object" } }] },
      undefined,
      (d) => deltas.push(d),
    );
    assert.equal(out.text, "Let me check.");
    assert.deepEqual(deltas, ["Let me ", "check."]);
    assert.deepEqual(out.toolCalls, [{ id: "call_9", name: "write_file", arguments: { path: "b.txt", content: "x" } }]);
    const body = srv.body() as { tools: Array<{ type: string; function: { name: string } }>; messages: unknown[] };
    assert.equal(body.tools[0]?.function.name, "write_file");
    assert.deepEqual(body.messages[2], {
      role: "assistant",
      content: null,
      tool_calls: [{ id: "c1", type: "function", function: { name: "read_file", arguments: '{"path":"a.txt"}' } }],
    });
    assert.deepEqual(body.messages[3], { role: "tool", tool_call_id: "c1", content: "hello" });
  } finally {
    srv.close();
  }
});

test("a logit bias (other alphabets in a Hebrew answer) is sent only when given", async () => {
  const srv = await sseServer([{ choices: [{ delta: { content: "שלום" } }] }, "[DONE]"]);
  try {
    const p = new OpenAICompatibleProvider({ id: "llamacpp", type: "openai-compatible", baseUrl: `${srv.url}/v1` });
    await p.chatWithTools({ providerModelId: "m", messages: history, tools: [], logitBias: [["水", -10]] });
    assert.deepEqual((srv.body() as { logit_bias?: unknown }).logit_bias, [["水", -10]]);
    await p.chatWithTools({ providerModelId: "m", messages: history, tools: [] });
    assert.equal((srv.body() as { logit_bias?: unknown }).logit_bias, undefined);
  } finally {
    srv.close();
  }
});

test("sampling fields (top_k, min_p, presence penalty) are sent only when given", async () => {
  const srv = await sseServer([{ choices: [{ delta: { content: "ok" } }] }, "[DONE]"]);
  try {
    const p = new OpenAICompatibleProvider({ id: "llamacpp", type: "openai-compatible", baseUrl: `${srv.url}/v1` });
    await p.chatWithTools({ providerModelId: "m", messages: history, tools: [], temperature: 0.6, topP: 0.95, topK: 20, minP: 0, presencePenalty: 0 });
    const b = srv.body() as Record<string, unknown>;
    assert.deepEqual([b.temperature, b.top_p, b.top_k, b.min_p, b.presence_penalty], [0.6, 0.95, 20, 0, 0]);
    await p.chatWithTools({ providerModelId: "m", messages: history, tools: [] });
    const c = srv.body() as Record<string, unknown>;
    assert.deepEqual([c.temperature, c.top_p, c.top_k, c.min_p, c.presence_penalty], [undefined, undefined, undefined, undefined, undefined]);
  } finally {
    srv.close();
  }
});

test("OpenAI requests without tools omit the tools field", () => {
  assert.deepEqual(toOpenAIMessages([{ role: "user", content: "hi" }]), [{ role: "user", content: "hi" }]);
});

test("Anthropic tool_use blocks and JSON deltas become tool calls", async () => {
  const srv = await sseServer([
    { type: "message_start", message: { usage: { input_tokens: 12 } } },
    { type: "content_block_start", index: 0, content_block: { type: "text" } },
    { type: "content_block_delta", index: 0, delta: { type: "text_delta", text: "On it." } },
    { type: "content_block_start", index: 1, content_block: { type: "tool_use", id: "tu_1", name: "run_command" } },
    { type: "content_block_delta", index: 1, delta: { type: "input_json_delta", partial_json: '{"command":"npm' } },
    { type: "content_block_delta", index: 1, delta: { type: "input_json_delta", partial_json: ' test"}' } },
    { type: "message_delta", usage: { output_tokens: 7 } },
    { type: "message_stop" },
  ]);
  try {
    const p = new AnthropicProvider({ id: "a", type: "anthropic", apiKey: "k", baseUrl: `${srv.url}/v1` });
    const out = await p.chatWithTools({ providerModelId: "claude", messages: history, tools: [] });
    assert.equal(out.text, "On it.");
    assert.deepEqual(out.toolCalls, [{ id: "tu_1", name: "run_command", arguments: { command: "npm test" } }]);
    assert.deepEqual(out.usage, { inputTokens: 12, outputTokens: 7 });
    const body = srv.body() as { system: unknown; tools?: unknown };
    assert.deepEqual(body.system, [{ type: "text", text: "Be brief.", cache_control: { type: "ephemeral" } }]);
    assert.equal(body.tools, undefined);
  } finally {
    srv.close();
  }
});

test("Anthropic conversion merges tool results into one user turn", () => {
  const { messages } = toAnthropicMessages([
    ...history,
    { role: "tool", toolCallId: "c2", toolName: "x", content: "" },
    { role: "user", content: "thanks" },
  ]);
  assert.deepEqual(messages.map((m) => m.role), ["user", "assistant", "user"]);
  assert.deepEqual(messages[2]?.content, [
    { type: "tool_result", tool_use_id: "c1", content: "hello" },
    { type: "tool_result", tool_use_id: "c2", content: "(no output)" },
    { type: "text", text: "thanks" },
  ]);
});

test("cache counts carried by the message_delta usage are mapped into the prompt total", async () => {
  const srv = await sseServer([
    { type: "message_start", message: { usage: { input_tokens: 100 } } },
    { type: "content_block_delta", index: 0, delta: { type: "text_delta", text: "ok" } },
    { type: "message_delta", usage: { output_tokens: 3, cache_read_input_tokens: 700, cache_creation_input_tokens: 400 } },
  ]);
  try {
    const p = new AnthropicProvider({ id: "a", type: "anthropic", apiKey: "k", baseUrl: `${srv.url}/v1` });
    const out = await p.chatWithTools({ providerModelId: "claude", messages: history, tools: [] });
    assert.deepEqual(out.usage, { inputTokens: 1200, outputTokens: 3, cachedTokens: 700, cacheWriteTokens: 400 });
    const events: Array<{ type: string; usage?: { inputTokens?: number; outputTokens?: number; cachedTokens?: number; cacheWriteTokens?: number } }> = [];
    for await (const ev of p.chat({ providerModelId: "claude", messages: history })) events.push(ev);
    const done = events.find((e) => e.type === "done");
    assert.deepEqual(done?.usage, { inputTokens: 1200, outputTokens: 3, cachedTokens: 700, cacheWriteTokens: 400 });
  } finally {
    srv.close();
  }
});

test("Anthropic cache counts are read and added into the prompt total", async () => {
  const srv = await sseServer([
    { type: "message_start", message: { usage: { input_tokens: 10, cache_read_input_tokens: 900, cache_creation_input_tokens: 90 } } },
    { type: "content_block_delta", index: 0, delta: { type: "text_delta", text: "ok" } },
    { type: "message_delta", usage: { output_tokens: 3 } },
  ]);
  try {
    const p = new AnthropicProvider({ id: "a", type: "anthropic", apiKey: "k", baseUrl: `${srv.url}/v1` });
    const tools = [{ name: "a", description: "d", inputSchema: {} }, { name: "b", description: "d", inputSchema: {} }];
    const out = await p.chatWithTools({ providerModelId: "claude", messages: history, tools });
    assert.deepEqual(out.usage, { inputTokens: 1000, outputTokens: 3, cachedTokens: 900, cacheWriteTokens: 90 });
    const body = srv.body() as { tools: Array<{ cache_control?: unknown }> };
    assert.equal(body.tools[0]?.cache_control, undefined);
    assert.deepEqual(body.tools[1]?.cache_control, { type: "ephemeral" });
    // Turned off: plain system string, no breakpoints.
    const off = new AnthropicProvider({ id: "a", type: "anthropic", apiKey: "k", baseUrl: `${srv.url}/v1`, options: { promptCache: false } });
    await off.chatWithTools({ providerModelId: "claude", messages: history, tools });
    assert.equal(JSON.stringify(srv.body()).includes("cache_control"), false);
    assert.equal((srv.body() as { system: unknown }).system, "Be brief.");
  } finally {
    srv.close();
  }
});

test("cache breakpoints: last tool, first system block, last two user turns, never more than four", () => {
  const conv = toAnthropicMessages([
    { role: "system", content: "static" },
    { role: "system", content: "today's date" },
    { role: "user", content: "one" },
    { role: "assistant", content: "a" },
    { role: "user", content: "two" },
    { role: "assistant", content: "b" },
    { role: "user", content: "three" },
  ]);
  const tools = [{ name: "t", description: "d", input_schema: {} }];
  const out = addCacheBreakpoints(conv.systemParts, conv.messages, tools);
  assert.deepEqual(out.system, [{ type: "text", text: "static", cache_control: { type: "ephemeral" } }, { type: "text", text: "today's date" }]);
  const marks = out.messages.map((m) => m.content.some((b) => b.cache_control !== undefined));
  assert.deepEqual(marks, [false, false, true, false, true]);
  assert.equal(JSON.stringify(out).split("cache_control").length - 1, 4);
  // The inputs are not changed.
  assert.equal(JSON.stringify(conv).includes("cache_control"), false);
  assert.equal("cache_control" in tools[0]!, false);
});

test("invalid tool JSON is kept, not thrown", () => {
  assert.deepEqual(parseToolArguments(""), {});
  assert.deepEqual(parseToolArguments('{"a":1}'), { a: 1 });
  assert.deepEqual(parseToolArguments("{oops"), { _invalidJson: "{oops" });
});

test("a tool call without an id gets a unique 9-character one", async () => {
  const { newToolCallId } = await import("./openai-compatible.js");
  const a = newToolCallId();
  assert.match(a, /^[a-zA-Z0-9]{9}$/);
  assert.notEqual(a, newToolCallId());
});

test("a cloud server's cache hit carries its 5-minute TTL; a local engine's cache has none (r-20261203-34)", async () => {
  const srv = await sseServer([
    { choices: [{ delta: { content: "ok" } }] },
    { choices: [], usage: { prompt_tokens: 2000, completion_tokens: 2, prompt_tokens_details: { cached_tokens: 1800 } } },
    "[DONE]",
  ]);
  try {
    const tools = [{ name: "b", description: "d", inputSchema: {} }, { name: "a", description: "d", inputSchema: {} }];
    const cloud = new OpenAICompatibleProvider({ id: "t", type: "openai-compatible", baseUrl: `${srv.url}/v1`, location: "cloud" });
    const out = await cloud.chatWithTools({ providerModelId: "m", messages: history, tools });
    assert.equal(out.usage?.cacheTtlMs, 5 * 60_000);
    const sent = srv.body() as { tools: Array<{ function: { name: string } }> };
    assert.deepEqual(sent.tools.map((t) => t.function.name), ["a", "b"], "tools go out sorted (r-20261203-32)");
    const local = new OpenAICompatibleProvider({ id: "t", type: "openai-compatible", baseUrl: `${srv.url}/v1` });
    assert.equal((await local.chatWithTools({ providerModelId: "m", messages: history, tools })).usage?.cacheTtlMs, undefined);
  } finally {
    srv.close();
  }
});
