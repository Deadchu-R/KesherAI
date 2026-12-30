import { test } from "node:test";
import assert from "node:assert/strict";
import { createServer } from "node:http";
import { OpenAICompatibleProvider } from "./openai-compatible.js";
import { answerLimit, fallbackLimits, statedLimits, withoutLimit } from "./output-limits.js";

test("limits: read from the list, kept within the context, table only for known models", () => {
  assert.deepEqual(statedLimits({ context_window: 256000, max_output_tokens: 128000 }), { output: 128000, context: 256000 });
  assert.deepEqual(statedLimits({ context_length: 1000, top_provider: { max_completion_tokens: 50 } }), { output: 50, context: 1000 });
  assert.equal(answerLimit({ output: 128000, context: 256000 }, 500_000), 256000 - 200_000 - 2048);
  assert.equal(answerLimit({ output: 128000, context: 256000 }, 100), 128000);
  assert.equal(answerLimit({ context: 256000 }, 100), undefined);
  assert.equal(answerLimit({ output: 9000, context: 10_000 }, 100_000), undefined);
  assert.equal(fallbackLimits("openai/gpt-4o-mini").output, 16384);
  assert.deepEqual(fallbackLimits("unknown-model"), {});
  assert.equal(fallbackLimits("claude-opus-5-6").output, 128_000);
  assert.equal(fallbackLimits("anthropic/claude-sonnet-4-6").output, 32_000);
  assert.deepEqual(JSON.parse(withoutLimit(400, "Use 'max_completion_tokens' instead of max_tokens", '{"max_tokens":5}')!), { max_completion_tokens: 5 });
  assert.deepEqual(JSON.parse(withoutLimit(400, "max_tokens is too large", '{"a":1,"max_tokens":5}')!), { a: 1 });
  assert.equal(withoutLimit(500, "max_tokens", '{"max_tokens":5}'), undefined);
});

test("a cloud service gets the listed limit, one retry with less thinking, and a retry without a refused limit", async () => {
  const bodies: Array<Record<string, unknown>> = [];
  let mode: "think" | "refuse" = "think";
  let listFails = false;
  const server = createServer((req, res) => {
    let raw = "";
    req.on("data", (c) => (raw += c));
    req.on("end", () => {
      if (req.url?.endsWith("/models")) {
        res.writeHead(listFails ? 500 : 200);
        return res.end(JSON.stringify({ data: [{ id: "opus", max_output_tokens: 128000, context_window: 256000 }] }));
      }
      const body = JSON.parse(raw) as Record<string, unknown>;
      bodies.push(body);
      if (mode === "refuse" && body.max_tokens !== undefined) {
        res.writeHead(400);
        return res.end('{"error":{"message":"max_tokens is too large"}}');
      }
      const delta = body.reasoning_effort === "low" || mode === "refuse" ? { content: "ok" } : { reasoning_content: "hmm" };
      res.writeHead(200, { "content-type": "text/event-stream" });
      res.end(`data: ${JSON.stringify({ choices: [{ delta, finish_reason: "content" in delta ? "stop" : "length" }] })}\n\ndata: [DONE]\n\n`);
    });
  });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  try {
    const baseUrl = `http://127.0.0.1:${(server.address() as { port: number }).port}/v1`;
    const p = new OpenAICompatibleProvider({ id: "svc", type: "openai-compatible", baseUrl, location: "cloud" });
    const turn = { providerModelId: "opus", messages: [{ role: "user" as const, content: "hi" }], tools: [] };
    assert.equal((await p.chatWithTools(turn)).text, "ok");
    assert.deepEqual(bodies.map((b) => [b.max_tokens, b.reasoning_effort]), [[128000, undefined], [128000, "low"]]);
    // A list that cannot be read keeps the last known limit.
    listFails = true;
    await assert.rejects(p.listModels());
    assert.equal(await p.answerLimitFor(turn), 128000);
    bodies.length = 0;
    mode = "refuse";
    assert.equal((await p.chatWithTools(turn)).text, "ok");
    assert.deepEqual(bodies.map((b) => b.max_tokens), [128000, undefined]);
    const own = new OpenAICompatibleProvider({ id: "own", type: "openai-compatible", baseUrl, location: "cloud", options: { maxTokens: 700 } });
    assert.equal(await own.answerLimitFor(turn), 700);
  } finally {
    server.close();
  }
});

test("the user's own limit is cut to what the service states, and the setting recommends that maximum", async () => {
  const server = createServer((_req, res) => res.end(JSON.stringify({ data: [{ id: "m", max_output_tokens: 1000, context_window: 100_000 }] })));
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  try {
    const p = new OpenAICompatibleProvider({ id: "s", type: "openai-compatible", baseUrl: `http://127.0.0.1:${(server.address() as { port: number }).port}/v1`, location: "cloud", options: { maxTokens: 5000 } });
    assert.deepEqual(await p.limitSetting(), { own: 5000, published: 1000, known: 1000 });
    assert.equal(await p.answerLimitFor({ providerModelId: "m", messages: [] }), 1000);
  } finally {
    server.close();
  }
});

test("a provider knows a model's window from the table when its list states none", async () => {
  const { OpenAICompatibleProvider } = await import("./openai-compatible.js");
  const p = new OpenAICompatibleProvider({ id: "x", name: "x", baseUrl: "https://example.invalid/v1", location: "cloud" } as never);
  assert.equal(p.contextWindow("claude-opus-5-6"), 256_000);
  assert.equal(p.contextWindow("made-up"), undefined);
});
