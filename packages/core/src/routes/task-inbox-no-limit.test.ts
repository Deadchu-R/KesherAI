import test from "node:test";
import assert from "node:assert/strict";
import Fastify from "fastify";
import { buildProviderQuotas, codexSettingsOf, NO_DAILY_LIMIT, unlimited } from "@kesher/shared";
import { taskInboxRoutes } from "./task-inbox.js";
import { KesherConfigSchema } from "../config.js";
import { SETTABLE } from "../chat-tools-settings.js";
import type { TaskInbox } from "../inbox-runner.js";
import type { KesherServices } from "../services.js";

const none = NO_DAILY_LIMIT;

test("settings route: every daily threshold takes \"no limit\", and it survives a reload of the saved config", async () => {
  const config = KesherConfigSchema.parse({});
  const inbox = { state: async () => ({ tasks: [] }), start: () => undefined, stopAll: async () => undefined, pumpOpencode: async () => undefined, pumpGhostcli: async () => undefined, pumpCodex: async () => undefined, pumpGeminiCode: async () => undefined, pumpAntigravity: async () => undefined, sync: async () => undefined } as unknown as TaskInbox;
  const app = Fastify();
  await taskInboxRoutes(app, { config, saveConfig: async () => undefined, agentLabels: undefined, paths: { root: "." } } as unknown as KesherServices, inbox);
  const payload = { dailyCap: none, opencode: { dailyCap: none }, ghostcli: { dailyCap: none }, geminiCode: { dailyCap: none }, geminiChat: { dailyCap: none }, codex: { dailyCap: none, askCap: none } };
  const r = await app.inject({ method: "PUT", url: "/api/task-inbox/settings", payload });
  assert.equal(r.statusCode, 200, r.body);
  const t = KesherConfigSchema.parse(JSON.parse(JSON.stringify(config))).taskInbox;
  assert.deepEqual([t.dailyCap, t.opencode.dailyCap, t.ghostcli.dailyCap, t.geminiCode.dailyCap, t.geminiChat.dailyCap, t.codex.dailyCap, t.codex.askCap], Array(7).fill(none));
  assert.deepEqual([codexSettingsOf(t.codex).dailyCap, codexSettingsOf(t.codex).askCap], [none, none]);
  // Just above a list's maximum is still refused.
  assert.equal((await app.inject({ method: "PUT", url: "/api/task-inbox/settings", payload: { codex: { dailyCap: 1001 } } })).statusCode, 400);
});

test("no limit: the defaults stay, the chat may set it, and the quota page shows no limit", () => {
  const d = KesherConfigSchema.parse({}).taskInbox;
  assert.deepEqual([d.dailyCap, d.codex.dailyCap, d.codex.askCap], [10, 500, 300]);
  assert.deepEqual(SETTABLE["taskInbox.codex.dailyCap"]!.check(none), { value: none });
  assert.ok("error" in SETTABLE["quickAsk.providerCap"]!.check(none));
  assert.ok(unlimited(none - 500) && !unlimited(2000));
  const rows = buildProviderQuotas({ now: 0, inbox: { opencode: { ready: true, used: 40 }, opencodeDailyCap: none } } as unknown as Parameters<typeof buildProviderQuotas>[0]);
  const bar = rows.find((x) => x.id === "opencode")!.bars[0]!;
  assert.deepEqual([bar.used, bar.limit, bar.resetAt], [40, undefined, undefined]);
});
