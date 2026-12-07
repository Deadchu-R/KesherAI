import { test } from "node:test";
import assert from "node:assert/strict";
import { groupRunsByTask, oldRunTitle, runState, runStepsOf, safeRunLines, safeRunViews, taskProgress, type RunView, type TaskProgressInput } from "./runs.js";
import { describeStep, estimateTaskSteps } from "./task-steps.js";

test("old run chat titles: the inbox's lanes only", () => {
  assert.deepEqual(oldRunTitle("◈ OpenCode Go · Fix · the login"), { executor: "opencode", task: "Fix · the login" });
  assert.deepEqual(oldRunTitle("👻 GhostCLI · Tests"), { executor: "ghostcli", task: "Tests" });
  assert.equal(oldRunTitle("◈ notes"), undefined);
  assert.equal(oldRunTitle("👻 ghost story · part 2"), undefined);
  assert.equal(oldRunTitle("Plain chat"), undefined);
});

test("runs grouped by task: the newest run is the row, the earlier attempts nest inside, no-task runs stay alone", () => {
  const run = (id: string, taskId?: string) => ({ id, ...(taskId ? { taskId } : {}) }) as unknown as RunView;
  const groups = groupRunsByTask([run("a3", "t1"), run("solo"), run("b1", "t2"), run("a2", "t1"), run("a1", "t1"), run("solo2")]);
  assert.deepEqual(groups.map((g) => [g.head.id, g.attempts.map((x) => x.id)]), [["a3", ["a2", "a1"]], ["solo", []], ["b1", []], ["solo2", []]]);
  assert.deepEqual(groupRunsByTask([]), []);
});

test("a run's state: approval first, then the task's outcome, else its own mark", () => {
  assert.equal(runState({ status: "working" }, {}), "working");
  assert.equal(runState({ status: "working" }, { approval: true }), "approval");
  assert.equal(runState({ status: "working" }, { task: "needs-approval" }), "approval");
  assert.equal(runState({ status: "done" }, { task: "failed" }), "failed");
  assert.equal(runState({ status: "working" }, { task: "done" }), "done");
  assert.equal(runState({ status: "working" }, { task: "waiting" }), "failed");
  assert.equal(runState({ status: "done" }, { task: "running" }), "done");
  assert.equal(runState({ status: "failed" }, {}), "failed");
});

const todo = (states: ("pending" | "in_progress" | "done")[], active?: string) => ({
  type: "todo",
  items: states.map((state, i) => ({ id: String(i + 1), title: `Step ${i + 1}`, state, ...(state === "in_progress" && active ? { activeForm: active } : {}) })),
});

test("a run's steps: the agent's newest todo list, counted, with the step in progress", () => {
  assert.equal(runStepsOf([]), undefined);
  assert.equal(runStepsOf([{ type: "user" }, { type: "todo", items: [] }]), undefined);
  const old = todo(["done", "pending"]);
  assert.deepEqual(runStepsOf([old, { type: "user" }, todo(["done", "done", "in_progress", "pending"], "Writing the tests")]), { done: 2, total: 4, current: "Writing the tests" });
  // No active form: the title. Nothing in progress: no current step.
  assert.deepEqual(runStepsOf([todo(["done", "in_progress"])]), { done: 1, total: 2, current: "Step 2" });
  assert.deepEqual(runStepsOf([todo(["done", "done"])]), { done: 2, total: 2 });
  assert.equal(runStepsOf([todo(["in_progress"], "x".repeat(500))])!.current!.length, 120);
});

const task = (o: Partial<TaskProgressInput> = {}): TaskProgressInput => ({ runBy: "opencode", maxFiles: 3, goal: "Fix the bug", check: "pnpm test", status: "running", ...o });

