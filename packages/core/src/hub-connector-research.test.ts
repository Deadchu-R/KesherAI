import { test } from "node:test";
import assert from "node:assert/strict";
import type { InboxTaskView } from "@kesher/shared";
import { ConnectorDesk, kindOf, type ConnectorDeps } from "./hub-connector.js";

const base = { risk: "medium", base: "origin/main", allowedPaths: [], forbiddenPaths: [], check: "", maxMinutes: 30, maxFiles: 15, goal: "g", from: "claude" };

/** A research, a deep research, a design, a code, a plain and a running task. */
function tasks(): InboxTaskView[] {
  return [
    { ...base, id: "t-res", title: "Repo Map with Tree-sitter", executor: "gemini", runBy: "gemini", status: "waiting", kind: "research" },
    { ...base, id: "t-deep", title: "Market landscape", executor: "gemini", runBy: "gemini", status: "waiting", kind: "research" },
    { ...base, id: "t-des", title: "עיצוב: ModelMenu", executor: "antigravity", runBy: "antigravity", status: "waiting", kind: "design" },
    { ...base, id: "t-code", title: "Fix x", executor: "local", runBy: "local", status: "waiting", kind: "code" },
    { ...base, id: "t-plain", title: "Tidy", executor: "local", runBy: "local", status: "waiting" },
    { ...base, id: "t-run", title: "Busy", executor: "opencode", runBy: "opencode", status: "running", startedAt: 1 },
    { ...base, id: "t-done", title: "Old", executor: "local", runBy: "local", status: "done", endedAt: 2 },
  ] as unknown as InboxTaskView[];
}

function desk(extra: Partial<ConnectorDeps> = {}) {
  const did: string[] = [];
  const deps: ConnectorDeps = {
    inboxTasks: async () => tasks(),
    inboxCommand: async (action, taskId) => (did.push(`${action} ${taskId}`), { ok: true, text: "Cancelled." }),
    researchModes: async () => [{ id: 15, ref: "inbox:t-res", deep: false }, { id: 16, ref: "inbox:t-deep", deep: true }],
    moveResearch: async (ref, deep) => (did.push(`move ${ref} ${deep}`), { id: 15, title: "KesherAI#15 Repo Map", deep }),
    cancelResearch: async (id) => void did.push(`cancel-research ${id}`),
    ...extra,
  };
  return { d: new ConnectorDesk(deps, () => 10_000, { home: "/home/someone", username: "someone" }), did };
}

test("connector kinds: every task row says what it is, deep research apart from research, and the kind filter works", async () => {
  const { d } = desk();
  const all = await d.answer({ queryId: "q", op: "tasks" }, true);
  assert.deepEqual(all.tasks!.map((t) => `${t.taskId}:${t.kind}`), ["t-res:research", "t-deep:deep-research", "t-des:design", "t-code:code", "t-plain:task", "t-run:task", "t-done:task"]);
  assert.deepEqual((await d.answer({ queryId: "q", op: "tasks", taskKind: "deep-research" }, true)).tasks!.map((t) => t.taskId), ["t-deep"]);
  assert.deepEqual((await d.answer({ queryId: "q", op: "tasks", taskKind: "design" }, true)).tasks!.map((t) => t.taskId), ["t-des"]);
  assert.equal((await d.answer({ queryId: "q", op: "task", taskId: "t-deep" }, true)).task!.kind, "deep-research");
  assert.equal(kindOf({ id: "x", title: "t" }, []), "task");
});

test("kesher_research_move on the desk: moves by number or inbox id, keeps the number, and says why when refused", async () => {
  const { d, did } = desk();
  const a = await d.answer({ queryId: "q", op: "research-move", taskId: "15", deep: true }, true);
  assert.equal(a.ok, true);
  assert.match(a.text!, /KesherAI#15 is now in Deep Research \(same number\)/);
  assert.deepEqual(did, ["move 15 true"]);
  const refused = await desk({ moveResearch: async () => { throw new Error("The prompt was already sent; it cannot change mode."); } }).d.answer({ queryId: "q", op: "research-move", taskId: "15", deep: false }, true);
  assert.equal(refused.ok, false);
  assert.match(refused.text!, /already sent/);
  assert.equal((await d.answer({ queryId: "q", op: "research-move", taskId: "15", deep: true }, false)).ok, false, "off while the opt-in is off");
});

test("kesher_cancel on the desk: waiting tasks and unsent research cancel; running needs confirm; ended and unknown are refused", async () => {
  const { d, did } = desk();
  assert.equal((await d.answer({ queryId: "q", op: "cancel", taskId: "t-plain" }, true)).ok, true);
  assert.deepEqual(did, ["inbox-cancel t-plain"]);
  const running = await d.answer({ queryId: "q", op: "cancel", taskId: "t-run" }, true);
  assert.equal(running.ok, false);
  assert.match(running.text!, /confirm: true/);
  assert.equal(did.length, 1, "a running task was not stopped");
  assert.equal((await d.answer({ queryId: "q", op: "cancel", taskId: "t-run", confirm: true }, true)).ok, true);
  assert.equal(did[1], "inbox-cancel t-run");
  assert.match((await d.answer({ queryId: "q", op: "cancel", taskId: "t-done" }, true)).text!, /already ended/);
  const r = await d.answer({ queryId: "q", op: "cancel", taskId: "16" }, true);
  assert.equal(r.ok, true);
  assert.equal(did[2], "cancel-research 16");
  const sent = await desk({ cancelResearch: async () => { throw new Error("Cannot cancel a prompt that was already sent, scheduled or done."); } }).d.answer({ queryId: "q", op: "cancel", taskId: "16" }, true);
  assert.equal(sent.ok, false);
  assert.match((await d.answer({ queryId: "q", op: "cancel", taskId: "nope" }, true)).text!, /no task or waiting research/);
  assert.equal((await d.answer({ queryId: "q", op: "cancel", taskId: "t-plain" }, false)).ok, false, "off while the opt-in is off");
});
