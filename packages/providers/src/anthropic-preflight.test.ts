import assert from "node:assert/strict";
import test from "node:test";
import { AnthropicProvider, onUsageTelemetry, type UsageTelemetry } from "./anthropic.js";

/** A provider pointed at a fake host; `baseUrl` is stripped of `/v1` by the class, so pass the full address. */
const provider = () => new AnthropicProvider({ id: "anthropic", type: "anthropic", apiKey: "k", baseUrl: "https://api.example/v1" });

/** One fake Anthropic stream: a single text block with "ok". */
const SSE = [
  'event: message_start\ndata: {"type":"message_start","message":{"usage":{"input_tokens":10}}}',
  'event: content_block_start\ndata: {"type":"content_block_start","index":0,"content_block":{"type":"text","text":""}}',
  'event: content_block_delta\ndata: {"type":"content_block_delta","index":0,"delta":{"type":"text_delta","text":"ok"}}',
  "event: message_stop\ndata: {}",
  "",
].join("\n\n");

/** Replaces `globalThis.fetch` for one test; the returned function restores it. */
function fakeFetch(handler: (url: string, init?: RequestInit) => Response | undefined): { urls: string[]; bodies: string[]; restore: () => void } {
  const real = globalThis.fetch;
  const urls: string[] = [];
  const bodies: string[] = [];
  globalThis.fetch = (async (u: string | URL | Request, init?: RequestInit) => {
    const url = String(u);
    urls.push(url);
    bodies.push(String(init?.body ?? ""));
    const res = handler(url, init);
    if (res) return res;
    return new Response(SSE, { status: 200, headers: { "content-type": "text/event-stream" } });
  }) as typeof fetch;
  return { urls, bodies, restore: () => void (globalThis.fetch = real) };
}

/** Sixty thousand characters ≈ 15k tokens: over the preflight threshold. */
const HEAVY = { role: "user" as const, content: "a".repeat(60_000) };
const LIGHT = { role: "user" as const, content: "hello" };

test("a heavy payload is counted by the free count_tokens preflight before the real call", async () => {
  const f = fakeFetch((url) =>
    url.endsWith("/messages/count_tokens") ? new Response(JSON.stringify({ input_tokens: 12345 }), { status: 200 }) : undefined,
  );
  const seen: UsageTelemetry[] = [];
  onUsageTelemetry((e) => seen.push(e));
  try {
    const out = await collect(provider().chatWithTools({ providerModelId: "claude-x", messages: [HEAVY], tools: [] }));
    assert.equal(out.text, "ok");
    // The count_tokens call came first, and the real call used the exact same body.
    assert.equal(f.urls[0]!, "https://api.example/v1/messages/count_tokens");
    assert.equal(f.urls[1]!, "https://api.example/v1/messages");
    assert.equal(f.bodies[0], f.bodies[1]);
    // The counted size reached the telemetry hook with the preflight surface.
    const pre = seen.find((e) => e.surface === "preflight");
    assert.ok(pre, "the preflight reading was logged");
    assert.equal(pre.tokens, 12345);
    // And the answer's own usage was logged under its slot's surface.
    const main = seen.find((e) => e.surface === "other");
    assert.ok(main, "the answer's usage was logged");
    assert.equal(main.usage.input_tokens, 10);
  } finally {
    onUsageTelemetry(undefined);
    f.restore();
  }
});

test("a light payload skips count_tokens and goes straight to the model", async () => {
  const f = fakeFetch();
  try {
    const out = await collect(provider().chatWithTools({ providerModelId: "claude-x", messages: [LIGHT], tools: [] }));
    assert.equal(out.text, "ok");
    assert.deepEqual(f.urls, ["https://api.example/v1/messages"]);
  } finally {
    f.restore();
  }
});

test("a rejected key fails at the preflight with a clear message instead of streaming", async () => {
  const f = fakeFetch((url) =>
    url.endsWith("/messages/count_tokens") ? new Response(JSON.stringify({ error: { message: "bad key" } }), { status: 401 }) : undefined,
  );
  try {
    await assert.rejects(
      collect(provider().chatWithTools({ providerModelId: "claude-x", messages: [HEAVY], tools: [] })),
      (err: Error) => err.message.includes("401") && err.message.includes("Settings"),
    );
    // The model call was never made.
    assert.deepEqual(f.urls, ["https://api.example/v1/messages/count_tokens"]);
  } finally {
    f.restore();
  }
});

/** Drains a chat stream into its result (the stream ends on message_stop). */
async function collect(stream: AsyncIterable<{ type: string; text?: string }>): Promise<{ text: string }> {
  let text = "";
  for await (const ev of stream) if (ev.type === "delta" && ev.text) text += ev.text;
  return { text };
}
