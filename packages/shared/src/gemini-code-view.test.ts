import assert from "node:assert/strict";
import { test } from "node:test";
import { chatCodeRowState, chatCodeText, parseChatCodeView, type ChatCodeView } from "./gemini-code-view.js";

test("chatCodeRowState", () => {
  assert.equal(chatCodeRowState({ status: "waiting", runBy: "claude" }), "waiting");
  assert.equal(chatCodeRowState({ status: "waiting", runBy: "gemini-chat", chat: { agent: "E", tries: 0 } }), "reserved");
  assert.equal(chatCodeRowState({ status: "waiting", runBy: "gemini-chat", chat: { tries: 1, reason: "r" } }), "refused");
  assert.equal(chatCodeRowState({ status: "running", runBy: "gemini-chat" }), "diff");
  assert.equal(chatCodeRowState({ status: "running", runBy: "gemini-chat", checks: [{ ok: true }] }), "checks");
  assert.equal(chatCodeRowState({ status: "done", runBy: "gemini-chat", pushed: true }), "pushed");
  assert.equal(chatCodeRowState({ status: "done", runBy: "gemini-chat" }), "failed");
  assert.equal(chatCodeRowState({ status: "failed", runBy: "gemini-chat" }), "failed");
});

const VIEW: ChatCodeView = { on: true, used: 1, dailyCap: 60, agents: [{ letter: "E", state: "never" }], tasks: [{ id: "t-1", title: "A", state: "waiting", tries: 0 }], more: 0, at: 5 };

test("parseChatCodeView keeps a good view and drops bad rows, extra fields and long texts", () => {
  assert.deepEqual(parseChatCodeView(VIEW), VIEW);
  assert.equal(parseChatCodeView(null), undefined);
  assert.equal(parseChatCodeView({ on: "yes", agents: [], tasks: [] }), undefined);
  const dirty = { ...VIEW, evil: 1, agents: [{ letter: "Z", state: "idle" }, { letter: "F", state: "idle" }], tasks: [{ id: "x", title: "T".repeat(500), state: "bogus" }, { id: "y", title: "T".repeat(500), state: "pushed", tries: 9, reason: "r".repeat(900) }] };
  const p = parseChatCodeView(dirty)!;
  assert.deepEqual(p.agents.map((a) => a.letter), ["F"]);
  assert.equal(p.tasks.length, 1);
  assert.equal(p.tasks[0]!.title.length, 200);
  assert.equal(p.tasks[0]!.tries, 2);
  assert.equal(p.tasks[0]!.reason!.length, 600);
  assert.ok(!("evil" in p));
});

test("chatCodeText is counts and short titles", () => {
  const t = chatCodeText(VIEW);
  assert.match(t, /on, 1 of 60/);
  assert.match(t, /E not seen yet/);
  assert.match(t, /waiting: 1 \(t-1 A\)/);
  assert.match(chatCodeText({ ...VIEW, on: false }), /off/);
});
