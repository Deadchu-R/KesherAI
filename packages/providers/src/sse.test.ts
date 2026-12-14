import { test } from "node:test";
import assert from "node:assert/strict";
import { fetchOk, readSSE, type HttpError } from "./sse.js";

test("fetchOk retains a long error body only in memory alongside quota headers", async (t) => {
  const body = JSON.stringify({ message: "x".repeat(500), status: "RESOURCE_EXHAUSTED" });
  t.mock.method(globalThis, "fetch", async () => new Response(body, { status: 429, headers: { "Retry-After": "17", "X-RateLimit-Remaining": "0" } }));
  await assert.rejects(fetchOk("mock", {}), (error: HttpError) => {
    assert.equal(error.status, 429);
    assert.deepEqual(error.rateHeaders, { "retry-after": "17", "x-ratelimit-remaining": "0" });
    assert.equal(error.body, body);
    assert.ok(!JSON.stringify(error).includes("RESOURCE_EXHAUSTED"));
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
