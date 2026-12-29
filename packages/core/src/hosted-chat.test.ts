import assert from "node:assert/strict";
import test from "node:test";
import { EventEmitter } from "node:events";
import type { AgentEvent, AgentMessage, Conversation } from "@kesher/shared";
import { HostedChat } from "./hosted-chat.js";
import { HostedLink } from "./hosted-link.js";
import { FakeHost } from "./hosted-test-kit.js";
import { HostedWriter, type HostedActions, type HostedSession } from "./hosted-writer.js";
import { kesherdSessionHost, type HostedQueued } from "./kesherd-session-host.js";

const record = (id = "c1"): Conversation => ({ id, kind: "chat", title: "T", modelId: "m", mode: "ask", messages: [], events: [], createdAt: "2026-01-01T00:00:00.000Z", updatedAt: "2026-01-01T00:00:00.000Z", projectId: null }) as unknown as Conversation;
const at = "2026-01-01T00:00:00.000Z";
const user = (seq: number, text: string): AgentEvent => ({ type: "user", text, seq, at });

async function until(check: () => boolean): Promise<void> {
  for (let i = 0; i < 400; i++) {
    if (check()) return;
    await new Promise((done) => setTimeout(done, 5));
  }
  assert.fail("did not happen");
}

test("items apply in number order, and a lost one is given up on", () => {
  const chat = new HostedChat({ record: record(), queue: { list: [], paused: false }, busy: false });
  assert.deepEqual(chat.take([{ n: 2, event: user(2, "b") }]), []);
  assert.equal(chat.gap, true);
  assert.deepEqual(chat.take([{ n: 1, event: user(1, "a") }]).map((i) => i.n), [1, 2]);
  chat.take([{ n: 5, run: { text: "x" } }, { n: 1, event: user(1, "again") }]);
  assert.deepEqual(chat.skipGap().map((i) => i.n), [5]);
  assert.deepEqual([chat.gap, chat.busy, chat.events.length], [false, true, 2]);
});

test("a card waits from its event until its result; the status follows", () => {
  let now = 10;
  const chat = new HostedChat({ record: record(), queue: { list: [], paused: false }, busy: false }, () => now);
  chat.ran(true);
  now = 20;
  chat.add({ type: "approval_request", requestId: "r1", callId: "k", name: "run", input: {}, preview: "p", reason: "why", seq: 1, at } as AgentEvent);
  assert.deepEqual([chat.info().status, chat.info().statusSince, chat.info().pendingApprovals], ["waiting", 20, ["r1"]]);
  chat.take([{ n: 1, answered: { requestId: "r1", decision: "allow" } }]);
  assert.equal(chat.info().status, "running");
  chat.ran(false);
  assert.equal(chat.info().status, "idle");
});

test("open tells no chat, a kept chat and no answer apart", async () => {
  const host = new FakeHost();
  host.put(record());
  const client = kesherdSessionHost("/data", host.options);
  assert.equal(await client.open("none"), "not-open");
  host.keep.add("c1");
  assert.equal(await client.open("c1"), "keep");
  assert.equal(await kesherdSessionHost("/data", () => undefined).open("c1"), undefined);
  host.keep.clear();
  assert.equal(typeof (await client.open("c1")), "object");
  assert.equal(await client.close("c1", true), true);
  assert.equal(host.chats.size, 0);
});

/** A session with only what the writer uses. */
class Session extends EventEmitter<{ event: [AgentEvent] }> {
  events: AgentEvent[] = [];
  messages: AgentMessage[] = [];
  queued: HostedQueued[] = [];
  queuePaused = false;
  canSteer = true;
  busy = false;
  queueChanged(): void {
    this.push({ type: "queue" });
  }
  push(e: Record<string, unknown>, persist = false): void {
    const event = { ...e, seq: persist ? this.events.length + 1 : 0, at } as AgentEvent;
    if (persist) this.events.push(event);
    this.emit("event", event);
  }
  send(text: string): void {
    this.busy = true;
    this.messages.push({ role: "user", content: text });
    this.push({ type: "user", text }, true);
    this.push({ type: "status", status: "running" });
  }
  finish(text: string): void {
    this.messages.push({ role: "assistant", content: text });
    this.push({ type: "assistant", turn: 1, text }, true);
    this.busy = false;
    this.push({ type: "status", status: "idle" });
  }
}

