import { test } from "node:test";
import assert from "node:assert/strict";
import { batchCustomId, errorWords, type BatchFetch } from "./batch.js";
import { anthropicBatch, parseAnthropicResults } from "./batch-anthropic.js";
import { geminiBatch, parseGeminiBatch } from "./batch-gemini.js";

const KEY = "sk-test-SECRET-123";

/** A fake fetch: answers by URL, records each call. */
function fake(answers: Array<{ match: RegExp; status?: number; body: string }>): { f: BatchFetch; calls: Array<{ url: string; method: string; headers: Record<string, string>; body?: string }> } {
  const calls: Array<{ url: string; method: string; headers: Record<string, string>; body?: string }> = [];
  const f: BatchFetch = async (url, init) => {
    calls.push({ url, method: init.method, headers: init.headers, ...(init.body ? { body: init.body } : {}) });
    const a = answers.find((x) => x.match.test(url));
    if (!a) return { ok: false, status: 404, text: async () => "not found" };
    const status = a.status ?? 200;
    return { ok: status < 400, status, text: async () => a.body };
  };
  return { f, calls };
}

test("batch: custom ids keep task ids and make others safe", () => {
  assert.equal(batchCustomId("r-20261205-236"), "r-20261205-236");
  assert.equal(batchCustomId("a b/c"), "a_b_c");
  assert.equal(batchCustomId("x".repeat(80)).length, 64);
});

test("batch: error words come from the JSON error, cut short", () => {
  assert.equal(errorWords(JSON.stringify({ error: { message: "over quota" } })), "over quota");
  assert.equal(errorWords("plain\n text"), "plain text");
});

test("anthropic batch: submit sends the requests with the key in a header and returns the id", async () => {
  const { f, calls } = fake([{ match: /\/messages\/batches$/, body: JSON.stringify({ id: "msgbatch_1", processing_status: "in_progress" }) }]);
  const b = anthropicBatch({ key: () => KEY, fetch: f });
  const id = await b.submit([{ id: "r-1", model: "claude-x", prompt: "Q1" }, { id: "r-2", model: "claude-x", prompt: "Q2", system: "S" }]);
  assert.equal(id, "msgbatch_1");
  assert.equal(calls[0]!.method, "POST");
  assert.equal(calls[0]!.headers["x-api-key"], KEY);
  assert.ok(!calls[0]!.url.includes(KEY));
  const body = JSON.parse(calls[0]!.body!) as { requests: Array<{ custom_id: string; params: { model: string; system?: string; messages: unknown[] } }> };
  assert.deepEqual(body.requests.map((r) => r.custom_id), ["r-1", "r-2"]);
  assert.equal(body.requests[1]!.params.system, "S");
});

test("anthropic batch: poll is running until ended, then reads the JSONL results", async () => {
  const lines = [
    JSON.stringify({ custom_id: "r-1", result: { type: "succeeded", message: { content: [{ type: "text", text: "Answer 1" }], usage: { input_tokens: 10, output_tokens: 20 } } } }),
    JSON.stringify({ custom_id: "r-2", result: { type: "errored", error: { type: "error", error: { type: "invalid_request_error", message: "too long" } } } }),
    "not json",
    JSON.stringify({ custom_id: "r-3", result: { type: "expired" } }),
  ].join("\n");
  const running = fake([{ match: /batches\/b1$/, body: JSON.stringify({ processing_status: "in_progress" }) }]);
  assert.deepEqual(await anthropicBatch({ key: () => KEY, fetch: running.f }).poll("b1"), { state: "running" });
  const ended = fake([
    { match: /batches\/b1$/, body: JSON.stringify({ processing_status: "ended", results_url: "https://api.anthropic.com/v1/messages/batches/b1/results" }) },
    { match: /results$/, body: lines },
  ]);
  const p = await anthropicBatch({ key: () => KEY, fetch: ended.f }).poll("b1");
  assert.equal(p.state, "ended");
  assert.deepEqual(p.results, [
    { id: "r-1", ok: true, text: "Answer 1", inputTokens: 10, outputTokens: 20 },
    { id: "r-2", ok: false, error: "too long" },
    { id: "r-3", ok: false, error: "Anthropic batch: expired" },
  ]);
  assert.equal(ended.calls[1]!.headers["x-api-key"], KEY);
});

