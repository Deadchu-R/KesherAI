import assert from "node:assert/strict";
import test from "node:test";
import { AnthropicProvider, onUsageTelemetry, type UsageTelemetry } from "./anthropic.js";
import { cooldownFrom, DEFAULT_COOLDOWN_MS, isQuotaError, MAX_COOLDOWN_MS, ModelSwitchGuard } from "./model-switch.js";

test("isQuotaError: 429 and usage-limit texts, not auth or overload", () => {
  assert.equal(isQuotaError(429, ""), true);
  assert.equal(isQuotaError(400, "Your credit balance is too low"), true);
  assert.equal(isQuotaError(401, "usage limit"), false);
  assert.equal(isQuotaError(529, "Overloaded"), false);
});

test("cooldownFrom reads retry-after, with a default and a ceiling", () => {
  assert.equal(cooldownFrom({ "retry-after": "30" }), 30_000);
  assert.equal(cooldownFrom({}), DEFAULT_COOLDOWN_MS);
  assert.equal(cooldownFrom({ "retry-after": "999999" }), MAX_COOLDOWN_MS);
  assert.equal(cooldownFrom({ "retry-after": "abc" }), DEFAULT_COOLDOWN_MS);
});

test("the guard moves to the next free model and comes back after the cool-down", () => {
  let now = 0;
  const g = new ModelSwitchGuard(["sonnet", "haiku"], () => now);
  assert.equal(g.pick("opus"), "opus");
  g.block("opus", 60_000);
  assert.equal(g.pick("opus"), "sonnet");
  g.block("sonnet", 60_000);
  assert.equal(g.pick("opus"), "haiku");
  assert.equal(g.pick("opus", ["haiku"]), undefined, "all cooling or tried");
  now = 60_000;
  assert.equal(g.pick("opus"), "opus", "back at the next turn");
  assert.deepEqual(g.describe("opus", "haiku", false), { from: "opus", to: "haiku", reason: "cooldown" });
  assert.equal(g.describe("opus", "opus", false), undefined);
});

const SSE = ['event: message_start\ndata: {"type":"message_start","message":{"usage":{"input_tokens":10}}}', "event: message_stop\ndata: {}", ""].join("\n\n");
const ask = { providerModelId: "opus", messages: [{ role: "user" as const, content: "hi" }], tools: [], slotKind: "main" as const };

test("a 429 moves the call once to the fallback model and logs a model-switch row; later calls skip the cooling model", async () => {
  const real = globalThis.fetch;
  const models: string[] = [];
  globalThis.fetch = (async (_u: string | URL | Request, init?: RequestInit) => {
    const body = JSON.parse(String(init?.body ?? "{}")) as { model: string };
    models.push(body.model);
    if (body.model === "opus") return new Response("limit", { status: 429, headers: { "retry-after": "120" } });
    return new Response(SSE, { status: 200 });
  }) as typeof fetch;
  const seen: UsageTelemetry[] = [];
  onUsageTelemetry((e) => seen.push(e));
  try {
    const p = new AnthropicProvider({ id: "a", type: "anthropic", apiKey: "k", baseUrl: "https://api.example/v1", options: { promptCache: false, fallbackModels: "sonnet, haiku" } });
    await p.chatWithTools(ask);
    assert.deepEqual(models, ["opus", "sonnet"]);
    const sw = seen.filter((e) => e.surface === "model-switch");
    assert.equal(sw.length, 1);
    assert.equal(sw[0]!.usage.reason, "limit");
    await p.chatWithTools(ask);
    assert.deepEqual(models, ["opus", "sonnet", "sonnet"], "opus is not asked while it cools down");
    assert.equal(seen.filter((e) => e.surface === "model-switch")[1]!.usage.reason, "cooldown");
  } finally {
    onUsageTelemetry(undefined);
    globalThis.fetch = real;
  }
});

test("without fallback models a 429 still throws", async () => {
  const real = globalThis.fetch;
  globalThis.fetch = (async () => new Response("limit", { status: 429 })) as typeof fetch;
  try {
    const p = new AnthropicProvider({ id: "a", type: "anthropic", apiKey: "k", baseUrl: "https://api.example/v1", options: { promptCache: false } });
    await assert.rejects(p.chatWithTools(ask), /429/);
  } finally {
    globalThis.fetch = real;
  }
});
