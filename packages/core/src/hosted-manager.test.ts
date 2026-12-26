/** The real ConversationManager over a fake SessionHost: a turn, its card and its queue, with no write of the chat's file. */
import assert from "node:assert/strict";
import { mkdtemp, readFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import type { ProviderFactory } from "@kesher/providers";
import type { AgentMessage, Conversation } from "@kesher/shared";
import type { ConversationDeps } from "./conversation-deps.js";
import { FakeHost } from "./hosted-test-kit.js";
import { kesherdSessionHost } from "./kesherd-session-host.js";
import { createKesherServer } from "./server.js";
import { rmRetry } from "./test-util.js";

process.env.KESHER_CHECKPOINTS_MIN_FREE_GB = "0";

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
    chatWithTools: async (req, _signal, onText) => {
      const last = req.messages.at(-1) as AgentMessage;
      if (last.role === "user" && /write\s*$/.test(last.content) && req.tools.some((t) => t.name === "write_file")) {
        onText?.("I'll write the file.");
        return { text: "I'll write the file.", toolCalls: [{ id: "w1", name: "write_file", arguments: { path: "out.txt", content: "x" } }] };
      }
      const text = `answer ${/zulu\s*$/.test(last.content) ? "zulu" : "kilo"}`;
      onText?.(text);
      return { text, toolCalls: [] };
    },
  }),
};

async function until(check: () => Promise<boolean> | boolean): Promise<void> {
  const end = Date.now() + 10_000;
  while (!(await check())) {
    assert.ok(Date.now() < end, "timed out");
    await new Promise((r) => setTimeout(r, 30));
  }
}

/** A server whose manager is given the fake host, with one new chat that the fake has too. */
async function hostedChat(body: Record<string, unknown>) {
  const dataDir = await mkdtemp(join(tmpdir(), "kesher-hosted-"));
  const server = await createKesherServer({ dataDir, autodetect: false, pluginRoots: [] });
  const host = new FakeHost();
  const { registry, conversations } = server.services;
  registry.registerFactory(factory);
  await server.app.inject({ method: "POST", url: "/api/providers", payload: { id: "fake", type: "scripted" } });
  await server.app.inject({ method: "PUT", url: "/api/settings", payload: { activeModels: { chat: "fake/m" } } });
  const client = kesherdSessionHost(dataDir, host.options);
  (conversations as unknown as { deps: ConversationDeps }).deps.sessionHost = () => client;
  const { id } = (await server.app.inject({ method: "POST", url: "/api/conversations", payload: body })).json() as { id: string };
  const file = join(dataDir, "library", "conversations", `${id}.json`);
  host.put(JSON.parse(await readFile(file, "utf8")) as Conversation);
  const close = async () => {
    await server.close();
    await rmRetry(dataDir);
  };
  return { server, host, id, file, close };
}

test("a hosted chat: the turn goes to the host, and the app writes no file of it", async () => {
  const { server, host, id, file, close } = await hostedChat({ kind: "chat" });
  try {
    const { conversations, library } = server.services;
    const before = await readFile(file, "utf8");

    await conversations.send(id, "kilo");
    await until(() => host.commands(id).includes("done"));
    await conversations.send(id, "zulu");
    await until(() => host.commands(id).filter((c) => c === "done").length === 2);

    assert.deepEqual(host.calls.slice(0, 2).map((c) => c.method), ["DELETE", "POST"], "closed before it is opened");
    const hosted = host.chat(id).record;
    assert.deepEqual(hosted.events.filter((e) => e.type === "assistant").map((e) => e.text), ["answer kilo", "answer zulu"]);
    assert.equal(hosted.messages.filter((m) => m.role === "user").length, 2);
    assert.equal(hosted.title, "kilo");
    // The app's readers have the pushed copy, and its own file is as it was.
    assert.equal(conversations.liveEvents(id)?.filter((e) => e.type === "assistant").length, 2);
    assert.deepEqual(conversations.activity(), {});
    assert.equal(library.summary(id)?.title, "kilo");
    assert.equal((await library.getConversation(id))?.messages.length, hosted.messages.length);
    assert.equal(await readFile(file, "utf8"), before);

    await conversations.delete(id);
    assert.equal(host.chats.has(id), false);
  } finally {
    await close();
  }
});

test("a hosted chat's card is read from the pushed copy, and the answer reaches the host", async () => {
  const { server, host, id, close } = await hostedChat({ kind: "code", workspace: await mkdtemp(join(tmpdir(), "kesher-ws-")) });
  try {
    const { conversations } = server.services;
    await conversations.send(id, "please write");
    await until(() => conversations.pendingApprovals().length === 1);
    const [card] = conversations.pendingApprovals();
    assert.deepEqual([card!.conversationId, card!.tool, conversations.activity()[id]], [id, "write_file", "waiting"]);
    assert.ok((await conversations.open(id))!.session.approve(card!.requestId, "deny"));
    await until(() => host.commands(id).includes("done"));
    assert.deepEqual(conversations.pendingApprovals(), []);
    assert.equal(host.chat(id).record.events.filter((e) => e.type === "approval_result").length, 1);
  } finally {
    await close();
  }
});
