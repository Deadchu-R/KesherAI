import { test } from "node:test";
import assert from "node:assert/strict";
import { observeStreams, OpenAICompatibleProvider } from "@kesher/providers";
import { cleanProviderQuotas, type ProviderQuota } from "@kesher/shared";
import { ProviderMetrics } from "./provider-telemetry.js";

const hour = 3_600_000;
const now = Date.UTC(2026, 11, 14, 6);
const go: ProviderQuota = { id: "opencode", name: "Go", group: "tasks", kind: "opencode", state: "ok", bars: [] };

test("stream attempts reach the hub reader, including HTTP failures", async (t) => {
  const metrics = new ProviderMetrics();
  t.after(observeStreams((s) => metrics.record(s, now)));
  const provider = new OpenAICompatibleProvider({ id: "opencode-go", type: "openai-compatible", baseUrl: "https://example.invalid" });
  const request = { providerModelId: "m", messages: [], tools: [] };
  let status = 200;
  const chunk = { choices: [{ delta: { content: "ok" } }], usage: { prompt_tokens: 4, completion_tokens: 1, prompt_tokens_details: { cached_tokens: 2 } } };
  t.mock.method(globalThis, "fetch", async () => new Response(`data: ${JSON.stringify(chunk)}\n\ndata: [DONE]\n\n`, { status }));
  await provider.chatWithTools(request);
  for (status of [429, 503]) await assert.rejects(provider.chatWithTools(request));
  const result = cleanProviderQuotas(metrics.annotate([go], [], now))[0]?.telemetry;
  assert.equal(result?.cacheHitRatio, 0.5);
  assert.equal(result?.error429, 1);
  assert.equal(result?.error5xx, 1);
  assert.ok(result?.effectiveTps);
  assert.equal(typeof result.ttftP50Ms, "number");
});

test("nearest-rank TTFT, weighted throughput and cache share expire after an hour", () => {
  const metrics = new ProviderMetrics();
  for (let i = 1; i <= 20; i++) {
    metrics.record({ id: "zai", first: i, elapsed: 100 * i, usage: { outputTokens: 21, inputTokens: i, cachedTokens: 1 } }, now);
  }
  const result = metrics.annotate([go], [], now);
  assert.equal(result[0]?.telemetry, undefined);
  assert.deepEqual(result[1]?.telemetry, { ttftP50Ms: 10, ttftP95Ms: 19, effectiveTps: 20, cacheHitRatio: 20 / 210, error429: 0, error5xx: 0, zaiPeakMultiplier: 2, at: now });
  assert.deepEqual(metrics.annotate([go], [], now + hour), [go]);
  assert.equal(metrics.annotate(result, [], now + 4 * hour)[1]?.telemetry?.zaiPeakMultiplier, 1);
});

test("OpenCode pacing uses rolling task starts, excludes boundaries and respects unlimited caps", () => {
  const tasks = [1, 5, 168].map((age) => ({ runBy: "opencode" as const, startedAt: now - age * hour }));
  const metrics = new ProviderMetrics();
  const rows = metrics.annotate([{ ...go, bars: [{ label: "day", limit: 24, used: 2 }] }], tasks, now);
  const q = cleanProviderQuotas(rows)[0]!;
  assert.equal(q.bars[1]?.left, 0.8);
  assert.equal(q.bars[1]?.outAt, now + 20 * hour);
  assert.equal(q.bars[2]?.left, 1 - 2 / 168);
  assert.equal(q.telemetry?.opencodeWeeklyPace, 1 - q.bars[2]!.left!);
  assert.deepEqual(metrics.annotate([go], tasks, now), [go]);
});
