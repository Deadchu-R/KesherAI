import { test } from "node:test";
import assert from "node:assert/strict";
import Fastify from "fastify";
import { registerRemoteAuth } from "../auth.js";
import type { KesherServices } from "../services.js";
import { computerRoutes } from "./computer.js";
import { controlTaskRoutes } from "./control-tasks.js";

/** The phone's Stop reaches the computer through the remote auth hook: every stop route works from a remote request. */
async function app() {
  const calls: string[] = [];
  const s = {
    config: { controlStepBudget: 40 },
    computer: { escState: () => ({ active: true, escPass: false }), escStop: () => true, stop: () => void calls.push("stop") },
    controlTasks: { current: () => ({ id: "t1" }), stop: (id: string) => (calls.push(`task:${id}`), true), start: () => (calls.push("start"), { id: "t2" }), answer: () => true },
  } as unknown as KesherServices;
  const f = Fastify();
  const phone = { id: "d1", name: "Phone" };
  const mcp = { id: "d2", name: "Connector", scope: "mcp" };
  registerRemoteAuth(f, () => "secret-token-123", {}, undefined, {
    find: (k) => (k === "kd_phone" ? phone : k === "kd_mcp" ? mcp : undefined),
    seen: () => undefined,
    devicesOnly: () => false,
    idleDays: () => 0,
  }, { find: (k) => (k === "kw_watch" ? { id: "w1", name: "Watch" } : undefined) });
  await computerRoutes(f, s);
  await controlTaskRoutes(f, s);
  await f.ready();
  return { f, calls };
}

const remote = (key?: string) => ({ remoteAddress: "203.0.113.9", headers: { host: "kesher.example", ...(key ? { authorization: `Bearer ${key}` } : {}) } });
const stops = ["/api/computer/stop", "/api/computer/esc", "/api/control/tasks/t1/stop"];

test("a paired phone and the shared token can reach all three stop routes remotely", async () => {
  for (const key of ["kd_phone", "secret-token-123"]) {
    const { f, calls } = await app();
    for (const url of stops) assert.equal((await f.inject({ method: "POST", url, ...remote(key) })).statusCode, 200, `${key} ${url}`);
    assert.deepEqual(calls, ["task:t1", "stop", "task:t1", "task:t1"]);
    await f.close();
  }
});

test("without a valid key, or with a connector or watch key, the stop routes stay closed", async () => {
  const { f, calls } = await app();
  for (const url of stops) {
    for (const key of [undefined, "wrong", "kd_mcp", "kw_watch"]) assert.ok([401, 403].includes((await f.inject({ method: "POST", url, ...remote(key) })).statusCode), `${key} ${url}`);
  }
  assert.deepEqual(calls, []);
  await f.close();
});

test("starting and answering a computer task is still only for this computer or a paired device (not the shared token)", async () => {
  const { f, calls } = await app();
  const body = { goal: "open notepad" };
  assert.equal((await f.inject({ method: "POST", url: "/api/control/tasks", payload: body, ...remote("secret-token-123") })).statusCode, 403);
  assert.equal((await f.inject({ method: "POST", url: "/api/control/tasks/t1/answer", payload: { text: "yes" }, ...remote("secret-token-123") })).statusCode, 403);
  assert.equal((await f.inject({ method: "POST", url: "/api/control/tasks", payload: body, ...remote("kd_phone") })).statusCode, 200);
  assert.deepEqual(calls, ["start"]);
  await f.close();
});
