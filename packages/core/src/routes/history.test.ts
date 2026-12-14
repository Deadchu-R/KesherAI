import assert from "node:assert/strict";
import test from "node:test";
import Fastify from "fastify";
import { DatabaseSync } from "node:sqlite";
import { SqliteHistoryStore } from "../history-db.js";
import { historyRoutes } from "./history.js";

test("GET /api/history lists and searches; GET /api/history/:kind/:id reads one item", async () => {
  const store = new SqliteHistoryStore(new DatabaseSync(":memory:"));
  await store.put({ kind: "task", id: "r-1", title: "Sync", updatedAt: "2026-12-01T00:00:00.000Z", text: "LAN first, relay after" });
  await store.put({ kind: "chat", id: "c1", title: "Hello", updatedAt: "2026-12-02T00:00:00.000Z", text: "User: hi" });
  const app = Fastify();
  await historyRoutes(app, store);

  const all = (await app.inject({ url: "/api/history" })).json() as { backend: string; items: Array<{ id: string; snippet: string }> };
  assert.equal(all.backend, "sqlite");
  assert.deepEqual(all.items.map((i) => i.id), ["c1", "r-1"]);
  const hit = (await app.inject({ url: "/api/history?kind=task&q=relay" })).json() as { items: Array<{ id: string }> };
  assert.deepEqual(hit.items.map((i) => i.id), ["r-1"]);
  assert.equal((await app.inject({ url: "/api/history?kind=nope" })).statusCode, 400);

  const one = await app.inject({ url: "/api/history/task/r-1" });
  assert.equal(one.json().text, "LAN first, relay after");
  assert.equal((await app.inject({ url: "/api/history/task/missing" })).statusCode, 404);
  assert.equal((await app.inject({ url: "/api/history/bad/r-1" })).statusCode, 400);
  await app.close();
  store.close();
});

test("without a store the history routes answer 503", async () => {
  const app = Fastify();
  await historyRoutes(app, undefined);
  assert.equal((await app.inject({ url: "/api/history" })).statusCode, 503);
  await app.close();
});

test("GET /api/history/changes sends only what changed after the cursor", async () => {
  const store = new SqliteHistoryStore(new DatabaseSync(":memory:"));
  await store.put({ kind: "task", id: "r-1", title: "Sync", updatedAt: "2026-12-01T00:00:00.000Z", text: "t" });
  const app = Fastify();
  await historyRoutes(app, store);
  const first = (await app.inject({ url: "/api/history/changes" })).json() as { next: number; more: boolean; changes: Array<{ id: string; item?: { text: string } }> };
  assert.deepEqual(first.changes.map((c) => [c.id, c.item?.text]), [["r-1", "t"]]);
  assert.equal(first.more, false);
  await store.remove("task", "r-1");
  const next = (await app.inject({ url: `/api/history/changes?since=${first.next}&limit=10` })).json() as { changes: Array<{ id: string; deleted?: boolean }> };
  assert.deepEqual(next.changes.map((c) => [c.id, c.deleted]), [["r-1", true]]);
  assert.equal((await app.inject({ url: "/api/history/changes?since=-1" })).statusCode, 400);
  assert.equal((await app.inject({ url: "/api/history/changes?since=abc" })).statusCode, 400);
  await app.close();
  store.close();
});
