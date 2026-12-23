import assert from "node:assert/strict";
import { test } from "node:test";
import { isDesignTask } from "@kesher/shared";
import { CODE_EXECUTORS, findRecentTwin, keepDesignWaiting, revivePolicyFailedDesigns } from "./design-guard.js";

const GUARD = "Not sent to Gemini code: only low-risk tasks go to services that may train.";

test("a design task on a code executor goes back to waiting, not failed", () => {
  const t = { id: "r-1", kind: "design", status: "running", runBy: "gemini-code" };
  assert.equal(keepDesignWaiting(t), true);
  assert.equal(t.status, "waiting");
  assert.equal(t.runBy, "antigravity");
  assert.ok(CODE_EXECUTORS.has("gemini-code") && CODE_EXECUTORS.has("local"));
  assert.equal(keepDesignWaiting({ id: "r-2", kind: "code", status: "running" }), false);
});

test("migration: only design tasks failed by the guard move back, each id once", () => {
  const tasks = [
    { id: "a", kind: "design", status: "failed", note: GUARD, runBy: "gemini-code", endedAt: 5 },
    { id: "a", kind: "design", status: "failed", note: GUARD },
    { id: "b", kind: "design", status: "failed", note: "Something else broke." },
    { id: "c", kind: "code", status: "failed", note: GUARD },
  ];
  assert.deepEqual(revivePolicyFailedDesigns(tasks), ["a"]);
  assert.equal(tasks[0]!.status, "waiting");
  assert.equal(tasks[0]!.endedAt, undefined);
  assert.equal(tasks[2]!.status, "failed");
  assert.equal(tasks[3]!.status, "failed");
});

test("a code task about the Designs tab is not a design task", () => {
  assert.equal(isDesignTask({ title: "Fix the Designs tab count", goal: "the count in the Designs tab is wrong" }), false);
  assert.equal(isDesignTask({ title: "תיקון בלשונית העיצובים", goal: "המספר בלשונית העיצובים שגוי" }), false);
  assert.equal(isDesignTask({ title: "עיצוב מסך למחקרים", goal: "x" }), true);
});

test("the same title within 10 minutes is the same task", () => {
  const now = 1_000_000_000;
  const tasks = [{ id: "r-18", title: "Fix the thing", addedAt: now - 5 * 60_000 }, { id: "old", title: "Old one", addedAt: now - 20 * 60_000 }];
  assert.equal(findRecentTwin(tasks, "  fix  the thing ", now)?.id, "r-18");
  assert.equal(findRecentTwin(tasks, "Old one", now), undefined);
  assert.equal(findRecentTwin(tasks, "Other", now), undefined);
});
