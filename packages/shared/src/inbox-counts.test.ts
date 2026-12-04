import assert from "node:assert/strict";
import { test } from "node:test";
import { inboxCounts } from "./inbox-counts.js";

test("counts open tasks, per category, and waiting research split into regular and deep", () => {
  const c = inboxCounts(
    [
      { status: "waiting", category: "0a" },
      { status: "queued", category: "0a", kind: "code" },
      { status: "running", category: "3" },
      { status: "deferred-quota" },
      { status: "done", category: "0a" },
      { status: "needs-approval", category: "3" },
      { status: "waiting", category: "bogus" },
      { status: "running", runBy: "gemini-chat" },
      { status: "done", runBy: "gemini-chat" },
    ],
    [{ status: "not-sent" }, { status: "sent", deep: true }, { status: "scheduled" }, { status: "done", deep: true }],
  );
  assert.equal(c.gcode, 1);
  assert.equal(c.tasks, 6);
  assert.equal(c.code, 1);
  assert.deepEqual(c.categories, { "0a": 2, "3": 1 });
  assert.equal(c.research, 2);
  assert.equal(c.deep, 1);
});

test("no prompts and no tasks give zeros", () => {
  assert.deepEqual(inboxCounts([]), { tasks: 0, research: 0, deep: 0, code: 0, gcode: 0, categories: {} });
});
