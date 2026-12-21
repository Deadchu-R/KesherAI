import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, rm, mkdir } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { AgentEvent } from "@kesher/shared";
import { ChatChecks, type ChatCheckHost } from "./runner.js";
import { gpuShare } from "./gpu-share.js";
import { inboxHelpers } from "../server/build-inbox.js";

/** A fake host whose chats answer "391" at once; `onSend` runs inside each send (where other local work could happen). */
function host(root: string, onSend: () => void): ChatCheckHost {
  const listeners = new Map<string, (e: AgentEvent) => void>();
  let chats = 0;
  let seq = 0;
  const emit = (id: string, e: Record<string, unknown>) => listeners.get(id)?.({ ...e, seq: e.type === "status" ? 0 : ++seq, at: new Date().toISOString() } as AgentEvent);
  return {
    defaultModel: () => "local-qwen",
    async createChat() {
      const id = `chat${++chats}`;
      const folder = join(root, id);
      await mkdir(folder, { recursive: true });
      return { id, folder };
    },
    hasTool: async () => true,
    async watch(id, on) {
      listeners.set(id, on);
      return () => listeners.delete(id);
    },
    async send(id, text) {
      onSend();
      emit(id, { type: "user", text });
      emit(id, { type: "status", status: "running" });
      emit(id, { type: "assistant", turn: 1, text: "391" });
      emit(id, { type: "status", status: "idle" });
    },
    approve: () => undefined,
    answer: () => undefined,
    stop: () => undefined,
    deleteChat: async () => undefined,
    seedChat: async () => "seeded",
  } as ChatCheckHost;
}

async function finished(c: ChatChecks): Promise<void> {
  for (let i = 0; i < 200 && c.running(); i++) await new Promise((r) => setTimeout(r, 20));
}

test("a local call that overlaps a check is noted on its result and in the run summary", async () => {
  const root = await mkdtemp(join(tmpdir(), "kesher-cc-gpu-"));
  try {
    const checks = new ChatChecks(host(root, () => checks.recordLocalOverlap()), join(root, "chat-checks.json"));
    const job = await checks.start({ ids: ["plain-math"] });
    await finished(checks);
    const run = (await checks.get(job))!;
    assert.match(run.results[0]!.busy ?? "", /GPU shared with 1 local-model call/);
    assert.equal(run.summary, "the GPU was shared");
    assert.equal(gpuShare.checks, false);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("a check without overlap has no busy note and no summary", async () => {
  const root = await mkdtemp(join(tmpdir(), "kesher-cc-gpu-"));
  try {
    const checks = new ChatChecks(host(root, () => undefined), join(root, "chat-checks.json"));
    const job = await checks.start({ ids: ["plain-math"] });
    await finished(checks);
    const run = (await checks.get(job))!;
    assert.equal(run.results[0]!.busy, undefined);
    assert.equal(run.summary, undefined);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("rescue hints skip the local model while the checks run and use it again after", async () => {
  let touched = 0;
  const registry = new Proxy({}, { get: () => { touched++; throw new Error("no local model in this test"); } }) as never;
  const freeCloud = { candidates: () => ["free/x"], turn: () => async () => ({ text: "try the other file" }) } as never;
  const helpers = inboxHelpers({ config: {} as never, registry, freeCloud, localChat: () => "local-qwen" });
  const ask = () => helpers!.ask!({ system: "s", prompt: "p", signal: new AbortController().signal, canTrain: true });
  gpuShare.checks = true;
  gpuShare.overlaps = 0;
  try {
    const during = await ask();
    assert.equal(during?.model, "free cloud helper");
    assert.equal(touched, 0);
    assert.equal(gpuShare.overlaps, 1);
  } finally {
    gpuShare.checks = false;
  }
  await ask();
  assert.ok(touched > 0, "the local model is tried again after the checks");
});
