import { test } from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import Fastify from "fastify";
import type { KesherServices } from "../services.js";
import { UNITY_PACKAGE_VERSION, unityRoutes } from "./unreal.js";

test("the Unity package version the page offers is the package's own version", async () => {
  const pkg = JSON.parse(await readFile(join(import.meta.dirname, "..", "..", "..", "..", "integrations", "unity", "com.kesherai.bridge", "package.json"), "utf8")) as { version: string };
  assert.equal(UNITY_PACKAGE_VERSION, pkg.version);
});

test("scene selection sends a fixed, project-scoped Unity command and reports the editor result", async (t) => {
  const app = Fastify();
  t.after(() => app.close());
  let args: string[] = [];
  let result = "selected";
  await unityRoutes(app, { unity: {
    activeProject: "GameProject",
    cliRaw: async (command: string[]) => {
      args = command;
      return { code: 0, stdout: JSON.stringify({ success: true, result }) };
    },
  } } as unknown as KesherServices);
  const url = "/api/unity/scene-selection";
  const name = 'Room/Door "West" #-15';
  const scene = "Assets/Main.unity";
  const response = await app.inject({ method: "POST", url, payload: { name, scene } });
  assert.equal(response.statusCode, 200);
  assert.deepEqual(response.json(), { selected: true });
  assert.deepEqual(args.slice(0, 5), ["command", "script", "eval", "--project-path", "GameProject"]);
  const code = args.at(-1)!;
  assert.ok(code.includes(Buffer.from('Room/Door "West"').toString("base64")));
  assert.ok(code.includes(Buffer.from(scene).toString("base64")));
  assert.ok(code.includes(Buffer.from("-15").toString("base64")));
  assert.ok(!code.includes(name));
  result = "missing";
  assert.deepEqual((await app.inject({ method: "POST", url, payload: { name } })).json(), { selected: false });
  assert.equal((await app.inject({ method: "POST", url, payload: { name: [] } })).statusCode, 400);
});
