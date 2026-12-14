import { test } from "node:test";
import assert from "node:assert/strict";
import { fetchOk, readSSE, type HttpError } from "./sse.js";

test("fetchOk keeps the full response and quota headers behind its display preview", async (t) => {
  const body = "x".repeat(400) + "RESOURCE_EXHAUSTED";
  t.mock.method(globalThis, "fetch", async () => new Response(body, {
    status: 429, headers: { "Retry-After": "15", "X-RateLimit-Remaining": "0" },
  }));
  await assert.rejects(fetchOk("https://example.invalid"), (error: HttpError) => {
    assert.equal(error.status, 429);
    assert.equal(error.body, body);
    assert.equal(error.rateHeaders["retry-after"], "15");
    assert.equal(error.rateHeaders["x-ratelimit-remaining"], "0");
    return true;
  });
});

function streamOf(...chunks: string[]): ReadableStream<Uint8Array> {
  const enc = new TextEncoder();
  return new ReadableStream({
    start(controller) {
      for (const c of chunks) controller.enqueue(enc.encode(c));
      controller.close();
    },
  });
}

test("readSSE yields data payloads across chunk boundaries", async () => {
  const out: string[] = [];
  for await (const d of readSSE(streamOf("data: {\"a\":", "1}\n\n: comment\n", "data: [DONE]\n\n"))) out.push(d);
  assert.deepEqual(out, ['{"a":1}', "[DONE]"]);
});

test("readSSE joins multi-line data and handles CRLF", async () => {
  const out: string[] = [];
  for await (const d of readSSE(streamOf("event: x\r\ndata: one\r\ndata: two\r\n\r\n"))) out.push(d);
  assert.deepEqual(out, ["one\ntwo"]);
});
