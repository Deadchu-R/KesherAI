import assert from "node:assert/strict";
import test from "node:test";
import Fastify from "fastify";
import type { KesherServices } from "../services.js";
import { agentOverlayRoutes } from "./agent-overlay.js";
import { pointTool } from "../point-confirm.js";

test("cancelling the chat dismisses its question without confirmation", async (t) => {
  const app = Fastify();
  t.after(() => app.close());
  const unity = { request: async () => ({ visible: true, x: 1, y: 2 }) };
  await agentOverlayRoutes(app, { unity } as unknown as KesherServices);
  const tool = pointTool("unity", unity);
  const controller = new AbortController();
  const result = tool.run({ target: "Door" }, { signal: controller.signal } as Parameters<typeof tool.run>[1]);
  assert.equal((await app.inject(path)).json().point.target, "Door");
  controller.abort();
  assert.deepEqual(JSON.parse((await result).output), { confirmed: false });
  assert.deepEqual((await app.inject(path)).json(), {});
});

const path = "/api/agent-overlay/point";
for (const engine of ["unity", "unreal"]) {
  test(engine + " asks once and accepts only the matching answer", async (t) => {
    const app = Fastify();
    t.after(() => app.close());
    let started!: () => void;
    const projecting = new Promise<void>((resolve) => { started = resolve; });
    const request = async (cmd: string, args: unknown) => {
      started();
      assert.equal(cmd, engine === "unity" ? "screen_point" : "world_to_pixel");
      assert.deepEqual(args, { target: "Door" });
      return { x: -25, y: 0, visible: true };
    };
    await agentOverlayRoutes(app, { [engine]: { request }, config: { taskInbox: {} } } as unknown as KesherServices);
    await app.ready();
    const ask = () => app.inject({ method: "POST", url: path, payload: { engine, target: "Door" } });
    const pending = ask().then((r) => r.json());
    await projecting;
    await new Promise<void>((resolve) => setImmediate(resolve));
    const { point } = (await app.inject(path)).json();
    assert.equal(point.x, -25);
    assert.equal(point.y, 0);
    assert.deepEqual((await app.inject("/api/agent-overlay")).json().point, point);
    assert.equal((await ask()).statusCode, 409);
    const answer = (id: string, yes: unknown) => app.inject({ method: "POST", url: path + "/answer", payload: { id, yes } });
    assert.equal((await answer("old", true)).statusCode, 409);
    assert.equal((await answer(point.id, "false")).statusCode, 409);
    const yes = engine === "unity";
    assert.equal((await answer(point.id, yes)).statusCode, 200);
    assert.deepEqual(await pending, { confirmed: yes });
    assert.equal((await answer(point.id, true)).statusCode, 409);
    assert.deepEqual((await app.inject(path)).json(), {});
  });
}

test("hidden or unavailable targets never prompt", async (t) => {
  const app = Fastify();
  t.after(() => app.close());
  await agentOverlayRoutes(app, { unity: { request: async () => ({ visible: false, x: 0, y: 0 }) } } as unknown as KesherServices);
  for (const [engine, code] of [["unity", 422], ["unreal", 503], ["other", 400]] as const) {
    assert.equal((await app.inject({ method: "POST", url: path, payload: { engine, target: "Door" } })).statusCode, code);
  }
  assert.deepEqual((await app.inject(path)).json(), {});
});
