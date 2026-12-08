import assert from "node:assert/strict";
import { test } from "node:test";
import { updateWaitsLine, updateWaitsOf, updateWaitStopPath, updateWaitText, type UpdateWaitFacts } from "./update-waits.js";

const none: UpdateWaitFacts = { chats: [], downloads: [], updating: false, study: 0, engineBusy: 0, builds: [] };

test("update waits: free when nothing runs, builds never hold", () => {
  const w = updateWaitsOf({ ...none, builds: [{ key: "unreal-package:C:\\p:android", since: 5 }] }, 10);
  assert.equal(w.holding, 0);
  assert.equal(w.canForce, true);
  assert.deepEqual(w.items, [{ kind: "build", name: "unreal-package", since: 5, holds: false, forceable: true }]);
  assert.equal(updateWaitsLine(w, false), "");
});

test("update waits: names every kind, holding first; an install already running cannot be forced", () => {
  const w = updateWaitsOf({
    ...none,
    chats: [{ name: "Plan", status: "waiting" }, { name: "Fix the hub", status: "running", since: 1 }],
    selfWork: { goal: "t26 tests" },
    downloads: [{ label: "qwen.gguf" }],
    agentTask: { title: "Research 12" },
    study: 2,
    engineBusy: 1,
    updating: true,
  }, 0);
  assert.deepEqual(w.items.map((i) => i.kind), ["chat", "self-work", "download", "agent", "study", "engine", "update", "waiting-chat"]);
  assert.equal(w.holding, 7);
  assert.equal(w.canForce, false);
  assert.equal(updateWaitText(w.items[0]!, false).what, "Chat working: Fix the hub");
  assert.equal(updateWaitText(w.items[4]!, true).what, "לימודים (2 קריאות)");
  assert.equal(updateWaitsLine(w, false, 2), "Chat working: Fix the hub · Self-work running: t26 tests +5");
});

test("update waits: a game never shows and never holds (games must not affect updates)", () => {
  // Older callers may still send gameMode: it is ignored.
  const w = updateWaitsOf({ ...none, gameMode: true } as UpdateWaitFacts, 0);
  assert.equal(w.items.length, 0);
  assert.equal(w.holding, 0);
});

test("update waits: idle chats that only wait for the user are listed by name but do not hold", () => {
  const chats = ["A", "B", "C", "D"].map((name) => ({ id: name.toLowerCase(), name, status: "waiting" as const, since: 0 }));
  const w = updateWaitsOf({ ...none, chats }, 10);
  assert.equal(w.holding, 0);
  assert.deepEqual(w.items.map((i) => [i.kind, i.name, i.holds]), [["waiting-chat", "A", false], ["waiting-chat", "B", false], ["waiting-chat", "C", false], ["waiting-chat", "D", false]]);
  assert.equal(updateWaitsLine(w, true), "");
  assert.match(updateWaitText(w.items[0]!, false).why, /Does not hold/);
});

test("update waits: self-work in its own process keeps going and does not hold", () => {
  const w = updateWaitsOf({ ...none, selfWork: { goal: "g", ownProcess: true } }, 0);
  assert.equal(w.holding, 0);
  assert.match(updateWaitText(w.items[0]!, true).why, /לא מעכבת/);
  assert.equal(updateWaitStopPath(w.items[0]!), undefined);
});

test("update waits: each named blocker has its own Stop", () => {
  const w = updateWaitsOf({ ...none, chats: [{ id: "c/1", name: "x", status: "running" }], downloads: [{ id: "d1", label: "m.gguf" }], agentTask: { id: "t1", title: "T" }, selfWork: {}, study: 1 }, 0);
  assert.deepEqual(w.items.map(updateWaitStopPath), ["/api/conversations/c%2F1/stop", "/api/self-work/stop", "/api/downloads/d1/pause", "/api/task-inbox/tasks/t1/stop", undefined]);
});

test("update waits: long names are cut, long lists are counted", () => {
  const chats = Array.from({ length: 10 }, (_, i) => ({ name: `c${i} ${"x".repeat(200)}`, status: "running" as const }));
  const w = updateWaitsOf({ ...none, chats }, 0);
  assert.equal(w.items.length, 9);
  assert.ok(w.items.every((i) => !i.name || i.name.length <= 80));
  assert.equal(updateWaitText(w.items[8]!, false).what, "Chat working (2 more)");
  for (const i of w.items) for (const he of [true, false]) assert.ok(updateWaitText(i, he).why.length > 0);
});

test("update waits: a local run (picture, video, music, 3D) holds and may be forced, in both languages", () => {
  const w = updateWaitsOf({ ...none, localRuns: [{ kind: "music", since: 3 }, { kind: "video" }] }, 10);
  assert.deepEqual(w.items.map((i) => [i.kind, i.name, i.holds, i.forceable]), [["local-run", "music", true, true], ["local-run", "video", true, true]]);
  assert.equal(w.holding, 2);
  assert.equal(w.canForce, true);
  assert.match(updateWaitText(w.items[0]!, false).what, /making music/);
  assert.match(updateWaitText(w.items[1]!, true).what, /סרטון/);
  // Older servers send no localRuns: nothing changes.
  assert.equal(updateWaitsOf(none, 10).holding, 0);
});
