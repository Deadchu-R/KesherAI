import test from "node:test";
import assert from "node:assert/strict";
import Fastify from "fastify";
import { taskInboxRoutes } from "./task-inbox.js";
import { KesherConfigSchema } from "../config.js";
import type { TaskInbox } from "../inbox-runner.js";
import type { KesherServices } from "../services.js";

/** The settings route with a real config and a stub inbox: what it takes for Claude Code's three per-run caps. */
async function setup() {
  const config = KesherConfigSchema.parse({});
  let saved = 0;
  const inbox = { state: async () => ({ tasks: [] }), start: () => undefined, stopAll: async () => undefined, pumpOpencode: async () => undefined, pumpGhostcli: async () => undefined, pumpCodex: async () => undefined } as unknown as TaskInbox;
  const app = Fastify();
  await taskInboxRoutes(app, { config, saveConfig: async () => void saved++, agentLabels: undefined, paths: { root: "." } } as unknown as KesherServices, inbox);
  const put = (claude: Record<string, unknown>) => app.inject({ method: "PUT", url: "/api/task-inbox/settings", payload: { claude } });
  return { config, put, saved: () => saved };
}

test("settings route: Claude Code's maxTurns, maxTokens and sameFailureStop are saved inside their ranges", async () => {
  const { config, put, saved } = await setup();
  const r = await put({ maxTurns: 120, maxTokens: 25_000_000, sameFailureStop: 0 });
  assert.equal(r.statusCode, 200);
  assert.deepEqual([config.taskInbox.claude.maxTurns, config.taskInbox.claude.maxTokens, config.taskInbox.claude.sameFailureStop], [120, 25_000_000, 0]);
  assert.equal(saved(), 1);
  // The edges are allowed too.
  assert.equal((await put({ maxTurns: 5, maxTokens: 0, sameFailureStop: 10 })).statusCode, 200);
  assert.equal((await put({ maxTurns: 500, maxTokens: 2_000_000_000 })).statusCode, 200);
});

test("settings route: a cap outside its range or not a whole number is refused and nothing is saved", async () => {
  const { config, put, saved } = await setup();
  for (const bad of [{ maxTurns: 4 }, { maxTurns: 501 }, { maxTurns: 80.5 }, { maxTokens: -1 }, { maxTokens: 2_000_000_001 }, { maxTokens: "lots" }, { sameFailureStop: 11 }, { sameFailureStop: -1 }]) {
    const r = await put(bad);
    assert.equal(r.statusCode, 400, JSON.stringify(bad));
    assert.match((r.json() as { error: string }).error, /The Claude Code (maxTurns|maxTokens|sameFailureStop) must be/);
  }
  assert.equal(saved(), 0);
  assert.deepEqual([config.taskInbox.claude.maxTurns, config.taskInbox.claude.maxTokens, config.taskInbox.claude.sameFailureStop], [80, 0, 2], "the defaults stay");
});
