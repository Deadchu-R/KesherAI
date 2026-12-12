import assert from "node:assert/strict";
import test from "node:test";
import Fastify from "fastify";
import type { KesherServices } from "../services.js";
import { extensionRoutes } from "./extensions.js";

test("GET /api/extensions/sync sends manifests and commands without machine paths", async () => {
  const s = {
    config: { claudePlugins: {} },
    extensions: { list: async () => [{ id: "e", name: "e", displayName: "E", version: "1", description: "d", tools: [], fields: [], approved: true, runs: { command: "C:\\node.exe", args: ["C:\\ext\\e\\index.js"] } }] },
    claudePlugins: {
      load: async () => undefined,
      list: async () => [{ name: "p", enabled: true, source: { kind: "folder", where: "C:\\dev\\p" }, adds: { commands: [{ command: "p:go", title: "Go" }], skills: [], agents: [] } }],
      commands: () => [{ command: "p:go", title: "Go", text: "Open /home/me/notes.md" }],
    },
    prompts: { list: async () => [{ id: "1", command: "sum", title: "Sum", text: "Sum {{input}}", updatedAt: "" }] },
  } as unknown as KesherServices;
  const app = Fastify();
  await extensionRoutes(app, s);
  const r = await app.inject({ url: "/api/extensions/sync" });
  assert.equal(r.statusCode, 200);
  const body = r.json() as { v: number; extensions: unknown[]; plugins: Array<{ source: unknown }>; commands: Array<{ command: string; text: string; from: string }> };
  assert.equal(body.v, 1);
  assert.ok(!r.body.includes("C:\\\\") && !r.body.includes("/home/me"), r.body);
  assert.deepEqual(body.plugins[0]!.source, { kind: "folder" });
  assert.deepEqual(body.commands.map((c) => [c.command, c.from, c.text]), [["sum", "saved", "Sum {{input}}"], ["p:go", "plugin", "Open <path>"]]);
  await app.close();
});
