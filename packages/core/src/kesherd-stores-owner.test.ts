import assert from "node:assert/strict";
import test from "node:test";
import { storeOwners, type StoreOwner, type StoreOwnersOptions } from "./kesherd-stores-owner.js";
import { ASK_TRIES } from "./kesherd-work.js";

const id = "sd-pages";
const app: StoreOwner = { id, owner: "app", ready: true, held: false };
const offered: StoreOwner = { ...app, owner: "kesherd" };
const taken: StoreOwner = { ...offered, held: true };
const report = (row: StoreOwner) => Response.json({ stores: [row] });

function run(
  answer: (method: string, count: number) => Response,
  settings: StoreOwnersOptions["config"]["kesherd"] = { enabled: true, owners: { [id]: "kesherd" } },
) {
  const calls: { url: string; method: string; init?: RequestInit }[] = [];
  const fake: typeof fetch = async (url, init) => {
    const method = init?.method ?? "GET";
    calls.push({ url: String(url), method, ...(init ? { init } : {}) });
    return answer(method, calls.length);
  };
  const config = { kesherd: settings };
  const owner = storeOwners({
    config,
    dataDir: "fake data",
    link: () => ({ target: () => ({ url: "http://127.0.0.1:9", token: "made-up-token" }) }),
    fetch: fake,
    askWaitMs: 0,
  });
  return { config, owner, calls, methods: () => calls.map(({ method }) => method) };
}

test("ownership off never attempts to take or renew a lock", async () => {
  for (const settings of [
    { enabled: false, owners: { [id]: "kesherd" } },
    { enabled: true },
    { enabled: true, owners: { [id]: "app" } },
  ]) {
    const { owner, methods } = run(() => report(app), settings);
    assert.equal(await owner.take(id), false);
    assert.equal(await owner.renew(id), false);
    assert.deepEqual(methods(), []);
  }
});

test("takes and renews the lock using the daemon's bodyless POST", async () => {
  const { owner, calls, methods } = run((method) => report(method === "POST" ? taken : offered));
  assert.deepEqual(await owner.ask(), [offered]);
  assert.equal(await owner.take(id), true);
  assert.equal(await owner.renew(id), true);
  assert.deepEqual(methods(), ["GET", "GET", "POST", "GET", "POST"]);
  for (const { url, init } of calls) {
    assert.equal(url, "http://127.0.0.1:9/store/owners");
    const headers = new Headers(init?.headers);
    assert.equal(headers.get("authorization"), "Bearer made-up-token");
    assert.equal(headers.get("x-kesher-data"), "fake%20data");
    assert.ok(init?.signal instanceof AbortSignal);
    assert.equal(init.body, undefined);
  }
});

test("keeps the app's work when kesherd refuses the lock", async () => {
  for (const refusal of [
    () => report(offered),
    () => new Response(null, { status: 409 }),
    () => report({ ...taken, ready: false }),
  ]) {
    const { owner, methods } = run((method) => method === "POST" ? refusal() : report(offered));
    assert.equal(await owner.take(id), false);
    assert.deepEqual(methods(), ["GET", "POST"]);
  }
});

test("retries an unanswered report and leaves the work with the app", async () => {
  const { owner, methods } = run(() => { throw new TypeError("fake connection failed"); });
  assert.equal(await owner.take(id), false);
  assert.deepEqual(methods(), Array(ASK_TRIES).fill("GET"));
});

test("takes the lock when kesherd starts answering, and falls back when renewal gets no answer", async () => {
  const { owner, methods } = run((method, count) => {
    if (count === 1 || count === 5) throw new TypeError("fake connection failed");
    return report(method === "POST" ? taken : offered);
  });
  assert.equal(await owner.take(id), true);
  assert.equal(await owner.renew(id), false);
  assert.deepEqual(methods(), ["GET", "GET", "POST", "GET", "POST"]);
});

test("a malformed report or handoff response leaves the work with the app", async () => {
  const bad = run(() => new Response("{"));
  assert.equal(await bad.owner.take(id), false);
  assert.deepEqual(bad.methods(), Array(ASK_TRIES).fill("GET"));

  const wrongShape = run((method) => method === "GET"
    ? report(offered)
    : Response.json({ stores: [{ ...taken, held: "true" }] }));
  assert.equal(await wrongShape.owner.take(id), false);
  assert.deepEqual(wrongShape.methods(), ["GET", "POST"]);
});

test("confirms give-back via GET after the assignment changes", async () => {
  const { config, owner, methods } = run((_, count) => report(count < 3 ? taken : app));
  assert.equal(await owner.take(id), true);
  config.kesherd = { enabled: true, owners: { [id]: "app" } };
  assert.equal(await owner.giveBack(id), true);
  assert.equal(await owner.renew(id), false);
  assert.deepEqual(methods(), ["GET", "POST", "GET"]);
});
