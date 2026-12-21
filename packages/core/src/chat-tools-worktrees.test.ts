import { test } from "node:test";
import assert from "node:assert/strict";
import { worktreeChatTools, cleanupText } from "./chat-tools-worktrees.js";
import type { CleanupResult } from "./worktree-cleanup.js";

const result = (dryRun: boolean): CleanupResult => ({ at: 1, dryRun, kept: 2, removed: [{ path: "/w/gcli-r-20261215-1-1", branch: "task/x", reason: "merged" }] });

test("worktree_cleanup: previews by default, removes only on action clean, and asks first only then", async () => {
  const calls: boolean[] = [];
  const [tool] = worktreeChatTools({ cleanup: async (dry) => (calls.push(dry), result(dry)) });
  assert.equal(tool!.askFirst?.({}), undefined);
  assert.equal(tool!.askFirst?.({ action: "preview" }), undefined);
  assert.match(tool!.askFirst?.({ action: "clean" }) ?? "", /Remove the merged/);
  assert.match((await tool!.run({}, {} as never)).output, /^Would remove 1 worktrees \(2 kept\):\n- gcli-r-20261215-1-1 \(task\/x\): merged/);
  assert.match((await tool!.run({ action: "clean" }, {} as never)).output, /^Removed 1/);
  assert.deepEqual(calls, [true, false]);
  await assert.rejects(tool!.run({ action: "wipe" }, {} as never), /preview/);
});

test("worktree_cleanup: nothing to clean", () => {
  assert.match(cleanupText({ at: 1, dryRun: true, kept: 3, removed: [] }), /^Nothing to clean: 3 worktrees kept/);
});
