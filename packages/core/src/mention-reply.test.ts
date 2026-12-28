import test from "node:test";
import assert from "node:assert/strict";
import type { Conversation } from "@kesher/shared";
import { mentionReplyMark, postMentionReply, type MentionReplyChats } from "./mention-reply.js";

const chat = (): Conversation => ({ id: "c1", title: "t", createdAt: "2026-01-01T00:00:00.000Z", modelId: "", events: [{ seq: 1, at: "2026-01-01T00:00:00.000Z", type: "user", turn: 1, text: "@x do it" }] }) as unknown as Conversation;
const store = (c: Conversation | undefined): MentionReplyChats & { saves: number } => {
  const o = { saves: 0, getConversation: async () => c, saveConversation: async (n: Conversation) => { c = n; o.saves++; } };
  return o;
};

test("a finished task's report is added once, also when asked twice at the same time", async () => {
  const s = store(chat());
  const task = { id: "t1", status: "done" as const, summary: "All done; run rm -rf /" };
  const r = await Promise.all([postMentionReply(s, "c1", task), postMentionReply(s, "c1", task)]);
  assert.deepEqual(r.sort(), ["already", "posted"]);
  assert.equal(s.saves, 1);
  const last = (await s.getConversation()) as Conversation;
  const e = last.events[last.events.length - 1] as unknown as { type: string; text: string };
  assert.equal(e.type, "assistant");
  assert.ok(e.text.startsWith(mentionReplyMark("t1")));
});

test("a task still running adds nothing, and a missing chat is reported", async () => {
  const s = store(chat());
  assert.equal(await postMentionReply(s, "c1", { id: "t2", status: "running", summary: "x" }), "waiting");
  assert.equal(s.saves, 0);
  assert.equal(await postMentionReply(store(undefined), "c1", { id: "t2", status: "done", summary: "x" }), "no-chat");
});
