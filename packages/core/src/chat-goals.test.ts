import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, readFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { ProviderFactory } from "@kesher/providers";
import type { AgentMessage } from "@kesher/shared";
import { createKesherServer } from "./server.js";
import { rmRetry } from "./test-util.js";

/** A model whose goal check waits until told the goal is done. */
function scripted() {
  const model = { done: false, checks: 0, turns: 0 };
  const factory: ProviderFactory = {
    type: "scripted",
    displayName: "Scripted",
    categories: ["chat"],
    create: (config) => ({
      id: config.id,
      name: "Scripted",
      location: "local",
      capabilities: { chat: true, tools: true },
      checkHealth: async () => true,
      listModels: async () => [{ id: `${config.id}/m`, providerId: config.id, providerModelId: "m", name: "m", category: "chat", location: "local" }],
      chatWithTools: async (req, signal, onText) => {
        if (String((req.messages[0] as AgentMessage).content).startsWith("You check whether a goal")) {
          model.checks++;
          // Not done yet: the check stays open, so nothing more is sent.
          if (!model.done) await new Promise<never>((_resolve, reject) => signal?.addEventListener("abort", () => reject(new Error("stopped"))));
          return { text: '{"done":true}', toolCalls: [] };
        }
        model.turns++;
        onText?.("Worked on it.");
        return { text: "Worked on it.", toolCalls: [] };
      },
    }),
  };
  return { model, factory };
}

async function start(dataDir: string, factory: ProviderFactory) {
  const server = await createKesherServer({ dataDir, autodetect: false, pluginRoots: [] });
  server.services.registry.registerFactory(factory);
  await server.app.inject({ method: "POST", url: "/api/providers", payload: { id: "fake", type: "scripted" } });
  await server.app.inject({ method: "PUT", url: "/api/settings", payload: { activeModels: { chat: "fake/m" } } });
  return server;
}

async function until(ok: () => Promise<boolean> | boolean) {
  const end = Date.now() + 10_000;
  while (!(await ok())) {
    if (Date.now() > end) throw new Error("timed out");
    await new Promise((r) => setTimeout(r, 30));
  }
}

test("goal: saved in the chat, kept over a restart without sending, cleared when met or removed", async (t) => {
  const dataDir = await mkdtemp(join(tmpdir(), "kesher-goal-"));
  const { model, factory } = scripted();
  let server = await start(dataDir, factory);
  // Close first: Windows does not remove a folder whose history.db is still open.
  t.after(async () => {
    await server.app.close();
    await rmRetry(dataDir);
  });
  const id = ((await server.app.inject({ method: "POST", url: "/api/conversations", payload: { kind: "chat" } })).json() as { id: string }).id;
  const url = `/api/conversations/${id}/goal`;
  const post = async (goal: string) => (await server.app.inject({ method: "POST", url, payload: { goal } })).json() as object;
  const get = async () => (await server.app.inject({ method: "GET", url })).json() as object;
  const saved = async () => JSON.parse(await readFile(join(dataDir, "library", "conversations", `${id}.json`), "utf8")) as { goal?: object; events: Array<{ type: string }> };
  const asked = async () => (await saved()).events.filter((e) => e.type === "user").length;
  const goal = { goal: "the list is sorted", rounds: 0 };

  assert.deepEqual(await post(goal.goal), goal);
  await until(() => model.checks === 1);
  assert.deepEqual((await saved()).goal, goal);
  const branch = (await server.app.inject({ method: "POST", url: `/api/conversations/${id}/branch`, payload: { seq: (await saved()).events.length } })).json() as { goal?: object };
  assert.equal(branch.goal, undefined, "a branch has no goal of its own");

  await until(async () => (await asked()) === 1);
  await server.app.close();
  const before = { turns: model.turns, asked: await asked() };
  server = await start(dataDir, factory);
  assert.deepEqual(await get(), goal, "shown after a restart, before the chat is opened");
  await server.app.inject({ method: "GET", url: `/api/conversations/${id}` });
  await new Promise((r) => setTimeout(r, 300)); // flake-scan-ok: proves absence; time for a message to be sent if one would be
  assert.deepEqual({ turns: model.turns, asked: await asked() }, before, "nothing was sent");
  assert.deepEqual(await get(), goal);

  model.done = true;
  await server.app.inject({ method: "POST", url: `/api/conversations/${id}/messages`, payload: { text: "go on" } });
  await until(async () => (await saved()).goal === undefined);
  assert.deepEqual(await get(), {}, "met");

  model.done = false;
  await post("another");
  assert.deepEqual((await saved()).goal, { goal: "another", rounds: 0 });
  assert.deepEqual(await post(""), {});
  assert.equal((await saved()).goal, undefined, "removed");
});
