/**
 * Travel's watches and saved options stay in the app (docs/KESHERD.md, "Travel's state stays in the app"): the stores
 * read their file once and then answer from memory, and kesherd answers none of their routes.
 */
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import Fastify from "fastify";
import { askKesherdRoute } from "./kesherd-port.js";
import { travelSavedRoutes } from "./routes/travel-saved.js";
import { SavedTravel } from "./travel/saved.js";
import { TravelWatches } from "./travel/watches.js";
import { stopChild } from "./test-utils.js";

const WATCH = { id: "w1", kind: "flight", query: { from: "TLV", to: "FCO", depart: "2030-03-10" }, paused: false, createdAt: 1000, pollsToday: 0, history: [{ at: 2000, ils: 1184, who: "A" }] };
const SAVED = { id: "s1", kind: "flight", savedAt: 1000, title: "TLV → FCO", query: WATCH.query, card: { name: "A", source: "B", price: 300, currency: "EUR", people: 1 } };

async function stores(dir: string) {
  await writeFile(join(dir, "travel-watches.json"), JSON.stringify({ watches: [WATCH] }));
  await writeFile(join(dir, "travel-saved.json"), JSON.stringify({ saved: [SAVED] }));
  const watches = new TravelWatches(join(dir, "travel-watches.json"), { price: async () => ({ error: "no" }), notify: async () => undefined, rule: () => ({ percent: 10, shekel: 100, everyHours: 6 }) });
  return { watches, saved: new SavedTravel(join(dir, "travel-saved.json")) };
}

test("the travel lists are answered from the app's memory, not from a second read of the files", async (t) => {
  const dir = await mkdtemp(join(tmpdir(), "kesher-travel-"));
  const { watches, saved } = await stores(dir);
  const app = Fastify();
  travelSavedRoutes(app, saved, watches);
  t.after(async () => {
    await app.close();
    await rm(dir, { recursive: true, force: true });
  });
  const read = async () => [(await app.inject("/api/travel/saved")).json(), (await app.inject("/api/travel/scheduled")).json()];
  const first = await read();
  assert.equal(first[0].saved.length, 1);
  assert.equal(first[1].items[0].lastResult, "₪1,184 · A");
  await writeFile(join(dir, "travel-watches.json"), JSON.stringify({ watches: [] }));
  await writeFile(join(dir, "travel-saved.json"), JSON.stringify({ saved: [] }));
  assert.deepEqual(await read(), first);
});

test("kesherd answers no route of the travel state", { skip: !process.env.KESHERD_BIN }, async (t) => {
  const dir = await mkdtemp(join(tmpdir(), "kesherd-travel-"));
  const data = join(dir, "kesherd");
  await mkdir(data);
  await stores(dir);
  const server = createServer();
  await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
  const { port } = server.address() as { port: number };
  server.close();
  const token = "test-token-0123456789";
  const child = spawn(process.env.KESHERD_BIN!, ["--port", String(port), "--data-dir", data], { env: { ...process.env, KESHERD_TOKEN: token }, stdio: "ignore" });
  t.after(async () => {
    await stopChild(child);
    await rm(dir, { recursive: true, force: true });
  });
  const url = `http://127.0.0.1:${port}`;
  for (let i = 0; i < 100; i++) {
    if (await fetch(`${url}/v1/health`, { headers: { authorization: `Bearer ${token}` } }).then((r) => r.ok, () => false)) break;
    await new Promise((r) => setTimeout(r, 50));
  }
  const o = { enabled: true, target: { url, token } };
  // The saved places are moved: proof that this kesherd does answer this data folder.
  assert.ok(await askKesherdRoute("/api/travel/places", dir, o));
  for (const path of ["/api/travel", "/api/travel/saved", "/api/travel/scheduled"]) assert.equal(await askKesherdRoute(path, dir, o), undefined, path);
});
