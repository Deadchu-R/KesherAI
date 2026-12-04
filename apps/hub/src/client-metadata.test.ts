import { test } from "node:test";
import assert from "node:assert/strict";
import worker from "./worker.js";
import type { HubEnvBindings } from "./cf.js";

test("the hub serves KesherAI's client metadata document from its own origin, without the Durable Object", async () => {
  const env = { HUB: { idFromName: () => assert.fail("must not reach the object"), get: () => assert.fail("must not reach the object") } } as unknown as HubEnvBindings;
  const r = await worker.fetch(new Request("https://hub.example.com/kesherai-client.json"), env);
  assert.equal(r.status, 200);
  assert.match(r.headers.get("content-type") ?? "", /application\/json/);
  const d = (await r.json()) as { client_id: string; redirect_uris: string[] };
  assert.equal(d.client_id, "https://hub.example.com/kesherai-client.json");
  assert.deepEqual(d.redirect_uris, ["http://127.0.0.1/callback"]);
  const off = await worker.fetch(new Request("https://hub.example.com/kesherai-client.json"), { ...env, HUB_DISABLED: "1" } as HubEnvBindings);
  assert.equal(off.status, 503, "the kill switch still wins");
});
