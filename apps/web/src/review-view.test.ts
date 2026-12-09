import assert from "node:assert/strict";
import { test } from "node:test";
import { decisionLine, diffLineClass, fileStatusWord, reviewFromResult, reviewTaskId } from "./review-view";

test("diff lines get their class, a file its status word, an answer its line", () => {
  assert.deepEqual(["@@ -1 +1 @@", "+a", "-b", " c", ""].map(diffLineClass), ["dh", "dp", "dm", "", ""]);
  assert.equal(fileStatusWord({ status: "added", binary: true }, false), "binary, not shown");
  assert.equal(fileStatusWord({ status: "renamed", binary: false }, true), "שונה שם");
  assert.equal(decisionLine({ decision: "changes", note: "blue" }, false), "Asked for changes: blue");
  assert.equal(decisionLine({ decision: "approved" }, true), "אושר");
});

test("the chat item carries only a safe task id", () => {
  const ok = reviewFromResult("task_review_status", true, { surface: { kind: "task-review", data: { taskId: "c-20261209-01" } } } as never);
  assert.equal(ok?.id, "review-c-20261209-01");
  assert.equal(reviewTaskId(ok?.data), "c-20261209-01");
  assert.equal(reviewFromResult("task_review_status", true, { surface: { kind: "task-review", data: { taskId: "../x" } } } as never), undefined);
  assert.equal(reviewFromResult("other", true, { surface: { kind: "task-review", data: { taskId: "a" } } } as never), undefined);
  assert.equal(reviewTaskId("{"), undefined);
});
