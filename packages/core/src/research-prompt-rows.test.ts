import { test } from "node:test";
import assert from "node:assert/strict";
import { promptOnlyRows } from "./research-prompt-rows.js";

test("a reader prompt with no inbox task is listed once with its number", () => {
  const rows = promptOnlyRows([{ id: 7, deep: false, title: "Topic", status: "not-sent" }], new Set());
  assert.equal(rows.length, 1);
  assert.match(rows[0]!.title, /^KesherAI#7 /);
  assert.equal(rows[0]!.state, "waiting");
});

test("a prompt linked to a listed inbox task is not repeated", () => {
  assert.equal(promptOnlyRows([{ id: 3, ref: "inbox:t1", deep: false, title: "x" }], new Set(["t1"])).length, 0);
  assert.equal(promptOnlyRows([{ id: 3, ref: "inbox:t1", deep: false, title: "x" }], new Set()).length, 1);
});

test("states, deep mode and report file name", () => {
  const rows = promptOnlyRows([{ id: 2, deep: true, title: "a", status: "sent" }, { id: 1, deep: false, title: "b", status: "done", file: "out/rep.md" }], new Set());
  assert.deepEqual(rows.map((r) => r.promptId), [1, 2]);
  assert.equal(rows[0]!.state, "done");
  assert.equal(rows[0]!.reportFile, "rep.md");
  assert.equal(rows[1]!.state, "running");
  assert.equal(rows[1]!.kind, "deep-research");
});
