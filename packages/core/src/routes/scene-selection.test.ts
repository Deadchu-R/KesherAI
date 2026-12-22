import assert from "node:assert/strict";
import { test } from "node:test";
import Fastify from "fastify";
import { sceneSelectionRoutes } from "./scene-selection.js";

test("Unity selection uses the chat workspace and a fixed editor command", async (t) => {
  const app = Fastify();
  t.after(() => app.close());
  const calls: string[][] = [];
  await sceneSelectionRoutes(app, {
    async cliReady(args) {
      calls.push(args);
      return '"selected"\n';
    },
  }, (id) => id === "game" ? "fixture-project" : undefined);
  const payload = { scene: "Assets/Room.unity", object: 'Room/Door"East', project: "ignored" };
  const url = "/api/conversations/game/scene-selection";
  assert.equal((await app.inject({ method: "POST", url, payload: { ...payload, scene: "" } })).statusCode, 400);
  assert.equal((await app.inject({ method: "POST", url: url.replace("game", "missing"), payload })).statusCode, 404);
  const res = await app.inject({ method: "POST", url, payload });
  assert.deepEqual(res.json(), { selected: true });
  assert.equal(calls.length, 1);
  assert.deepEqual(calls[0]?.slice(0, -1), ["command", "script", "eval", "--project-path", "fixture-project", "--result-only", "--"]);
  assert.ok(calls[0]?.at(-1)?.includes(String.raw`var target = "Room/Door\"East";`));
});
