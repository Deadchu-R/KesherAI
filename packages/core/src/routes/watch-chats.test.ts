import test from "node:test";
import assert from "node:assert/strict";
import Fastify from "fastify";
import type { AgentEvent, ConversationSummary } from "@kesher/shared";
import { WATCH_CHATS, WATCH_MESSAGE_CHARS, WATCH_MESSAGES, WATCH_TEXT_MAX, watchChatMessages, watchChatRoutes, watchChatRows, type WatchChatsDeps } from "./watch-chats.js";
import { watchScopeAllows } from "../watch-tokens.js";

const chat = (id: string, updatedAt: string, extra: Partial<ConversationSummary> = {}): ConversationSummary =>
  ({ id, title: `Chat ${id}`, updatedAt, createdAt: updatedAt, projectId: null, kind: "chat", modelId: "m", mode: "ask", ...extra }) as ConversationSummary;

const ev = (type: "user" | "assistant", text: string): AgentEvent => ({ type, text }) as AgentEvent;

test("the list is newest first, pinned first, without runs or test chats, and capped", () => {
  const all = [
    chat("a", "2026-12-10T10:00:00Z"),
    chat("b", "2026-12-12T10:00:00Z"),
    chat("p", "2026-12-01T10:00:00Z", { pinned: true }),
    chat("r", "2026-12-12T11:00:00Z", { run: { kind: "task" } as never }),
    chat("t", "2026-12-12T12:00:00Z", { test: true }),
  ];
  const rows = watchChatRows(all, (id) => id === "b");
  assert.deepEqual(rows.map((r) => r.id), ["p", "b", "a"]);
  assert.equal(rows[1]!.busy, true);
  const many = Array.from({ length: 30 }, (_, i) => chat(`c${i}`, `2026-12-${String(1 + (i % 28)).padStart(2, "0")}T00:00:00Z`, { title: "x".repeat(100) }));
  const capped = watchChatRows(many, () => false);
  assert.equal(capped.length, WATCH_CHATS);
  assert.equal(capped[0]!.title.length, 60);
});

test("a chat's view keeps only the last text messages, cut", () => {
  const events: AgentEvent[] = [ev("user", "first"), { type: "tool_call", callId: "1", name: "x", input: {} } as unknown as AgentEvent, ev("assistant", "  ")];
  for (let i = 0; i < 10; i++) events.push(ev(i % 2 ? "assistant" : "user", `m${i}`));
  events.push(ev("assistant", "y".repeat(2000)));
  const m = watchChatMessages(events);
  assert.equal(m.length, WATCH_MESSAGES);
  assert.equal(m[0]!.text, "m5");
  assert.equal(m.at(-1)!.text.length, WATCH_MESSAGE_CHARS);
  assert.ok(m.at(-1)!.text.endsWith("…"));
});

test("routes: list, view, write and stop; unknown chats are 404, empty or long text refused", async () => {
  const sent: Array<[string, string]> = [];
  const stopped: string[] = [];
  const chats = [chat("c1", "2026-12-12T10:00:00Z")];
  const d: WatchChatsDeps = {
    list: () => chats,
    summary: (id) => chats.find((c) => c.id === id),
    events: async (id) => (id === "c1" ? [ev("user", "hi"), ev("assistant", "hello")] : undefined),
    busy: () => false,
    send: async (id, text) => void sent.push([id, text]),
    stop: async (id) => (id === "c1" ? (stopped.push(id), true) : false),
  };
  const app = Fastify();
  await watchChatRoutes(app, d);
  assert.deepEqual((await app.inject({ method: "GET", url: "/api/watch/chats" })).json(), { chats: [{ id: "c1", title: "Chat c1", at: "2026-12-12T10:00:00Z", busy: false }] });
  const view = (await app.inject({ method: "GET", url: "/api/watch/chats/c1" })).json();
  assert.deepEqual(view.messages, [{ role: "user", text: "hi" }, { role: "assistant", text: "hello" }]);
  assert.equal((await app.inject({ method: "GET", url: "/api/watch/chats/nope" })).statusCode, 404);
  assert.equal((await app.inject({ method: "POST", url: "/api/watch/chats/c1/messages", payload: { text: " on my way " } })).statusCode, 200);
  assert.deepEqual(sent, [["c1", "on my way"]]);
  assert.equal((await app.inject({ method: "POST", url: "/api/watch/chats/c1/messages", payload: { text: "  " } })).statusCode, 400);
  assert.equal((await app.inject({ method: "POST", url: "/api/watch/chats/c1/messages", payload: { text: "x".repeat(WATCH_TEXT_MAX + 1) } })).statusCode, 413);
  assert.equal((await app.inject({ method: "POST", url: "/api/watch/chats/nope/messages", payload: { text: "hi" } })).statusCode, 404);
  assert.equal((await app.inject({ method: "POST", url: "/api/watch/chats/c1/stop" })).statusCode, 200);
  assert.equal((await app.inject({ method: "POST", url: "/api/watch/chats/nope/stop" })).statusCode, 404);
  assert.deepEqual(stopped, ["c1"]);
});

test("a send that fails because the chat is busy answers 409", async () => {
  const app = Fastify();
  await watchChatRoutes(app, {
    list: () => [],
    summary: () => chat("c1", "2026-12-12T10:00:00Z"),
    events: async () => [],
    busy: () => true,
    send: async () => {
      throw new Error("Stop the agent first.");
    },
    stop: async () => true,
  });
  assert.equal((await app.inject({ method: "POST", url: "/api/watch/chats/c1/messages", payload: { text: "hi" } })).statusCode, 409);
});

test("a watch's own key never opens the chat routes (phone's key only)", () => {
  for (const [m, p] of [["GET", "/api/watch/chats"], ["GET", "/api/watch/chats/c1"], ["POST", "/api/watch/chats/c1/messages"], ["POST", "/api/watch/chats/c1/stop"]] as const) {
    assert.equal(watchScopeAllows(m, p), false, `${m} ${p}`);
  }
});
