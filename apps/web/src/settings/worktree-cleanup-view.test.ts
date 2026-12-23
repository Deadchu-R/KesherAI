import { test } from "node:test";
import assert from "node:assert/strict";
import { cleanupHead, cleanupReason } from "./worktree-cleanup-view.js";

test("cleanupHead: nothing, preview and done, in both languages", () => {
  const one = [{ name: "a", reason: "merged" as const }];
  assert.equal(cleanupHead({ dryRun: true, kept: 3, removed: [] }, false), "Nothing to clean (3 kept).");
  assert.equal(cleanupHead({ dryRun: true, kept: 2, removed: one }, false), "1 can be removed (2 stay):");
  assert.equal(cleanupHead({ dryRun: false, kept: 2, removed: one }, false), "Removed 1 (2 kept):");
  assert.ok(cleanupHead({ dryRun: false, kept: 2, removed: one }, true).startsWith("הוסרו 1"));
  assert.equal(cleanupReason("duplicate", false), "duplicate");
});