test("anthropic batch: no key fails before any request; an HTTP error never shows the key", async () => {
  const { f, calls } = fake([{ match: /./, status: 401, body: JSON.stringify({ error: { message: "invalid x-api-key" } }) }]);
  await assert.rejects(anthropicBatch({ key: () => undefined, fetch: f }).submit([{ id: "a", model: "m", prompt: "p" }]), /no API key/);
  assert.equal(calls.length, 0);
  await assert.rejects(anthropicBatch({ key: () => KEY, fetch: f }).cancel("b1"), (e: Error) => /401/.test(e.message) && !e.message.includes(KEY));
  assert.match(calls[0]!.url, /batches\/b1\/cancel$/);
});

test("anthropic batch: results parse skips lines without an id", () => {
  assert.deepEqual(parseAnthropicResults('{"result":{}}\n\n'), []);
});

test("gemini batch: submit posts one model's requests with keys and returns the batch name", async () => {
  const { f, calls } = fake([{ match: /:batchGenerateContent$/, body: JSON.stringify({ name: "batches/abc", metadata: { state: "BATCH_STATE_PENDING" } }) }]);
  const b = geminiBatch({ key: () => KEY, fetch: f });
  assert.equal(await b.submit([{ id: "r-1", model: "models/gemini-x", prompt: "Q" }]), "batches/abc");
  assert.match(calls[0]!.url, /\/models\/gemini-x:batchGenerateContent$/);
  assert.equal(calls[0]!.headers["x-goog-api-key"], KEY);
  assert.ok(!calls[0]!.url.includes(KEY));
  const body = JSON.parse(calls[0]!.body!) as { batch: { input_config: { requests: { requests: Array<{ metadata: { key: string } }> } } } };
  assert.equal(body.batch.input_config.requests.requests[0]!.metadata.key, "r-1");
  await assert.rejects(b.submit([{ id: "a", model: "m1", prompt: "p" }, { id: "b", model: "m2", prompt: "p" }]), /one model/);
});

test("gemini batch: poll reads running, failed and the inline results", async () => {
  assert.deepEqual(parseGeminiBatch({ name: "batches/abc", metadata: { state: "BATCH_STATE_RUNNING" } }), { state: "running" });
  assert.deepEqual(parseGeminiBatch({ metadata: { state: "BATCH_STATE_FAILED" }, error: { message: "billing required" } }), { state: "failed", error: "billing required" });
  const done = {
    done: true,
    metadata: { state: "BATCH_STATE_SUCCEEDED" },
    response: {
      inlinedResponses: {
        inlinedResponses: [
          { metadata: { key: "r-1" }, response: { candidates: [{ content: { parts: [{ text: "Hi " }, { text: "there" }] } }], usageMetadata: { promptTokenCount: 5, candidatesTokenCount: 7 } } },
          { error: { message: "blocked" } },
          { response: { candidates: [{ finishReason: "SAFETY" }] } },
        ],
      },
    },
  };
  const { f } = fake([{ match: /batches\/abc$/, body: JSON.stringify(done) }]);
  const p = await geminiBatch({ key: () => KEY, fetch: f }).poll("batches/abc");
  assert.deepEqual(p, {
    state: "ended",
    results: [
      { id: "r-1", ok: true, text: "Hi there", inputTokens: 5, outputTokens: 7 },
      { id: "#1", ok: false, error: "blocked" },
      { id: "#2", ok: false, error: "Gemini batch: no text in the answer (SAFETY)." },
    ],
  });
  assert.equal(parseGeminiBatch({ metadata: { state: "BATCH_STATE_SUCCEEDED" } }).state, "failed");
});

test("gemini batch: cancel posts to the batch name; a bad name is refused", async () => {
  const { f, calls } = fake([{ match: /:cancel$/, body: "{}" }]);
  const b = geminiBatch({ key: () => KEY, fetch: f });
  await b.cancel("batches/abc");
  assert.match(calls[0]!.url, /\/batches\/abc:cancel$/);
  await assert.rejects(b.poll("../etc"), /not a batch name/);
});
