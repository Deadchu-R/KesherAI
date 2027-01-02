import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdir, mkdtemp, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { ProviderFactory } from "@kesher/providers";
import { createKesherServer } from "./server.js";
import { StreamedText } from "./hosted-stream.js";
import { HOSTED_TOOLS_NOTE } from "./hosted-prompt.js";
import { rmRetry } from "./test-util.js";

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
    chatWithTools: async () => ({ text: "ok", toolCalls: [] }),
  }),
};

test("hosted prompt: the app's prompt with memory, skills and project instructions; none of the memory for incognito or a guest", async () => {
  const dataDir = await mkdtemp(join(tmpdir(), "kesher-hosted-"));
  const server = await createKesherServer({ dataDir, autodetect: false, pluginRoots: [] });
  try {
    server.services.registry.registerFactory(factory);
    await server.app.inject({ method: "POST", url: "/api/providers", payload: { id: "fake", type: "scripted" } });
    await mkdir(join(dataDir, "skills", "made-up-skill"), { recursive: true });
    await writeFile(join(dataDir, "skills", "made-up-skill", "SKILL.md"), "---\nname: made-up-skill\ndescription: A made-up how-to.\n---\nSteps.\n");
    await server.app.inject({ method: "POST", url: "/api/memory/facts", payload: { topic: "Work", text: "Works at a made-up place" } });
    const project = (await server.app.inject({ method: "POST", url: "/api/projects", payload: { name: "P", instructions: "Answer with made-up care." } })).json<{ id: string }>();
    const folder = await mkdtemp(join(tmpdir(), "kesher-hosted-code-"));
    await writeFile(join(folder, "AGENTS.md"), "Use tabs in this made-up project.");
    const code = await server.services.conversations.create({ kind: "code", modelId: "fake/m", projectId: project.id, workspace: folder });

    const prompt = await server.services.conversations.hostedPrompt(code, "שלום");
    for (const part of [HOSTED_TOOLS_NOTE, "made-up place", "made-up-skill: A made-up how-to.", "Answer with made-up care.", "Use tabs in this made-up project.", "The user writes in Hebrew"]) assert.ok(prompt.includes(part), part);
    assert.ok(!prompt.includes("\u2063"), "no mark between the parts");

    const chat = await server.services.conversations.create({ kind: "chat", modelId: "fake/m", incognito: true });
    const quiet = await server.services.conversations.hostedPrompt(chat, "hi");
    assert.ok(!quiet.includes("made-up place"));
    assert.ok(!quiet.includes("private folder for files"), "kesherd has no folder for this chat");
    const guest = await server.services.conversations.hostedPrompt({ ...code, source: "guest" }, "hi");
    assert.ok(!guest.includes("made-up place") && !guest.includes("made-up-skill"));
    await rmRetry(folder);
  } finally {
    await server.close();
    await rmRetry(dataDir);
  }
});

test("hosted stream: only what the page has not had, and nothing after the whole answer", () => {
  const s = new StreamedText();
  assert.equal(s.next([], undefined), undefined);
  const first = s.next([], { turn: 1, text: "hel" });
  assert.ok(first?.type === "assistant_delta" && first.text === "hel" && first.turn === 1);
  assert.equal(s.next([], { turn: 1, text: "hel" }), undefined);
  const more = s.next([], { turn: 1, text: "hello" });
  assert.ok(more?.type === "assistant_delta" && more.text === "lo");
  const done = { type: "assistant" as const, turn: 1, text: "hello", seq: 2, at: "" };
  assert.equal(s.next([done], { turn: 1, text: "hello" }), undefined);
  const next = s.next([], { turn: 2, text: "again" });
  assert.ok(next?.type === "assistant_delta" && next.text === "again");
});
