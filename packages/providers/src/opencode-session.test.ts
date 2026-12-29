import { test } from "node:test";
import assert from "node:assert/strict";
import { OpenAICompatibleProvider, conversationKey } from "./openai-compatible.js";

test("conversationKey is stable per conversation and differs between conversations", () => {
  const a = [{ role: "system", content: "rules" }, { role: "user", content: "fix the bug" }];
  assert.equal(conversationKey(a), conversationKey([...a, { role: "assistant", content: "done" }]));
  assert.notEqual(conversationKey(a), conversationKey([a[0]!, { role: "user", content: "another task" }]));
  assert.match(conversationKey(a), /^kesher-[0-9a-f]{16}$/);
});

test("OpenCode endpoints get x-opencode-session and a KesherAI user agent; others do not", async () => {
  const seen: Array<Record<string, string>> = [];
  const real = globalThis.fetch;
  globalThis.fetch = (async (_u: unknown, init?: { headers?: Record<string, string> }) => {
    if (String(_u).endsWith("/models")) return new Response("", { status: 404 });
    seen.push({ ...(init?.headers ?? {}) });
    return new Response(JSON.stringify({ choices: [{ message: { content: "ok" }, finish_reason: "stop" }] }), { status: 200, headers: { "content-type": "application/json" } });
  }) as typeof fetch;
  try {
    for (const baseUrl of ["https://opencode.ai/zen/go/v1", "https://api.openai.com/v1"]) {
      const p = new OpenAICompatibleProvider({ id: "x", type: "openai-compatible", baseUrl, apiKey: "k" });
      await p.chatWithTools({ providerModelId: "m", messages: [{ role: "user", content: "hi" }], tools: [] } as never).catch(() => undefined);
    }
  } finally {
    globalThis.fetch = real;
  }
  assert.match(seen[0]?.["x-opencode-session"] ?? "", /^kesher-/);
  assert.equal(seen[0]?.["user-agent"], "KesherAI/1.0");
  assert.equal(seen[1]?.["x-opencode-session"], undefined);
});

test("OpenRouter endpoints name the app (HTTP-Referer, X-Title); a connection's own headers win; others get neither", async () => {
  const seen: Array<Record<string, string>> = [];
  const real = globalThis.fetch;
  globalThis.fetch = (async (_u: unknown, init?: { headers?: Record<string, string> }) => {
    if (String(_u).endsWith("/models")) return new Response("", { status: 404 });
    seen.push({ ...(init?.headers ?? {}) });
    return new Response(JSON.stringify({ choices: [{ message: { content: "ok" }, finish_reason: "stop" }] }), { status: 200, headers: { "content-type": "application/json" } });
  }) as typeof fetch;
  try {
    const cfgs = [
      { baseUrl: "https://openrouter.ai/api/v1" },
      { baseUrl: "https://openrouter.ai/api/v1", options: { headers: { "X-Title": "Mine", "x-title": "Mine" } } },
      { baseUrl: "https://api.openai.com/v1" },
    ];
    for (const c of cfgs) {
      const p = new OpenAICompatibleProvider({ id: "x", type: "openai-compatible", apiKey: "k", ...c });
      await p.chatWithTools({ providerModelId: "m", messages: [{ role: "user", content: "hi" }], tools: [] } as never).catch(() => undefined);
    }
  } finally {
    globalThis.fetch = real;
  }
  assert.equal(seen[0]?.["x-title"], "KesherAI");
  assert.match(seen[0]?.["http-referer"] ?? "", /^https:\/\/github\.com\//);
  assert.equal(seen[0]?.["x-opencode-session"], undefined);
  assert.equal(seen[1]?.["x-title"], "Mine");
  assert.equal(seen[2]?.["x-title"], undefined);
});

test("the key's Authorization header wins over an empty one in the connection's headers (GhostCLI 401)", async () => {
  const seen: Array<Record<string, string>> = [];
  const real = globalThis.fetch;
  globalThis.fetch = (async (_u: unknown, init?: { headers?: Record<string, string> }) => {
    if (String(_u).endsWith("/models")) return new Response("", { status: 404 });
    seen.push({ ...(init?.headers ?? {}) });
    return new Response(JSON.stringify({ choices: [{ message: { content: "ok" }, finish_reason: "stop" }] }), { status: 200, headers: { "content-type": "application/json" } });
  }) as typeof fetch;
  try {
    const p = new OpenAICompatibleProvider({ id: "ghostcli", type: "openai-compatible", baseUrl: "https://ghostcli.cloud/v1", apiKey: " test-key\n", options: { headers: { Authorization: "" } } });
    await p.chatWithTools({ providerModelId: "m", messages: [{ role: "user", content: "hi" }], tools: [] } as never).catch(() => undefined);
  } finally {
    globalThis.fetch = real;
  }
  const auth = Object.entries(seen[0] ?? {}).filter(([k]) => k.toLowerCase() === "authorization");
  assert.deepEqual(auth, [["authorization", "Bearer test-key"]]);
});

test("a server that refuses reasoning_effort gets the same request without it", async () => {
  const bodies: Array<Record<string, unknown>> = [];
  const real = globalThis.fetch;
  globalThis.fetch = (async (_u: unknown, init?: { body?: string }) => {
    if (String(_u).endsWith("/models")) return new Response("", { status: 404 });
    const body = JSON.parse(init?.body ?? "{}") as Record<string, unknown>;
    bodies.push(body);
    if ("reasoning_effort" in body) return new Response('{"error":{"message":"Unknown parameter: reasoning_effort"}}', { status: 400 });
    return new Response('data: {"choices":[{"delta":{"content":"ok"},"finish_reason":"stop"}]}\n\ndata: [DONE]\n\n', { status: 200, headers: { "content-type": "text/event-stream" } });
  }) as typeof fetch;
  try {
    const p = new OpenAICompatibleProvider({ id: "relay", type: "openai-compatible", baseUrl: "https://relay.example/v1", apiKey: "k" });
    const r = await p.chatWithTools({ providerModelId: "m", messages: [{ role: "user", content: "hi" }], tools: [], thinking: "low" } as never);
    assert.equal(r.text, "ok");
  } finally {
    globalThis.fetch = real;
  }
  assert.deepEqual(bodies.map((b) => b.reasoning_effort), ["low", undefined]);
});
