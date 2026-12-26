import { test } from "node:test";
import assert from "node:assert/strict";
import Fastify from "fastify";
import type { KesherServices } from "../services.js";
import { libraryRoutes } from "./library.js";

// The library supplies summaries in updatedAt order, newest first.
const archived = { id: "archived", updatedAt: "2026-01-04", run: { id: "r3" }, archived: true };
const chat = { id: "chat", updatedAt: "2026-01-03" };
const newerRun = { id: "newer", updatedAt: "2026-01-02", run: { id: "r2" } };
const olderRun = { id: "older", updatedAt: "2026-01-01", run: { id: "r1" } };
const summaries = [archived, chat, newerRun, olderRun];

test("GET /api/conversations run selection", async (t) => {
  const app = Fastify();
  t.after(() => app.close());
  const services = {
    paths: { root: "." },
    config: { taskInbox: { installWhenFree: false } },
    library: { conversationList: async () => summaries },
    updater: {},
  } as unknown as KesherServices;
  await libraryRoutes(app, services);
  const list = (query = "") => app.inject({ method: "GET", url: `/api/conversations${query}` });

  await t.test("runs=only returns active runs, newest first", async () => {
    const response = await list("?runs=only");
    assert.equal(response.statusCode, 200);
    assert.deepEqual(response.json(), [newerRun, olderRun]);
  });

  await t.test("the limit counts active runs after filtering chats and archived runs", async () => {
    const response = await list("?runs=only&limit=1");
    assert.equal(response.statusCode, 200);
    assert.deepEqual(response.json(), [newerRun]);
    assert.deepEqual((await list("?runs=only&limit=500")).json(), [newerRun, olderRun]);
  });

  await t.test("rejects invalid limits", async () => {
    for (const limit of ["", "0", "-1", "1.5", "501", "abc", "1e2", "1&limit=2"]) {
      const response = await list(`?runs=only&limit=${limit}`);
      assert.equal(response.statusCode, 400, `limit=${limit}`);
    }
  });

  await t.test("preserves legacy run and plain listings", async () => {
    assert.deepEqual((await list("?runs=1")).json(), summaries);
    assert.deepEqual((await list("?runs=1&limit=1")).json(), summaries);
    assert.deepEqual((await list()).json(), [chat]);
  });
});
