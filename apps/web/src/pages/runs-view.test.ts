import { test } from "node:test";
import assert from "node:assert/strict";
import type { RunView } from "@kesher/shared";
import { groupRuns, runsUrl } from "./runs-view";

/** One run of the fixture list; the list is given newest first, like GET /api/runs returns it. */
const run = (id: string, taskId?: string): RunView => ({
  id,
  conversationId: `c-${id}`,
  title: "Fix the thing",
  executor: taskId ? "opencode" : "ghostcli",
  model: "free/model",
  ...(taskId ? { taskId } : {}),
  state: "done",
  startedAt: 1_000,
  updatedAt: "2026-11-30T00:00:00.000Z",
});

test("groupRuns: runs of one task become one group with the newest attempt on top", () => {
  const groups = groupRuns([run("newest", "t1"), run("middle", "t1"), run("oldest", "t1")]);
  assert.equal(groups.length, 1);
  assert.equal(groups[0]!.head.id, "newest");
  assert.deepEqual(groups[0]!.attempts.map((r) => r.id), ["newest", "middle", "oldest"]);
});

test("groupRuns: groups stay apart, and a run without a task stays a single row", () => {
  const groups = groupRuns([run("b2", "t2"), run("solo"), run("b1", "t2")]);
  // b2 and b1 are one task's attempts; "solo" (no task) is a row of its own.
  assert.equal(groups.length, 2);
  assert.deepEqual(groups.map((g) => g.head.id), ["b2", "solo"]);
  assert.deepEqual(groups.map((g) => g.attempts.length), [2, 1]);
  assert.equal(groups[1]!.attempts[0]!.id, "solo");
});

test("groupRuns: an empty list gives no rows", () => {
  assert.deepEqual(groupRuns([]), []);
});

test("runsUrl: the archived runs need archived=1", () => {
  assert.equal(runsUrl(false), "/api/runs?limit=200");
  assert.equal(runsUrl(true), "/api/runs?limit=200&archived=1");
});
