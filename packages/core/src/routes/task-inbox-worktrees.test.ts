import test from "node:test";
import assert from "node:assert/strict";
import Fastify from "fastify";
import { taskInboxRoutes } from "./task-inbox.js";
import { KesherConfigSchema } from "../config.js";
import type { TaskInbox } from "../inbox-runner.js";
import type { KesherServices } from "../services.js";

test("worktree cleanup route: a preview unless remove is true, folder names only, refused from elsewhere", async () => {
  const asked: boolean[] = [];
  const inbox = {
    cleanupForChat: async (dryRun: boolean) => {
      asked.push(dryRun);
      return { at: 1, dryRun, kept: 2, removed: [{ path: "/home/someone/repo/.kesher/worktrees/ocgo-r-1-1", branch: "b1", reason: "merged" as const }] };
    },
  } as unknown as TaskInbox;
  const app = Fastify();
  await taskInboxRoutes(app, { config: KesherConfigSchema.parse({}), agentLabels: undefined, paths: { root: "." } } as unknown as KesherServices, inbox);
  const post = (payload: object, remoteAddress?: string) => app.inject({ method: "POST", url: "/api/task-inbox/worktree-cleanup", payload, ...(remoteAddress ? { remoteAddress } : {}) });
  const preview = await post({});
  assert.deepEqual(preview.json(), { dryRun: true, kept: 2, removed: [{ name: "ocgo-r-1-1", reason: "merged", branch: "b1" }] });
  assert.equal((await post({ remove: "yes" })).json().dryRun, true);
  assert.equal((await post({ remove: true })).json().dryRun, false);
  assert.equal((await post({ remove: true }, "192.168.1.9")).statusCode, 403);
  assert.deepEqual(asked, [true, true, false]);
});

test("settings route: the worktreeCleanup checkbox is saved", async () => {
  const config = KesherConfigSchema.parse({});
  const app = Fastify();
  await taskInboxRoutes(app, { config, agentLabels: undefined, paths: { root: "." }, saveConfig: async () => undefined } as unknown as KesherServices, { state: async () => ({}), stopAll: async () => undefined, start: () => undefined, pumpOpencode: async () => undefined, pumpGhostcli: async () => undefined, pumpCodex: async () => undefined } as unknown as TaskInbox);
  const put = (worktreeCleanup: unknown) => app.inject({ method: "PUT", url: "/api/task-inbox/settings", payload: { worktreeCleanup } });
  assert.equal((await put(false)).statusCode, 200);
  assert.equal(config.taskInbox.worktreeCleanup, false);
  await put("yes");
  assert.equal(config.taskInbox.worktreeCleanup, false);
  await put(true);
  assert.equal(config.taskInbox.worktreeCleanup, true);
});
