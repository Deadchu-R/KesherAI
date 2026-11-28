import { test } from "node:test";
import assert from "node:assert/strict";
import { oldRunTitle, runState } from "./runs.js";

test("old run chat titles: the inbox's lanes only", () => {
  assert.deepEqual(oldRunTitle("◈ OpenCode Go · Fix · the login"), { executor: "opencode", task: "Fix · the login" });
  assert.deepEqual(oldRunTitle("👻 GhostCLI · Tests"), { executor: "ghostcli", task: "Tests" });
  assert.equal(oldRunTitle("◈ notes"), undefined);
  assert.equal(oldRunTitle("👻 ghost story · part 2"), undefined);
  assert.equal(oldRunTitle("Plain chat"), undefined);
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
