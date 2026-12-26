import assert from "node:assert/strict";
import { test } from "node:test";
import { askKesherdUassetSummary, uassetSummaryOfBytes } from "./kesherd-uasset.js";

const target = { url: "http://127.0.0.1:7429", token: "test-token-0123456789" };
const junk = new TextEncoder().encode("not a package");

/** A fake fetch that records the calls and answers with `reply`. */
function fakeFetch(reply: () => Response) {
  const calls: Array<{ url: URL; method?: string; auth?: string; size: number }> = [];
  const f = (async (url: string | URL | Request, init?: RequestInit) => {
    calls.push({ url: new URL(String(url)), method: init?.method, auth: (init?.headers as Record<string, string> | undefined)?.authorization, size: (init?.body as Uint8Array).length });
    return reply();
  }) as typeof fetch;
  return { f, calls };
}

const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });

test("kesherd's answer is used, with empty texts left out", async () => {
  const { f, calls } = fakeFetch(() => json({ name: "BP_Door", className: "Blueprint", kind: "Blueprint", parent: "" }));
  const got = await askKesherdUassetSummary(junk, "BP_Door", { enabled: true, target, fetch: f });
  assert.deepEqual(got, { name: "BP_Door", className: "Blueprint", kind: "Blueprint" });
  assert.equal(calls[0]?.url.pathname, "/v1/uasset-summary");
  assert.equal(calls[0]?.url.searchParams.get("name"), "BP_Door");
  assert.equal(calls[0]?.method, "POST");
  assert.equal(calls[0]?.auth, `Bearer ${target.token}`);
  assert.equal(calls[0]?.size, junk.length);
});

test("off, refused, odd or no token: the TypeScript parser answers", async () => {
  const same = await uassetSummaryOfBytes(junk, "BP_Door", { enabled: false, target });
  assert.deepEqual(same, {});
  const cases: Array<() => Response> = [() => json({ error: "x" }, 503), () => json({ name: 1 }), () => new Response("nope", { status: 200 })];
  for (const reply of cases) {
    const { f } = fakeFetch(reply);
    assert.deepEqual(await uassetSummaryOfBytes(junk, "BP_Door", { enabled: true, target, fetch: f }), {});
  }
  const { f, calls } = fakeFetch(() => json({}));
  assert.equal(await askKesherdUassetSummary(junk, undefined, { enabled: true, target: { url: target.url }, fetch: f }), undefined);
  assert.equal(calls.length, 0);
});
