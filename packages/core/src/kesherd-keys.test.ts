import assert from "node:assert/strict";
import { mkdtemp, readdir, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test, type TestContext } from "node:test";
import { handedKeys } from "./kesherd-keys.js";
import { KesherdTaskEngine } from "./kesherd-task-engine.js";
import { waitFor } from "./test-util.js";

const KEY = "made-up-connection-key";
const CONNECTIONS = [
  { id: "c1", type: "openai-compatible", baseUrl: "https://api.example.test/v1", apiKey: KEY },
  { id: "c2", type: "ollama" },
  { id: "c3", type: "anthropic", apiKey: "enc:v1:c2VhbGVk" },
];

test("only open keys are handed over, each with its connection", () => {
  assert.deepEqual(handedKeys(CONNECTIONS), [{ id: "c1", type: "openai-compatible", baseUrl: "https://api.example.test/v1", key: KEY }]);
});

/** A made-up kesherd that keeps what each exchange held; `lost` makes it unreachable once. */
function fakeKesherd() {
  const exchanges: Record<string, unknown>[] = [];
  const state = { lost: false };
  const fetchFake = (async (_url: string | URL, init?: RequestInit) => {
    const body = JSON.parse(String(init?.body ?? "{}")) as Record<string, unknown>;
    if (state.lost) {
      state.lost = false;
      throw new Error("down");
    }
    exchanges.push(body);
    await new Promise((resolve) => setTimeout(resolve, 5));
    return Response.json({ calls: [] });
  }) as typeof fetch;
  return { exchanges, state, fetch: fetchFake };
}

async function start(t: TestContext) {
  const dataDir = await mkdtemp(join(tmpdir(), "kesherd-keys-"));
  const k = fakeKesherd();
  let connections = CONNECTIONS;
  const logged: unknown[] = [];
  for (const way of ["log", "info", "warn", "error"] as const) t.mock.method(console, way, (...a: unknown[]) => logged.push(a));
  const engine = new KesherdTaskEngine({
    target: { url: "http://127.0.0.1:7429", token: "test-token-0123456789" },
    dataDir,
    host: { settings: () => ({ enabled: true, repo: "/made/up", dailyCap: 5 }), notify: () => undefined, busy: async () => ({ free: true, reasons: [], games: 0 }) },
    providerKeys: () => handedKeys(connections),
    fetch: k.fetch,
    retryMaxMs: 10,
  });
  t.after(async () => {
    await engine.close();
    await rm(dataDir, { recursive: true, force: true });
  });
  engine.start();
  return { k, engine, dataDir, logged, change: (next: typeof CONNECTIONS) => (connections = next) };
}

const lastKeys = (exchanges: Record<string, unknown>[]) => exchanges.filter((e) => "keys" in e).at(-1)?.keys as Array<{ key: string }> | undefined;

test("kesherd gets the keys once it answered, again after a change and a restart, and nothing is written", async (t) => {
  const { k, dataDir, logged, change } = await start(t);
  await waitFor(() => !!lastKeys(k.exchanges));
  assert.equal(k.exchanges[0]!.hello, true);
  assert.equal("keys" in k.exchanges[0]!, false, "not before kesherd answered");
  assert.equal(lastKeys(k.exchanges)![0]!.key, KEY);

  change([{ ...CONNECTIONS[0]!, apiKey: "made-up-new-key" }]);
  await waitFor(() => lastKeys(k.exchanges)?.[0]?.key === "made-up-new-key");

  const before = k.exchanges.length;
  k.state.lost = true;
  await waitFor(() => k.exchanges.slice(before).some((e) => e.hello) && k.exchanges.at(-1)!.hello === undefined);
  assert.equal(lastKeys(k.exchanges.slice(before))![0]!.key, "made-up-new-key");

  assert.deepEqual(await readdir(dataDir), []);
  assert.doesNotMatch(JSON.stringify(logged), /made-up-(connection|new)-key/);
});

test("closing says goodbye and takes the keys back", async (t) => {
  const { k, engine } = await start(t);
  await waitFor(() => !!lastKeys(k.exchanges));
  await engine.close();
  assert.deepEqual(k.exchanges.at(-1), { bye: true, keys: null, github: null, wait: 0 });
});