test("a task's steps meter: the run's own list wins and is exact", () => {
  const p = taskProgress(task({ steps: 9 }), { steps: { done: 3, total: 4, current: "Writing the tests" } }, false)!;
  assert.deepEqual(p, { done: 3, total: 4, exact: true, pct: 75, current: "Writing the tests", live: true });
  // Finished: no current step, the bar is full; a count past the total is capped.
  assert.deepEqual(taskProgress(task({ status: "done" }), { steps: { done: 5, total: 4, current: "x" } }, false), { done: 4, total: 4, exact: true, pct: 100, live: false });
  // Waiting on an approval still counts as live.
  assert.equal(taskProgress(task({ status: "needs-approval" }), { steps: { done: 1, total: 2 } }, true)!.live, true);
});

test("a task's steps meter: without a list, tool steps against the estimate", () => {
  const est = estimateTaskSteps(task());
  assert.deepEqual(taskProgress(task({ status: "waiting" }), undefined, false), { done: 0, total: est, exact: false, pct: 0, live: false });
  const running = taskProgress(task({ steps: 2, stepLog: [{ tool: "read_file", target: "a.ts", at: 1, error: false }] }), undefined, false)!;
  assert.equal(running.exact, false);
  assert.equal(running.pct, Math.round((2 / est) * 100));
  assert.equal(running.current, "Reading a.ts");
  // Past the estimate the bar stops at 95 until the task is done.
  assert.equal(taskProgress(task({ steps: est * 3 }), undefined, false)!.pct, 95);
  assert.deepEqual(taskProgress(task({ status: "done", steps: 7 }), undefined, false), { done: 7, total: 7, exact: true, pct: 100, live: false });
  // A run with an empty list falls back to the estimate.
  assert.equal(taskProgress(task(), { steps: { done: 0, total: 0 } }, false)!.exact, false);
});

test("a task's steps meter: nothing for a task that will not run", () => {
  assert.equal(taskProgress(task({ status: "skipped" }), undefined, false), undefined);
  assert.equal(taskProgress(task({ status: "declined" }), { steps: { done: 1, total: 2 } }, false), undefined);
});

test("safeRunViews: a run without its model, with nulls or a new state reads in the shape the page draws", () => {
  const full = { id: "r1", conversationId: "c1", title: "T", executor: "opencode", model: "opencode-go/m", taskId: "t1", branch: "b", state: "working", startedAt: 1, endedAt: 2, lastStep: { tool: "edit_file", target: "a.ts", at: 1, error: true, reason: "x", fail: { side: "agent", code: "loop" } }, steps: { done: 1, total: 3, current: "c" }, failure: { side: "provider", code: "quota" }, updatedAt: "2026-12-07" };
  const odd = [null, undefined, "", 5, [], {}, "brand-new"];
  const raw: unknown[] = [full, null, "x", {}, { id: "" }, { id: "bare" }, ...Object.keys(full).flatMap((k) => odd.map((v, i) => ({ ...full, id: `${k}-${i}`, [k]: v })))];
  const runs = safeRunViews(raw);
  assert.ok(runs.length > 50);
  assert.ok(!runs.some((r) => r.id === "" || r.id === "x"));
  for (const r of runs) {
    assert.equal(typeof r.model.split("/").pop(), "string");
    assert.ok(["working", "approval", "done", "failed"].includes(r.state));
    assert.equal(typeof r.title, "string");
    if (r.lastStep) assert.equal(typeof describeStep(r.lastStep, true), "string");
  }
  assert.equal(safeRunViews([{ id: "n", state: "brand-new" }])[0]!.state, "failed");
  assert.deepEqual(safeRunViews({ runs: [] }), []);
  assert.ok(groupRunsByTask(runs).length > 0);
  assert.deepEqual(safeRunLines([{ role: "tool", text: "a" }, { role: "new", text: "b" }, { text: null }, null, "x"]), [{ role: "tool", text: "a" }, { role: "assistant", text: "b" }]);
  assert.deepEqual(safeRunLines(undefined), []);
});
