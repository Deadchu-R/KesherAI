import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { ProviderFactory } from "@kesher/providers";
import { createKesherServer } from "../server.js";

/** Test chats (test-chats.ts): created with the mark, listed with `test=1`, marked from the menu, and cleaned up. */
const quietFactory: ProviderFactory = {
  type: "quiet",
  displayName: "Quiet",
  categories: ["chat"],
  create: (config) => ({
    id: config.id,
    name: "Quiet",
    location: "local",
    capabilities: { chat: true, tools: true },
    checkHealth: async () => true,
    listModels: async () => [{ id: `${config.id}/m`, providerId: config.id, providerModelId: "m", name: "m", category: "chat", location: "local" }],
    chatWithTools: async () => ({ text: "ok", toolCalls: [] }),
  }),
};

test("test chats: create with the mark, list, mark from the menu, and clean up only unpinned test chats", async () => {
  const dataDir = await mkdtemp(join(tmpdir(), "kesher-testchats-"));
  const server = await createKesherServer({ dataDir, autodetect: false, pluginRoots: [] });
  server.services.registry.registerFactory(quietFactory);
  const app = server.app;
  try {
    await app.inject({ method: "POST", url: "/api/providers", payload: { id: "quiet", type: "quiet" } });
    await app.inject({ method: "PUT", url: "/api/settings", payload: { activeModels: { chat: "quiet/m" } } });
    const make = async (payload: Record<string, unknown>) => (await app.inject({ method: "POST", url: "/api/conversations", payload: { kind: "chat", ...payload } })).json() as { id: string; title: string; test?: boolean };
    const t1 = await make({ test: true, title: "בדיקה: חשבון" });
    assert.equal(t1.test, true);
    assert.equal(t1.title, "בדיקה: חשבון");
    const t2 = await make({ test: true });
    const mine = await make({});
    assert.equal(mine.test, undefined);
    const later = await make({});

    const listTests = async () => ((await app.inject({ method: "GET", url: "/api/conversations?test=1" })).json() as Array<{ id: string }>).map((c) => c.id).sort();
    assert.deepEqual(await listTests(), [t1.id, t2.id].sort());
    // The plain list still has every chat (the sidebar folds the test ones away).
    assert.equal(((await app.inject({ method: "GET", url: "/api/conversations" })).json() as unknown[]).length, 4);

    // Marked and unmarked from the chat's menu; a pinned test chat is kept by the cleanup.
    assert.equal((await app.inject({ method: "PATCH", url: `/api/conversations/${later.id}`, payload: { test: true } })).statusCode, 200);
    assert.equal((await app.inject({ method: "PATCH", url: `/api/conversations/${t2.id}`, payload: { pinned: true } })).statusCode, 200);
    assert.equal((await app.inject({ method: "PATCH", url: `/api/conversations/${t1.id}`, payload: { test: "yes" } })).statusCode, 400);
    assert.deepEqual(await listTests(), [t1.id, t2.id, later.id].sort());

    // Bad hours are refused; the default (12 h) removes nothing this new; 0 removes every unpinned test chat.
    assert.equal((await app.inject({ method: "POST", url: "/api/conversations/cleanup-tests", payload: { olderThanHours: -3 } })).statusCode, 400);
    assert.deepEqual((await app.inject({ method: "POST", url: "/api/conversations/cleanup-tests", payload: {} })).json(), { removed: 0 });
    assert.deepEqual((await app.inject({ method: "POST", url: "/api/conversations/cleanup-tests", payload: { olderThanHours: 0 } })).json(), { removed: 2 });
    const left = ((await app.inject({ method: "GET", url: "/api/conversations" })).json() as Array<{ id: string }>).map((c) => c.id).sort();
    assert.deepEqual(left, [t2.id, mine.id].sort());
  } finally {
    await server.app.close();
    await rm(dataDir, { recursive: true, force: true });
  }
});
