import assert from "node:assert/strict";
import { test } from "node:test";
import { keepTurnsWithApp } from "./kesherd-chat-engine.js";

const TOKEN = "test-token-0123456789";

/** A start with the settings given, and a kesherd that answers `state` to every call. */
async function start(o: { enabled?: boolean; owner?: string; worker?: boolean; state?: object }) {
  const calls: string[] = [];
  const closed = await keepTurnsWithApp({
    config: { kesherd: { enabled: o.enabled ?? true, owners: o.owner ? { turns: o.owner } : {}, url: "http://127.0.0.1:9", sessions: false } },
    dataDir: "made-up",
    ...(o.worker ? { worker: true } : {}),
    link: { target: async () => ({ url: "http://127.0.0.1:9", token: TOKEN }), stop: () => undefined },
    fetch: async (input, init) => {
      calls.push(`${init?.method ?? "GET"} ${new URL(String(input)).pathname}${init?.body ? ` ${String(init.body)}` : ""}`);
      return o.state ? new Response(JSON.stringify(o.state)) : new Response("{}", { status: 503 });
    },
  });
  return { closed, calls };
}

test("chat turns: nothing is asked unless the settings choose kesherd with the main toggle on", async () => {
  for (const o of [{}, { owner: "app" }, { enabled: false, owner: "kesherd" }, { owner: "kesherd", worker: true }]) {
    assert.deepEqual(await start(o), { closed: undefined, calls: [] });
  }
});

test("chat turns: chosen, the app keeps them and never asks kesherd to take them", async () => {
  const closed = ["model", "tools", "approvals"];
  assert.deepEqual(await start({ owner: "kesherd", state: { owner: "app", closed } }), { closed, calls: ["GET /api/turns/owner"] });
  // Also from a kesherd that says it runs everything: the app has no way to hand the turns over.
  assert.deepEqual(await start({ owner: "kesherd", state: { owner: "app", closed: [] } }), { closed: [], calls: ["GET /api/turns/owner"] });
  assert.deepEqual(await start({ owner: "kesherd" }), { closed: [], calls: ["GET /api/turns/owner"] });
});

test("chat turns: a lock kesherd still holds is asked back", async () => {
  const { calls } = await start({ owner: "kesherd", state: { owner: "kesherd", closed: ["model"] } });
  assert.deepEqual(calls, ["GET /api/turns/owner", 'POST /api/turns/owner {"owner":"app"}']);
});
