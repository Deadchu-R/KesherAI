import { test } from "node:test";
import assert from "node:assert/strict";
import { readChatStream } from "./cpu-stream.js";

/** A response body made of these text chunks (cut anywhere, as a socket may). */
function body(chunks: string[]): ReadableStream<Uint8Array> {
  const enc = new TextEncoder();
  return new ReadableStream({
    start(c) {
      for (const s of chunks) c.enqueue(enc.encode(s));
      c.close();
    },
  });
}

test("readChatStream joins the deltas, reports each growth, and reads usage and speed from the last event", async () => {
  const seen: string[] = [];
  const r = await readChatStream(
    body([
      'data: {"choices":[{"delta":{"role":"assistant"}}]}\n\n',
      'data: {"choices":[{"delta":{"content":"{\\"reply\\":\\"Hel"}}]}\n',
      '\ndata: {"choices":[{"delta":{"content":"lo\\"}"}}]}\n\n',
      "data: not json\n\n",
      'data: {"choices":[],"usage":{"completion_tokens":7},"timings":{"predicted_per_second":21.5}}\n\n',
      "data: [DONE]\n\n",
    ]),
    (s) => seen.push(s),
  );
  assert.deepEqual(seen, ['{"reply":"Hel', '{"reply":"Hello"}']);
  assert.deepEqual(r, { text: '{"reply":"Hello"}', tokens: 7, perSecond: 21.5 });
});

test("readChatStream keeps going when the listener throws", async () => {
  const r = await readChatStream(body(['data: {"choices":[{"delta":{"content":"a"}}]}\n\n', 'data: {"choices":[{"delta":{"content":"b"}}]}\n\n']), () => {
    throw new Error("listener");
  });
  assert.equal(r.text, "ab");
  assert.equal(r.tokens, 0);
});

test("readChatStream stops at the next event once the asker went away, and cancels the body", async () => {
  const page = new AbortController();
  let cancelled = false;
  const enc = new TextEncoder();
  const chunks = ['data: {"choices":[{"delta":{"content":"a"}}]}\n\n', 'data: {"choices":[{"delta":{"content":"b"}}]}\n\n', 'data: {"choices":[{"delta":{"content":"c"}}]}\n\n'];
  const stream = new ReadableStream<Uint8Array>({
    pull(c) {
      const next = chunks.shift();
      if (next) c.enqueue(enc.encode(next));
      else c.close();
    },
    cancel() {
      cancelled = true;
    },
  });
  const seen: string[] = [];
  await assert.rejects(readChatStream(stream, (s) => {
    seen.push(s);
    page.abort();
  }, page.signal), { name: "AbortError" });
  assert.deepEqual(seen, ["a"], "no text after the close");
  assert.equal(cancelled, true, "the engine's connection is closed");
  await assert.rejects(readChatStream(body(["data: [DONE]\n\n"]), () => undefined, page.signal), { name: "AbortError" });
});
