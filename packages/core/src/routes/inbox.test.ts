import { test } from "node:test";
import assert from "node:assert/strict";
import Fastify from "fastify";
import { inboxRoutes } from "./inbox.js";
import type { KesherServices } from "../services.js";

/** A waiting step; `control` makes it a HIGH-risk computer step. */
function build(step: { name: string; control?: unknown; reason: string; why?: string[] }) {
  const answered: string[] = [];
  const ev = { type: "approval_request", requestId: "req-12345678", name: step.name, preview: "open the bank page", reason: step.reason, at: "2026-12-29T10:00:00Z", ...(step.control ? { control: step.control } : {}) };
  const s = {
    config: { blockHighRiskPhone: true },
    conversations: {
      pendingApprovals: () => [{ conversationId: "c1", title: "Chat", requestId: "req-12345678", tool: step.name, preview: "open the bank page", reason: step.reason, ...(step.why ? { why: step.why } : {}), at: ev.at }],
      pendingQuestions: () => [],
      open: async () => ({ session: { events: [ev], answerApproval: (_id: string, d: string) => (answered.push(d), { status: "ok" }) } }),
    },
    notifier: { sent: [] },
  } as unknown as KesherServices;
  return { s, answered };
}

const remote = { remoteAddress: "192.168.1.20", headers: { host: "192.168.1.5:3000" } };

test("GET /api/approvals gives the card's preview, reason and risk", async () => {
  const { s } = build({ name: "computer_use_app", reason: "Opens an app.", why: ["screen"] });
  const app = Fastify();
  await inboxRoutes(app, s);
  const list = (await app.inject({ method: "GET", url: "/api/approvals" })).json() as Array<{ preview: string; reason: string; risk: string; why: string[] }>;
  assert.equal(list[0]?.preview, "open the bank page");
  assert.equal(list[0]?.reason, "Opens an app.");
  assert.equal(list[0]?.risk, "high");
  assert.deepEqual(list[0]?.why, ["screen"]);
  await app.close();
});

test("a yes to a HIGH-risk step from another device is still refused; a tap on Deny works", async () => {
  const { s, answered } = build({ name: "browser_click", control: { why: ["x"] }, reason: "Clicks a page." });
  const app = Fastify();
  await inboxRoutes(app, s);
  const body = { kind: "chat", conversationId: "c1", requestId: "req-12345678" };
  const yes = await app.inject({ method: "POST", url: "/api/inbox/answer", payload: { ...body, decision: "allow" }, ...remote });
  assert.equal(yes.statusCode, 403);
  assert.deepEqual(answered, []);
  const no = await app.inject({ method: "POST", url: "/api/inbox/answer", payload: { ...body, decision: "deny" }, ...remote });
  assert.equal(no.statusCode, 200);
  assert.deepEqual(answered, ["deny"]);
  await app.close();
});

test("listing approvals never answers one", async () => {
  const { s, answered } = build({ name: "write_file", reason: "Writes a file." });
  const app = Fastify();
  await inboxRoutes(app, s);
  await app.inject({ method: "GET", url: "/api/approvals", ...remote });
  assert.deepEqual(answered, []);
  await app.close();
});