async function hosted(host: FakeHost) {
  const client = kesherdSessionHost("/data", host.options);
  const opened = await client.open("c1");
  assert.ok(typeof opened === "object");
  const link = new HostedLink("c1", new HostedChat(opened), client, { retryMs: 5, idleMs: 5 });
  const session = new Session();
  const done: string[] = [];
  const actions: HostedActions = {
    run: async (run) => void session.send(run.text ?? ""),
    stop: () => session.finish("stopped"),
    answered: () => undefined,
    saved: (updatedAt) => done.push(updatedAt),
    saveFailed: (error) => done.push(error),
  };
  const writer = new HostedWriter(link, session as unknown as HostedSession, actions);
  return { client, link, session, writer, done };
}

test("a run the host asks for is appended, numbered by the host, and ended with done", async () => {
  const host = new FakeHost();
  host.put(record());
  const { link, session, done } = await hosted(host);
  await link.command({ cmd: "send", body: { text: " hello " } });
  await until(() => session.busy);
  host.item("c1", { saved: { updatedAt: "later" } });
  await until(() => done.length === 1);
  session.finish("hi");
  await until(() => host.commands("c1").includes("done") && link.chat.events.length === 2);
  assert.deepEqual(host.chat("c1").record.events.map((e) => e.type), ["user", "assistant"]);
  assert.deepEqual(host.chat("c1").record.messages.map((m) => m.content), ["hello", "hi"]);
  assert.deepEqual([link.chat.events.map((e) => e.seq), link.chat.messages.length, link.chat.busy], [[1, 2], 2, false]);
  assert.deepEqual(host.commands("c1").filter((c) => c === "begin"), []);
  await link.close();
});

test("a run of the app's own begins one, and fewer messages are sent whole", async () => {
  const host = new FakeHost();
  host.put(record());
  const { link, session, writer } = await hosted(host);
  // Over before the first send: the host is told of no run.
  session.send("goal");
  session.finish("ok");
  await writer.flush();
  session.send("go on");
  await writer.flush();
  assert.deepEqual(host.commands("c1"), ["append", "begin", "append"]);
  session.messages.splice(0, 2);
  await writer.flush();
  assert.equal(host.commands("c1").at(-1), "replace");
  assert.equal(host.chat("c1").record.messages.length, 1);
  await link.close();
});

test("the queue shows on the session; a steering message is taken from the host", async () => {
  const host = new FakeHost();
  host.put(record());
  const { link, session } = await hosted(host);
  await link.command({ cmd: "send", body: { text: "first" } });
  await until(() => session.busy);
  await link.command({ cmd: "send", body: { text: "later" } });
  await link.command({ cmd: "send", body: { text: "turn left", steer: true } });
  await until(() => session.queued.some((q) => q.steer));
  assert.deepEqual(session.queued.map((q) => [q.text, !!q.steer]), [["turn left", true], ["later", false]]);
  // The session takes it at its next step; the one left in the queue runs after `done`.
  session.queued = session.queued.filter((q) => !q.steer);
  session.finish("one");
  await until(() => session.events.some((e) => e.type === "user" && e.text === "later"));
  await link.close();
});

test("a host that restarted is opened again and the command sent once more", async () => {
  const host = new FakeHost();
  host.put(record());
  const { link } = await hosted(host);
  host.restart();
  const answer = await link.command({ cmd: "set", members: { title: "New" } });
  assert.equal(answer?.status, 200);
  assert.equal(host.chat("c1").record.title, "New");
  await link.close();
});

test("a send that finds the host restarted is not appended twice", async () => {
  const host = new FakeHost();
  host.put(record());
  const { link, session, writer } = await hosted(host);
  host.restart();
  // The send's answer starts the run while the reopened chat is still being compared with the session.
  await link.command({ cmd: "send", body: { text: "zulu" } });
  await until(() => session.busy);
  session.finish("hi");
  await writer.flush();
  await until(() => host.commands("c1").includes("done"));
  await writer.flush();
  assert.deepEqual(host.chat("c1").record.events.map((e) => e.type), ["user", "assistant"]);
  assert.deepEqual(host.chat("c1").record.messages.map((m) => m.content), ["zulu", "hi"]);
  assert.deepEqual([link.chat.events.map((e) => e.seq), link.chat.messages.length], [[1, 2], 2]);
  await link.close();
});
