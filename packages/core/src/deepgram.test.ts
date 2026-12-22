import { test } from "node:test";
import assert from "node:assert/strict";
import { deepgramFactory, deepgramTranscribe, deepgramUrl } from "./deepgram.js";

test("deepgramUrl: a set language is sent, auto asks Deepgram to detect it", () => {
  const he = new URL(deepgramUrl("https://api.deepgram.com/v1/", "he"));
  assert.equal(he.pathname, "/v1/listen");
  assert.equal(he.searchParams.get("language"), "he");
  assert.equal(he.searchParams.get("model"), "nova-3");
  const auto = new URL(deepgramUrl("https://api.deepgram.com/v1", "auto"));
  assert.equal(auto.searchParams.get("language"), null);
  assert.equal(auto.searchParams.get("detect_language"), "true");
});

test("deepgramTranscribe: sends the bytes with the user's key and reads the transcript", async () => {
  let seen: { url: string; init: RequestInit } | undefined;
  const fake = (async (url: string, init: RequestInit) => {
    seen = { url, init };
    return new Response(JSON.stringify({ results: { channels: [{ alternatives: [{ transcript: " שלום עולם " }] }] } }), { status: 200 });
  }) as unknown as typeof fetch;
  const text = await deepgramTranscribe("dg-key-123456", Buffer.from("RIFF"), ".wav", "he", { fetch: fake });
  assert.equal(text, "שלום עולם");
  const headers = seen!.init.headers as Record<string, string>;
  assert.equal(headers.authorization, "Token dg-key-123456");
  assert.equal(headers["content-type"], "audio/wav");
  assert.match(seen!.url, /language=he/);
});

test("deepgramTranscribe: an error never shows the key", async () => {
  const fake = (async () => new Response("bad key dg-key-123456", { status: 401 })) as unknown as typeof fetch;
  await assert.rejects(deepgramTranscribe("dg-key-123456", Buffer.from("x"), ".mp3", "auto", { fetch: fake }), (e: Error) => {
    assert.match(e.message, /401/);
    assert.doesNotMatch(e.message, /dg-key-123456/);
    return true;
  });
});

test("deepgramFactory: a speech-only connection with no chat models", async () => {
  const p = deepgramFactory.create({ id: "deepgram", type: "deepgram", apiKey: "k" });
  assert.deepEqual(await p.listModels(), []);
  assert.equal(await p.checkHealth(), true);
  assert.equal(p.chat, undefined);
});
