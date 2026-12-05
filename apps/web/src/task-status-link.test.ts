import { test } from "node:test";
import assert from "node:assert/strict";
import { statusPillHref } from "./task-status-link";

test("the status pill opens the run when there is one, else the task", () => {
  assert.equal(statusPillHref("t-1", "run 9"), "#/runs/run%209");
  assert.equal(statusPillHref("t-1"), "#/task-inbox/t-1");
  assert.equal(statusPillHref("t-1", null), "#/task-inbox/t-1");
  assert.equal(statusPillHref("t-1", ""), "#/task-inbox/t-1");
});
