import { test } from "node:test";
import assert from "node:assert/strict";
import { fetchKeyed, keyMayFollow, readSSE } from "./sse.js";
import { OpenAICompatibleProvider, authRefused } from "./openai-compatible.js";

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

test("fetchKeyed sends the key again on a 307 within the site, never to a foreign host", async () => {
  const real = globalThis.fetch;
  const seen: Array<{ url: string; auth: string | null; body: unknown; redirect: unknown }> = [];
  const answer = (target: string) => (async (url: string | URL | Request, init?: RequestInit) => {
    seen.push({ url: String(url), auth: new Headers(init?.headers).get("authorization"), body: init?.body, redirect: init?.redirect });
    if (String(url).startsWith("https://relay.example/")) return new Response("", { status: 307, headers: { location: target } });
    return new Response("{}", { status: 200 });
  }) as typeof fetch;
  try {
    globalThis.fetch = answer("https://us-server-1.relay.example/v1/chat/completions");
    const init = { method: "POST", headers: { authorization: "Bearer k" }, body: "{\"a\":1}" };
    const res = await fetchKeyed("https://relay.example/v1/chat/completions", init, "https://relay.example/v1");
    assert.equal(res.status, 200);
    assert.equal(seen.length, 2);
    assert.equal(seen[1]!.url, "https://us-server-1.relay.example/v1/chat/completions");
    assert.equal(seen[1]!.auth, "Bearer k");
    assert.equal(seen[1]!.body, "{\"a\":1}");
    assert.equal(seen[0]!.redirect, "manual");
    seen.length = 0;
    globalThis.fetch = answer("https://other.example/v1/chat/completions");
    await assert.rejects(fetchKeyed("https://relay.example/v1/chat/completions", init, "https://relay.example/v1"), (e: Error) => /not followed/.test(e.message) && !e.message.includes("Bearer"));
    assert.equal(seen.length, 1, "nothing sent to the foreign host");
  } finally {
    globalThis.fetch = real;
  }
});

test("keyMayFollow: https on the same host or a subdomain only", () => {
  const base = "https://ghostcli.cloud/v1";
  assert.ok(keyMayFollow(base, new URL("https://us-server-2.ghostcli.cloud/v1/x")));
  assert.ok(keyMayFollow(base, new URL("https://ghostcli.cloud/v2/x")));
  assert.ok(!keyMayFollow(base, new URL("http://us-server-2.ghostcli.cloud/v1/x")));
  assert.ok(!keyMayFollow(base, new URL("https://ghostcli.cloud.evil.example/v1")));
  assert.ok(!keyMayFollow(base, new URL("https://evilghostcli.cloud/v1")));
});

test("a 401 marks the key refused; a passing keyed health check clears it", async () => {
  const real = globalThis.fetch;
  let status = 401;
  const asked: string[] = [];
  globalThis.fetch = (async (url: string | URL | Request) => {
    asked.push(String(url));
    return new Response(status === 401 ? "{\"error\":\"Missing Authorization\"}" : "{}", { status });
  }) as typeof fetch;
  try {
    const p = new OpenAICompatibleProvider({ id: "relay-t", name: "Relay", baseUrl: "https://relay.example/v1", apiKey: "k-secret", location: "cloud" } as never);
    await assert.rejects(p.chatWithTools({ providerModelId: "m", messages: [{ role: "user", content: "hi" }], tools: [] } as never), (e: Error) => /refused the key \(401\)/.test(e.message) && !e.message.includes("k-secret"));
    assert.ok(authRefused("relay-t"));
    assert.equal(await p.checkHealth(), false);
    assert.ok(asked.at(-1)!.endsWith("/chat/completions"), "the check asks a path that needs the key");
    status = 400;
    assert.equal(await p.checkHealth(), true);
    assert.equal(authRefused("relay-t"), undefined);
  } finally {
    globalThis.fetch = real;
  }
});
