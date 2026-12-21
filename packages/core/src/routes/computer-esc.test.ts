import { test } from "node:test";
import assert from "node:assert/strict";
import Fastify from "fastify";
import type { KesherServices } from "../services.js";
import { computerRoutes } from "./computer.js";

/** Esc and Stop for computer control: the desktop's Esc ignores the agent's own Esc; Stop (the phone's too) always stops. */
async function app(escStopResult: boolean) {
  const calls: string[] = [];
  const s = {
    computer: { escState: () => ({ active: true, escPass: !escStopResult }), escStop: () => (calls.push("escStop"), escStopResult), stop: () => void calls.push("stop") },
    controlTasks: { current: () => ({ id: "t1" }), stop: (id: string) => (calls.push(`task:${id}`), true) },
  } as unknown as KesherServices;
  const f = Fastify();
  await computerRoutes(f, s);
  return { f, calls };
}

test("POST /api/computer/esc stops the running control task when it was the person's Esc", async () => {
  const { f, calls } = await app(true);
  const r = await f.inject({ method: "POST", url: "/api/computer/esc" });
  assert.deepEqual(r.json(), { ok: true, stopped: true });
  assert.deepEqual(calls, ["escStop", "task:t1"]);
  assert.deepEqual((await f.inject({ method: "GET", url: "/api/computer/esc" })).json(), { active: true, escPass: false });
});

test("POST /api/computer/esc ignores the agent's own Esc", async () => {
  const { f, calls } = await app(false);
  const r = await f.inject({ method: "POST", url: "/api/computer/esc" });
  assert.deepEqual(r.json(), { ok: true, stopped: false });
  assert.deepEqual(calls, ["escStop"]);
});

test("POST /api/computer/stop (the phone's Stop) stops the task and computer control with no Esc check", async () => {
  const { f, calls } = await app(false);
  const r = await f.inject({ method: "POST", url: "/api/computer/stop" });
  assert.deepEqual(r.json(), { ok: true });
  assert.deepEqual(calls, ["task:t1", "stop"]);
});
