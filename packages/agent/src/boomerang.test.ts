import assert from "node:assert/strict";
import { test } from "node:test";
import { boomerangForParent, validateBoomerang } from "./boomerang.js";

test("rejects malformed completions", () => {
  for (const bad of [null, "x", [], {}, { summary: " ", changed_files: [] }, { summary: "s" }, { summary: "s", changed_files: "a.ts" },
    { summary: "s", changed_files: ["../x.ts"] }, { summary: "s", changed_files: ["/etc/p"] }, { summary: "s", changed_files: [1] },
    { summary: "s", changed_files: [], status: "maybe" }]) {
    assert.equal(validateBoomerang(bad, "t1").ok, false);
  }
});

test("keeps only summary, files and metadata for the parent", () => {
  const v = validateBoomerang({ summary: " did it ", changed_files: ["a.ts", "a.ts", "b/c.ts"], transcript: "SECRET long log" }, "t1");
  assert.ok(v.ok);
  if (!v.ok) return;
  assert.deepEqual(v.result, { summary: "did it", changedFiles: ["a.ts", "b/c.ts"], metadata: { taskId: "t1", status: "done" } });
  const text = boomerangForParent(v.result);
  assert.ok(!text.includes("SECRET"));
  assert.ok(text.includes("did it") && text.includes("- b/c.ts") && text.includes("t1"));
});
