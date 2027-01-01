import assert from "node:assert/strict";
import test from "node:test";
import { gamesOwner, type GamesOwner, type GamesOwnerOptions } from "./kesherd-games-owner.js";
import { ASK_TRIES } from "./kesherd-work.js";

const app: GamesOwner = { owner: "app", closed: [] };
const held: GamesOwner = { owner: "kesherd", closed: [] };

function run(
  answer: (method: string, count: number) => Response,
  settings: GamesOwnerOptions["config"]["kesherd"] = { enabled: true, owners: { games: "kesherd" } },
) {
  const calls: { url: string; method: string; body: unknown }[] = [];
  const fake: typeof fetch = async (url, init) => {
    const method = init?.method ?? "GET";
    calls.push({ url: String(url), method, body: init?.body });
    return answer(method, calls.length);
  };
  const owner = gamesOwner({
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
    { enabled: false, owners: { games: "kesherd" } },
    { enabled: true },
    { enabled: true, owners: { games: "app" } },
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
  assert.ok(calls.every(({ url }) => url === "http://127.0.0.1:9/api/games/owner"));
  assert.deepEqual(JSON.parse(String(calls[1]!.body)), { owner: "kesherd" });
});

test("a closed path keeps the group with the app, and nothing is changed", async () => {
  const closed = { ...app, closed: ["/api/godot/ws", "/api/unreal/ws"] };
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
