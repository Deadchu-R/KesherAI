import { test } from "node:test";
import assert from "node:assert/strict";
import { groupWaits, waitsSummary, type WaitTaskLike } from "./inbox-waits.js";

const task = (id: string, status: string, runBy: string, extra: Partial<WaitTaskLike> = {}): WaitTaskLike => ({ id, title: id, status, runBy, ...extra });

test("the user's waits come first, oldest first, then each agent's line", () => {
  const items = groupWaits({
    approvals: [{ conversationId: "c1", title: "chat", at: new Date(500).toISOString(), kind: "chat" }, { conversationId: "w1", title: "self", at: new Date(100).toISOString(), kind: "self-work" }],
    questions: [{ conversationId: "c2", title: "ask", at: new Date(300).toISOString() }],
    tasks: [
      task("run", "running", "claude", { addedAt: 20 }),
      task("line", "queued", "claude", { addedAt: 10 }),
      task("part", "partial", "codex", { updatedAt: 200 }),
      task("merged", "partial", "codex", { merged: "abc" }),
      task("go", "waiting", "local", { runAsk: { until: 5000 }, updatedAt: 400 }),
      task("over", "done", "claude"),
    ],
  }, 1000);
  assert.deepEqual(items.map((i) => [i.who, i.what, i.link]), [
    ["roee", "approval", "#/inbox"],
    ["roee", "review", "#/task-inbox/part"],
    ["roee", "question", "#/c/c2"],
    ["roee", "task", "#/task-inbox/go"],
    ["roee", "approval", "#/c/c1"],
    ["claude", "task", "#/task-inbox/line"],
    ["claude", "task", "#/task-inbox/run"],
  ]);
  assert.equal(waitsSummary(items), "5 wait on you, Claude Code has 2 in line");
});

test("an empty list says nothing waits", () => {
  assert.equal(waitsSummary(groupWaits({})), "Nothing waits on you");
});

test("a plain question keeps its words and choices, so it can be answered where it is listed", () => {
  const [q] = groupWaits({ questions: [{ conversationId: "c1", title: "Chat", at: "2026-12-25T09:00:00Z", ask: { questionId: "q1", question: "Which branch?", options: ["main", "release"] } }] });
  assert.deepEqual(q?.ask, { conversationId: "c1", questionId: "q1", question: "Which branch?", options: ["main", "release"] });
});

test("partial work Claude ordered or ran is in its line; held, rule-stopped and the owner's own stay the owner's", () => {
  const who = (extra: Partial<WaitTaskLike>, runBy = "codex") => groupWaits({ tasks: [task("t", "partial", runBy, extra)] })[0]?.who;
  assert.equal(who({ from: "claude" }), "claude");
  assert.equal(who({ from: "roee" }, "claude"), "claude");
  assert.equal(who({ from: "roee" }), "roee");
  assert.equal(who({ from: "claude", note: "Held for you: needs an install" }), "roee");
  assert.equal(who({ from: "claude", note: "Fix first: x. privacy guard stopped it" }), "roee");
  assert.equal(who({ from: "claude", note: "Not committed or pushed: paths." }), "roee");
  assert.equal(who({ from: "claude", ownerReview: { decision: "rejected", at: 2, by: "pc" }, endedAt: 1 }), undefined);
});
