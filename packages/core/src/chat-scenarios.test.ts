/**
 * CP1 chat recordings for the TypeScript host.
 * All scenarios call the model provider, clock, ID generation and conversation
 * storage. The send route also calls computer.userSpoke and the notifier.
 * Normal answer: conversation create, open, send and list.
 * File answer: write_file, workspace filesystem, undo journal and checkpoints.
 * Question: ask_user and the answer route's pending-question resolver.
 * Queue: enqueue, queue drain timer and the model's release latch.
 * Undo: write_file, the undo journal and filesystem restore.
 * Restart: interrupted-chat storage, model abort, reopen and resume.
 */
import assert from "node:assert/strict";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { test, type TestContext } from "node:test";
import { setTimeout as delay } from "node:timers/promises";
import { fileURLToPath } from "node:url";
import type { ProviderFactory } from "@kesher/providers";
import type { AgentEvent, Conversation } from "@kesher/shared";
import {
  CHAT_TIME, fileAnswer, normalAnswer, question, queued, restart, undo, type ScriptedTurn,
} from "./chat-scenarios.fixtures.js";
import { createKesherServer } from "./server.js";

interface ChatView {
  events: AgentEvent[];
  session: { busy: boolean; status: string; queued?: Array<{ text: string }> };
  interruptedAt?: string;
}

const recordedAt = new Date(CHAT_TIME).toISOString();
const writeTurn: ScriptedTurn[] = [
  { role: "user", text: "", call: fileAnswer.call },
  { role: "tool", text: fileAnswer.reply },
];

async function setup(t: TestContext, turns: ScriptedTurn[], workspace?: { initialContents?: string }) {
  t.mock.timers.enable({ apis: ["Date"], now: CHAT_TIME });
  t.mock.method(globalThis, "fetch", async () => {
    throw new Error("Network is disabled during a CP1 replay");
  });
  const scratch = fileURLToPath(new URL("../../../.kesher-tmp/", import.meta.url));
  await mkdir(scratch, { recursive: true });
  const dir = await mkdtemp(join(scratch, "chat-scenarios-"));
  const dataDir = join(dir, "data");
  let modelHeld = false;
  const release = new AbortController();
  const factory: ProviderFactory = {
    type: "cp1-scripted",
    displayName: "CP1 scripted model",
    categories: ["chat"],
    create: ({ id }) => ({
      id,
      name: "CP1 scripted model",
      location: "cloud",
      capabilities: { chat: true, tools: true },
      checkHealth: async () => true,
      listModels: async () => [{
        id: `${id}/m`, providerId: id, providerModelId: "m", name: "m", category: "chat",
        location: "cloud", contextLength: 200_000,
      }],
      chatWithTools: async (req, signal) => {
        if (!req.tools.length) return { text: "{}", toolCalls: [] };
        const turn = turns.shift();
        assert.ok(turn, "Unexpected conversational model turn");
        const last = req.messages.at(-1);
        assert.equal(last?.role, turn.role);
        if (turn.expectedToolOutput !== undefined) assert.equal(last?.content, turn.expectedToolOutput);
        if (turn.call) assert.ok(req.tools.some(({ name }) => name === turn.call?.name));
        if (turn.hold) {
          assert.ok(signal);
          const done = AbortSignal.any([signal, release.signal]);
          modelHeld = true;
          if (!done.aborted) await new Promise<void>((resolve) => {
            done.addEventListener("abort", () => resolve(), { once: true });
          });
          signal.throwIfAborted();
        }
        return { text: turn.text, toolCalls: turn.call ? [turn.call] : [] };
      },
    }),
  };
  const start = async () => {
    const server = await createKesherServer({ dataDir, autodetect: false, pluginRoots: [] });
    server.services.registry.registerFactory(factory);
    server.services.registry.add({ id: "cp1", type: factory.type });
    return server;
  };
  let server: Awaited<ReturnType<typeof start>> | undefined;
  t.after(async () => {
    try {
      release.abort();
      await server?.close();
    } finally {
      await rm(dir, { recursive: true, force: true, maxRetries: 5 });
    }
  });
  server = await start();
  const folder = join(dir, "workspace");
  if (workspace) {
    await mkdir(folder);
    if (workspace.initialContents !== undefined) {
      await writeFile(join(folder, fileAnswer.path), workspace.initialContents);
    }
  }
  async function request<T>(method: "GET" | "POST" | "PUT", url: string, payload?: object) {
    assert.ok(server);
    const response = await server.app.inject({ method, url, ...(payload ? { payload } : {}) });
    assert.equal(response.statusCode, 200, response.body);
    return response.json<T>();
  }
  await request("PUT", "/api/coach/settings", { learn: false });
  const { id } = await request<{ id: string }>("POST", "/api/conversations", {
    kind: workspace ? "code" : "chat",
    modelId: "cp1/m", auto: false, gate: false,
    ...(workspace ? { workspace: folder, mode: "auto-edit" } : {}),
  });
  const url = `/api/conversations/${id}`;
  const open = () => request<ChatView>("GET", url);
  return {
    folder,
    held: () => until(() => modelHeld ? true : undefined, "the model's hold"),
    release: () => release.abort(),
    open,
    list: () => request<Array<{ id: string }>>("GET", "/api/conversations"),
    send: (text: string) => request("POST", `${url}/messages`, { text }),
    post: <T>(suffix: string, payload = {}) => request<T>("POST", url + suffix, payload),
    async restart() {
      await server?.close();
      server = undefined;
      server = await start();
    },
    async idle(lastReply: string) {
      return until(async () => {
        const view = await open();
        const answered = view.events.some((event) => event.type === "assistant" && event.text === lastReply);
        return !view.session.busy && !view.session.queued?.length && answered ? view : undefined;
      }, "the final reply");
    },
    async check(expected: ReadonlyArray<readonly unknown[]>) {
      const live = await open();
      assert.deepEqual(record(live.events), expected);
      assert.equal(turns.length, 0, "Every scripted model turn was used");
      const file = join(dataDir, "library", "conversations", `${id}.json`);
      const stored = await until(async () => {
        const saved = JSON.parse(await readFile(file, "utf8")) as Conversation;
        return saved.events.length >= live.events.length ? saved : undefined;
      }, "the saved conversation");
      assert.equal(stored.id, id);
      assert.equal(stored.modelId, "cp1/m");
      assert.equal(stored.kind, workspace ? "code" : "chat");
      assert.deepEqual(record(stored.events), expected);
    },
  };
}

