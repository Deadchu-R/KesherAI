import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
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

test("the removed cleanup switch: a saved or sent worktreeCleanup=false is dropped", () => {
  const config = KesherConfigSchema.parse({ taskInbox: { worktreeCleanup: false } });
  assert.equal("worktreeCleanup" in config.taskInbox, false);
});

test("PUT settings: the check after every task is set, cleared to none, or left to the project", async () => {
  const config = KesherConfigSchema.parse({});
  const root = mkdtempSync(join(tmpdir(), "inbox-basecheck-"));
  const app = Fastify();
  const inbox = { state: async () => ({}) } as unknown as TaskInbox;
  await taskInboxRoutes(app, { config, agentLabels: undefined, paths: { root: ".", config: join(root, "config.json") } } as unknown as KesherServices, inbox);
  const put = (baseCheck: unknown) => app.inject({ method: "PUT", url: "/api/task-inbox/settings", payload: { baseCheck } });
  assert.equal(config.taskInbox.baseCheck, undefined);
  await put(" cargo test ");
  assert.equal(config.taskInbox.baseCheck, "cargo test");
  await put("");
  assert.equal(config.taskInbox.baseCheck, "");
  assert.equal((await put("a; rm -rf x")).statusCode >= 400, true);
  await put(null);
  assert.equal("baseCheck" in config.taskInbox, false);
  await app.close();
  rmSync(root, { recursive: true, force: true });
});
