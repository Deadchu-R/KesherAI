import assert from "node:assert/strict";
import test, { mock } from "node:test";
import { addCacheBreakpoints, AnthropicProvider, onUsageTelemetry, type UsageTelemetry } from "./anthropic.js";

/** A stream whose answer wrote 4000 tokens to the prompt cache. */
const SSE = [
  'event: message_start\ndata: {"type":"message_start","message":{"usage":{"input_tokens":10,"cache_creation_input_tokens":4000}}}',
  'event: content_block_delta\ndata: {"type":"content_block_delta","index":0,"delta":{"type":"text_delta","text":"ok"}}',
  "event: message_stop\ndata: {}",
  "",
].join("\n\n");

/** Fakes fetch: streamed calls get {@link SSE}, the pre-warm gets a cache read. */
function fakeFetch(): { bodies: Array<Record<string, unknown>>; restore: () => void } {
  const real = globalThis.fetch;
  const bodies: Array<Record<string, unknown>> = [];
  globalThis.fetch = (async (_u: string | URL | Request, init?: RequestInit) => {
    const body = JSON.parse(String(init?.body ?? "{}")) as Record<string, unknown>;
    bodies.push(body);
    if (body.max_tokens === 0) return new Response(JSON.stringify({ content: [], stop_reason: "max_tokens", usage: { input_tokens: 3, output_tokens: 0, cache_read_input_tokens: 4000 } }), { status: 200 });
    return new Response(SSE, { status: 200, headers: { "content-type": "text/event-stream" } });
  }) as typeof fetch;
  return { bodies, restore: () => void (globalThis.fetch = real) };
}

const ask = { providerModelId: "claude-x", messages: [{ role: "system" as const, content: "rules" }, { role: "user" as const, content: "hi" }], tools: [], slotKind: "main" as const };

test("after a cached answer the prefix is kept alive with a max_tokens:0 call 4 minutes later, and measured", async () => {
  mock.timers.enable({ apis: ["setTimeout", "Date"], now: 0 });
  const f = fakeFetch();
  const seen: UsageTelemetry[] = [];
  onUsageTelemetry((e) => seen.push(e));
  try {
    const p = new AnthropicProvider({ id: "anthropic", type: "anthropic", apiKey: "k", baseUrl: "https://api.example/v1" });
    await p.chatWithTools(ask);
    assert.equal(f.bodies.length, 1);
    mock.timers.tick(4 * 60_000);
    await new Promise((r) => setImmediate(r));
    await new Promise((r) => setImmediate(r));
    assert.equal(f.bodies.length, 2, "the keep-alive ran");
    const pre = f.bodies[1]!;
    assert.equal(pre.max_tokens, 0);
    assert.equal(pre.stream, undefined, "a max_tokens:0 call must not stream");
    // The same prefix as the real call: system and messages are identical.
    assert.deepEqual(pre.system, f.bodies[0]!.system);
    assert.deepEqual(pre.messages, f.bodies[0]!.messages);
    const k = seen.find((e) => e.surface === "cache-keep-alive");
    assert.ok(k, "the keep-alive was measured");
    assert.equal(k.tokens, 4000);
    assert.equal(k.usage.action, "keep-alive");
    assert.equal(k.usage.mode, "5m");
  } finally {
    onUsageTelemetry(undefined);
    f.restore();
    mock.timers.reset();
  }
});

test("with the prompt cache off nothing changes: no breakpoints and no keep-alive", async () => {
  mock.timers.enable({ apis: ["setTimeout", "Date"], now: 0 });
  const f = fakeFetch();
  try {
    const p = new AnthropicProvider({ id: "anthropic", type: "anthropic", apiKey: "k", baseUrl: "https://api.example/v1", options: { promptCache: false } });
    await p.chatWithTools(ask);
    mock.timers.tick(60 * 60_000);
    await new Promise((r) => setImmediate(r));
    assert.equal(f.bodies.length, 1);
    assert.equal(JSON.stringify(f.bodies[0]).includes("cache_control"), false);
  } finally {
    f.restore();
    mock.timers.reset();
  }
});

test("breakpoints carry ttl 1h only in the 1h mode", () => {
  const msgs = [{ role: "user" as const, content: [{ type: "text" as const, text: "hi" }] }];
  const tools = [{ name: "t", description: "", input_schema: {} }];
  const five = addCacheBreakpoints(["sys"], msgs, tools);
  assert.deepEqual(five.system[0]!.cache_control, { type: "ephemeral" });
  const hour = addCacheBreakpoints(["sys"], msgs, tools, "1h");
  assert.deepEqual(hour.system[0]!.cache_control, { type: "ephemeral", ttl: "1h" });
  assert.deepEqual(hour.tools[0]!.cache_control, { type: "ephemeral", ttl: "1h" });
  assert.deepEqual(hour.messages[0]!.content[0]!.cache_control, { type: "ephemeral", ttl: "1h" });
});
