import { test } from "node:test";
import assert from "node:assert/strict";
import { fetchViaHub, HUB_FORWARDED_HEADER } from "./hub-provider-route.js";

const URL_DIRECT = "https://api.openai.com/v1/chat/completions";
const init = { method: "POST", headers: { authorization: "Bearer own-key" }, body: "{}" };

/** A `fetch` whose hub answers with `hub`. */
function fake(hub: () => Promise<Response>) {
  const seen: Array<{ url: string; auth: string | null }> = [];
  const direct = (async (input: string | URL, i?: RequestInit) => {
    seen.push({ url: String(input), auth: new Headers(i?.headers).get("authorization") });
    return String(input).startsWith("https://hub.example") ? hub() : new Response("direct");
  }) as typeof fetch;
  return { seen, call: fetchViaHub(direct, { hubUrl: "https://hub.example/", token: "kh_t", provider: "openai" }) };
}

test("a forwarded answer is used, and the computer's own key is not sent to the hub", async () => {
  const f = fake(async () => new Response("via hub", { status: 429, headers: { [HUB_FORWARDED_HEADER]: "1" } }));
  assert.equal(await (await f.call(URL_DIRECT, init)).text(), "via hub");
  assert.deepEqual(f.seen, [{ url: "https://hub.example/api/provider/openai/chat/completions", auth: "Bearer kh_t" }]);
});

test("a hub that fails or did not forward leaves the direct way", async () => {
  for (const hub of [async () => Promise.reject(new Error("offline")), async () => new Response("no", { status: 403 })]) {
    const f = fake(hub);
    assert.equal(await (await f.call(URL_DIRECT, init)).text(), "direct");
    assert.deepEqual(f.seen[1], { url: URL_DIRECT, auth: "Bearer own-key" });
  }
});

test("other requests go direct only", async () => {
  const f = fake(async () => new Response("via hub"));
  await f.call("https://api.openai.com/v1/models");
  assert.deepEqual(f.seen.map((s) => s.url), ["https://api.openai.com/v1/models"]);
});