async function until<T>(read: () => T | undefined | Promise<T | undefined>, what: string): Promise<T> {
  const deadline = performance.now() + 10_000;
  do {
    const value = await read();
    if (value !== undefined) return value;
    await delay(20);
  } while (performance.now() < deadline);
  assert.fail(`Timed out waiting for ${what}`);
}

function record(events: AgentEvent[]) {
  return events.flatMap((event): unknown[][] => {
    let row: unknown[];
    switch (event.type) {
      case "user":
      case "assistant":
      case "answer":
        row = [event.type, event.text];
        break;
      case "tool_call":
        row = [event.type, event.name, event.callId, event.input];
        break;
      case "tool_result":
        row = [event.type, event.name, event.callId, event.ok];
        break;
      case "question":
        row = [event.type, event.question, event.options];
        break;
      case "undo":
        row = [event.type, event.path, event.restored];
        break;
      default:
        return [];
    }
    assert.equal(event.at, recordedAt);
    return [row];
  });
}

test("CP1 records a normal model answer", async (t) => {
  const chat = await setup(t, [{ role: "user", text: normalAnswer.reply }]);
  const heapBefore = process.memoryUsage().heapUsed;
  const startOpen = performance.now();
  await chat.open();
  const openMs = performance.now() - startOpen;
  const openHeapBytes = process.memoryUsage().heapUsed - heapBefore;
  const startSend = performance.now();
  await chat.send(normalAnswer.prompt);
  const sendMs = performance.now() - startSend;
  await chat.idle(normalAnswer.reply);
  const startList = performance.now();
  assert.equal((await chat.list()).length, 1);
  const listMs = performance.now() - startList;
  t.diagnostic(`CP1 baseline: open ${openMs.toFixed(1)} ms, send ${sendMs.toFixed(1)} ms, list ${listMs.toFixed(1)} ms, open heap delta ${openHeapBytes} bytes`);
  await chat.check(normalAnswer.transcript);
});

test("CP1 records a model answer that writes a file", async (t) => {
  const chat = await setup(t, [...writeTurn], {});
  await chat.send(fileAnswer.prompt);
  await chat.idle(fileAnswer.reply);
  assert.equal(await readFile(join(chat.folder, fileAnswer.path), "utf8"), fileAnswer.contents);
  await chat.check(fileAnswer.transcript);
});

test("CP1 records a question and its answer", async (t) => {
  const chat = await setup(t, [
    { role: "user", text: "", call: question.call },
    { role: "tool", text: question.reply, expectedToolOutput: question.answer },
  ]);
  await chat.send(question.prompt);
  const asked = await until(async () => {
    const view = await chat.open();
    return view.session.status === "waiting" ? view.events.find((e) => e.type === "question") : undefined;
  }, "the question card");
  await chat.post(`/answers/${asked.questionId}`, { text: question.answer });
  const view = await chat.idle(question.reply);
  assert.equal(view.events.find((e) => e.type === "answer")?.questionId, asked.questionId);
  await chat.check(question.transcript);
});

test("CP1 records a queued message draining after the first reply", async (t) => {
  const chat = await setup(t, [
    { role: "user", text: queued.firstReply, hold: true },
    { role: "user", text: queued.secondReply },
  ]);
  await chat.send(queued.first);
  await chat.held();
  assert.deepEqual(await chat.send(queued.second), { ok: true, queued: 1 });
  const waiting = await chat.open();
  assert.deepEqual(waiting.session.queued?.map(({ text }) => text), [queued.second]);
  assert.deepEqual(record(waiting.events), queued.transcript.slice(0, 1));
  chat.release();
  await chat.idle(queued.secondReply);
  await chat.check(queued.transcript);
});

test("CP1 records undo restoring previous file contents", async (t) => {
  const chat = await setup(t, [...writeTurn], { initialContents: undo.previous });
  const path = join(chat.folder, fileAnswer.path);
  await chat.send(fileAnswer.prompt);
  await chat.idle(fileAnswer.reply);
  assert.equal(await readFile(path, "utf8"), fileAnswer.contents);
  assert.deepEqual(await chat.post("/undo"), { ok: true, path: fileAnswer.path });
  assert.equal(await readFile(path, "utf8"), undo.previous);
  await chat.check([...fileAnswer.transcript, undo.event]);
});

test("CP1 records restarting and continuing a turn in progress", async (t) => {
  const chat = await setup(t, [
    { role: "user", text: restart.heldReply, hold: true },
    { role: "user", text: restart.reply },
  ]);
  await chat.send(restart.prompt);
  await chat.held();
  assert.equal((await chat.open()).session.status, "running");
  await chat.restart();
  const reopened = await chat.open();
  assert.equal(reopened.interruptedAt, recordedAt);
  assert.deepEqual(record(reopened.events), restart.transcript.slice(0, 1));
  await chat.post("/resume");
  assert.equal((await chat.idle(restart.reply)).interruptedAt, undefined);
  await chat.check(restart.transcript);
});
