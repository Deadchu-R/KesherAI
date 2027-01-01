import assert from "node:assert/strict";
import test from "node:test";
import { connectorsOwner, type ConnectorsOwner, type ConnectorsOwnerOptions } from "./kesherd-connectors.js";
import { ASK_TRIES } from "./kesherd-work.js";
import { RUST_FORWARDS } from "./rust-forward.js";

const app: ConnectorsOwner = { owner: "app", closed: [] };
const held: ConnectorsOwner = { owner: "kesherd", closed: [] };

function run(
  answer: (method: string, count: number) => Response,
  settings: ConnectorsOwnerOptions["config"]["kesherd"] = { enabled: true, owners: { connectors: "kesherd" } },
) {
  const calls: { url: string; method: string; body: unknown }[] = [];
  const fake: typeof fetch = async (url, init) => {
    const method = init?.method ?? "GET";
    calls.push({ url: String(url), method, body: init?.body });
    return answer(method, calls.length);
  };
  const owner = connectorsOwner({
    config: { kesherd: settings },
    dataDir: "fake data",
    link: () => ({ target: () => ({ url: "http://127.0.0.1:9", token: "made-up-token" }) }),
    fetch: fake,
    askWaitMs: 0,
  });
  return { owner, calls, methods: () => calls.map(({ method }) => method) };
}

test("ownership off sends nothing", async () => {
  for (const settings of [
    { enabled: false, owners: { connectors: "kesherd" } },
    { enabled: true },
    { enabled: true, owners: { connectors: "app" } },
  ]) {
    const { owner, methods } = run(() => Response.json(app), settings);
    assert.equal(await owner.take(), false);
    assert.equal(await owner.renew(), false);
    assert.deepEqual(methods(), []);
  }
});

test("takes and renews the lock", async () => {
  const { owner, calls, methods } = run((method) => Response.json(method === "POST" ? held : app));
  assert.equal(await owner.take(), true);
  assert.equal(await owner.renew(), true);
  assert.deepEqual(methods(), ["GET", "POST", "GET", "POST"]);
  assert.ok(calls.every(({ url }) => url === "http://127.0.0.1:9/api/connectors/owner"));
  assert.deepEqual(JSON.parse(String(calls[1]!.body)), { owner: "kesherd" });
});

test("work kesherd does not do keeps the group with the app, and nothing is changed", async () => {
  const closed = { ...app, closed: ["sign in", "sync"] };
  const { owner, methods } = run(() => Response.json(closed));
  assert.equal(await owner.take(), false);
  assert.deepEqual(methods(), ["GET"]);
});

test("a refused lock stays with the app", async () => {
  for (const refusal of [() => Response.json(app), () => new Response(null, { status: 409 })]) {
    const { owner, methods } = run((method) => (method === "POST" ? refusal() : Response.json(app)));
    assert.equal(await owner.take(), false);
    assert.deepEqual(methods(), ["GET", "POST"]);
  }
});

test("no answer leaves the work with the app", async () => {
  const { owner, methods } = run(() => {
    throw new TypeError("fake connection failed");
  });
  assert.equal(await owner.take(), false);
  assert.equal(await owner.giveBack(), false);
  assert.deepEqual(methods(), [...Array(ASK_TRIES).fill("GET"), "POST"]);
});

test("bad JSON or a wrong shape leaves the work with the app", async () => {
  for (const bad of ["{", '{"owner":"someone","closed":[]}', '{"owner":"kesherd"}']) {
    const { owner, methods } = run((method) => (method === "POST" ? new Response(bad) : Response.json(app)));
    assert.equal(await owner.take(), false);
    assert.deepEqual(methods(), ["GET", "POST"]);
  }
});

test("gives the lock back", async () => {
  const { owner, calls } = run(() => Response.json(app));
  assert.equal(await owner.giveBack(), true);
  assert.deepEqual(JSON.parse(String(calls[0]!.body)), { owner: "app" });
});

// `POST /api/skills` is a list in kesherd and "new skill" in the app; and a 503 from kesherd reads as "maybe saved" to
// the forwarding hook, so none of the group's changes may go through it.
test("none of the group's changes is forwarded", () => {
  const group = /^\/api\/(skills|mcp|mcp-server|plugins|claude-plugins|extensions|parts|connectors|connector-tools|storage\/data-drive|updates|runtimes)(\/|$)/;
  const changes = RUST_FORWARDS.flatMap((g) => g.routes).filter((r) => r.method !== "GET" && group.test(r.url));
  assert.deepEqual(changes, []);
});
