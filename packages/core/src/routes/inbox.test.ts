import assert from "node:assert/strict";
import test from "node:test";
import Fastify from "fastify";
import { inboxRoutes } from "./inbox.js";
import type { KesherServices } from "../services.js";

const card = { conversationId: "c1", title: "Chat A", requestId: "req-12345678", tool: "write_file", preview: "src/a.ts", reason: "Writes a file", at: "2026-12-28T10:00:00Z" };

test("GET /api/approvals gives the card's preview fields and ownerOnly (6-NT M1)", async () => {
  const pending = [
    card,
    { ...card, requestId: "req-87654321", tool: "run_command", reason: "This always needs your approval: deletes files", at: "2026-12-28T10:01:00Z" },
    { ...card, requestId: "req-11111111", tool: "computer_click", why: ["sensitive"], at: "2026-12-28T10:02:00Z" },
  ];
  const s = { conversations: { pendingApprovals: () => pending }, notifier: { sent: [] } } as unknown as KesherServices;
  const app = Fastify();
  await inboxRoutes(app, s);
  const list = (await app.inject({ method: "GET", url: "/api/approvals" })).json() as Array<Record<string, unknown>>;
  assert.equal(list.length, 3);
  assert.equal(list[0]!["preview"], "src/a.ts");
  assert.equal(list[0]!["tool"], "write_file");
  assert.equal(list[0]!["reason"], "Writes a file");
  assert.equal(list[0]!["title"], "Chat A");
  assert.equal(list[0]!["ownerOnly"], false);
  assert.equal(list[1]!["ownerOnly"], true);
  assert.equal(list[2]!["ownerOnly"], true);
  await app.close();
});
