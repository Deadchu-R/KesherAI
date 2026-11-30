import { test } from "node:test";
import assert from "node:assert/strict";
import type { RunView } from "@kesher/shared";
import { groupRuns, runsListUrl } from "./runs-group.js";

/** One run as GET /api/runs lists it, for the grouping tests. */
function run(id: string, startedAt: number, taskId?: string): RunView {
  return {
    id,
    conversationId: id,
    title: "task",
    executor: "opencode",
    model: "m",
    ...(taskId ? { taskId } : {}),
    state: "done",
    startedAt,
    updatedAt: new Date(startedAt).toISOString(),
  };
}

test("runs of one task are one group, newest attempt first", () => {
  const groups = groupRuns([run("a", 300, "t1"), run("b", 100, "t1")]);
  assert.equal(groups.length, 1);
  assert.deepEqual(
    groups[0]!.map((r) => r.id),
    ["a", "b"],
  );
});

test("the groups come newest first", () => {
  const groups = groupRuns([run("a", 100, "t1"), run("b", 300, "t2"), run("c", 200, "t3")]);
  assert.deepEqual(
    groups.map((g) => g[0]!.id),
    ["b", "c", "a"],
  );
});

test("runs without a taskId stay single rows", () => {
  const groups = groupRuns([run("a", 300), run("b", 200), run("c", 100, "t1"), run("d", 50, "t1")]);
  assert.deepEqual(
    groups.map((g) => g.length),
    [1, 1, 2],
  );
  assert.deepEqual(
    groups.map((g) => g[0]!.id),
    ["a", "b", "c"],
  );
});

test("the archived toggle builds the archived list URL", () => {
  assert.equal(runsListUrl(false), "/api/runs?limit=200");
  assert.equal(runsListUrl(true), "/api/runs?limit=200&archived=1");
});
