import { test } from "node:test";
import assert from "node:assert/strict";
import { fetchFollow, keyRefusals, sameService, siteOf } from "./sse.js";
import { OpenAICompatibleProvider } from "./openai-compatible.js";

type Seen = { url: string; method: string; auth: string | null; body: string | null };

/** Replaces `fetch` for one test: `answer` decides each reply; every request is recorded (the key only as seen by the fake). */
function fakeFetch(answer: (url: URL, init: RequestInit) => Response): { seen: Seen[]; restore: () => void } {
  const real = globalThis.fetch;
  const seen: Seen[] = [];
  globalThis.fetch = (async (input: string | URL | Request, init: RequestInit = {}) => {
    const url = new URL(String(input instanceof Request ? input.url : input));
    seen.push({ url: url.href, method: init.method ?? "GET", auth: new Headers(init.headers).get("authorization"), body: typeof init.body === "string" ? init.body : null });
    return answer(url, init);
  }) as typeof fetch;
  return { seen, restore: () => void (globalThis.fetch = real) };
}

const redirect = (status: number, location: string) => new Response(null, { status, headers: { location } });

test("sameService: the host or its subdomains over https only", () => {
  const base = new URL("https://ghostcli.cloud/v1/chat/completions");
  assert.ok(sameService(base, new URL("https://us-server-3.ghostcli.cloud/v1/chat/completions")));
  assert.ok(sameService(base, new URL("https://ghostcli.cloud/v2")));
  assert.ok(!sameService(base, new URL("http://us-server-3.ghostcli.cloud/v1")), "no downgrade to http");
  assert.ok(!sameService(base, new URL("https://evil.example/v1")));
  assert.ok(!sameService(base, new URL("https://ghostcli.cloud.evil.example/v1")));
  assert.ok(!sameService(base, new URL("https://notghostcli.cloud/v1")));
  // Another host of the same registered domain (18.12: the 307 goes from one ghostcli.cloud host to another).
  assert.ok(sameService(new URL("https://api.ghostcli.cloud/v1"), new URL("https://us-server-2.ghostcli.cloud/v1")));
  assert.ok(!sameService(new URL("https://api.example.co.uk/v1"), new URL("https://other.co.uk/v1")), "a public suffix is not one site");
  assert.ok(!sameService(new URL("https://10.0.0.1/v1"), new URL("https://10.0.0.2/v1")));
  assert.equal(siteOf("us-server-1.ghostcli.cloud"), "ghostcli.cloud");
});

test("a 302 to another host of the same domain does not carry the key; only a 307/308 does", async () => {
  const f = fakeFetch((url) => (url.hostname === "ghostcli.cloud" ? redirect(302, "https://us-server-1.ghostcli.cloud/v1/models") : new Response("{}", { status: 200 })));
  try {
    await fetchFollow("https://ghostcli.cloud/v1/models", { headers: { authorization: "Bearer test-key" } });
    assert.equal(f.seen[1]!.auth, null);
  } finally {
    f.restore();
  }
});

test("a 307 to a GhostCLI server is sent again with the key, method and body", async () => {
  const f = fakeFetch((url) => (url.hostname === "ghostcli.cloud" ? redirect(307, "https://us-server-1.ghostcli.cloud/v1/chat/completions") : new Response("{}", { status: 200 })));
  try {
    const res = await fetchFollow("https://ghostcli.cloud/v1/chat/completions", { method: "POST", headers: { authorization: "Bearer test-key" }, body: "{\"a\":1}" });
    assert.equal(res.status, 200);
    assert.equal(f.seen.length, 2);
    assert.deepEqual(f.seen[1], { url: "https://us-server-1.ghostcli.cloud/v1/chat/completions", method: "POST", auth: "Bearer test-key", body: "{\"a\":1}" });
  } finally {
    f.restore();
  }
});

test("a redirect to another host never carries the key", async () => {
  const f = fakeFetch((url) => (url.hostname === "ghostcli.cloud" ? redirect(308, "https://elsewhere.example/v1/chat/completions") : new Response("{}", { status: 200 })));
  try {
    await fetchFollow("https://ghostcli.cloud/v1/chat/completions", { method: "POST", headers: { authorization: "Bearer test-key" }, body: "{}" });
    assert.equal(f.seen[1]!.url, "https://elsewhere.example/v1/chat/completions");
    assert.equal(f.seen[1]!.auth, null);
  } finally {
    f.restore();
  }
});

test("GhostCLI: a chat through the 307 succeeds; a 401 marks the key refused with a clear message; health asks a keyed path", async () => {
  let refuse = false;
  const f = fakeFetch((url, init) => {
    if (url.hostname === "ghostcli.cloud" && url.pathname.endsWith("/chat/completions")) return redirect(307, `https://us-server-1.ghostcli.cloud${url.pathname}`);
    if (url.pathname.endsWith("/models")) return Response.json({ data: [{ id: "m" }] });
    const auth = new Headers(init.headers).get("authorization");
    if (refuse || auth !== "Bearer test-key") return new Response("{\"error\":\"Missing Authorization\"}", { status: 401 });
    if (init.body === "{}") return new Response("{\"error\":\"model is required\"}", { status: 400 });
    const sse = `data: ${JSON.stringify({ choices: [{ delta: { content: "ok" }, finish_reason: "stop" }] })}\n\ndata: [DONE]\n\n`;
    return new Response(sse, { status: 200, headers: { "content-type": "text/event-stream" } });
  });
  try {
    const p = new OpenAICompatibleProvider({ id: "ghostcli", type: "openai-compatible", baseUrl: "https://ghostcli.cloud/v1", apiKey: "test-key" } as ConstructorParameters<typeof OpenAICompatibleProvider>[0]);
    const r = await p.chatWithTools({ providerModelId: "m", messages: [{ role: "user", content: "hi" }], tools: [] });
    assert.equal(r.text, "ok");
    assert.equal(await p.checkHealth(), true);
    assert.equal(keyRefusals.get("ghostcli"), undefined);

    refuse = true;
    await assert.rejects(p.chatWithTools({ providerModelId: "m", messages: [{ role: "user", content: "hi" }], tools: [] }), (e: Error & { status?: number }) => {
      assert.equal(e.status, 401);
      assert.match(e.message, /refused the key \(401/);
      assert.match(e.message, /Settings > Connections/);
      assert.doesNotMatch(e.message, /test-key/);
      return true;
    });
    assert.equal(keyRefusals.get("ghostcli")?.status, 401);
    assert.equal(await p.checkHealth(), false, "/models answers without a key, but the keyed path does not");
    assert.ok(f.seen.some((s) => s.method === "POST" && s.body === "{}"));

    refuse = false;
    assert.equal(await p.checkHealth(), true);
    assert.equal(keyRefusals.get("ghostcli"), undefined, "a good check clears the mark");
  } finally {
    f.restore();
    keyRefusals.clear("ghostcli");
  }
});
