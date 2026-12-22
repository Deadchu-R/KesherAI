import { test } from "node:test";
import assert from "node:assert/strict";
import { worktreeChatTools, cleanupText } from "./chat-tools-worktrees.js";
import type { CleanupResult } from "./worktree-cleanup.js";

const result = (dryRun: boolean): CleanupResult => ({ at: 1, dryRun, kept: 2, removed: [{ path: "/w/gcli-r-20261215-1-1", branch: "task/x", reason: "merged" }] });

test("worktree_cleanup: previews by default, removes only on action clean, and asks first only then", async () => {
  const calls: boolean[] = [];
  const [tool] = worktreeChatTools({ cleanup: async (dry) => (calls.push(dry), result(dry)), recover: async (b) => ({ ok: true, branch: b, path: "/w/r", from: "local" }) });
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

test("worktree_cleanup: recover asks first, needs a branch and reports the result", async () => {
  const [tool] = worktreeChatTools({ cleanup: async (d) => result(d), recover: async (b) => (b === "gone" ? { ok: false, branch: b, reason: "the branch no longer exists" } : { ok: true, branch: b, path: "/w/r", from: "remote" }) });
  assert.match(tool!.askFirst?.({ action: "recover", branch: "task/x" }) ?? "", /task\/x/);
  assert.match((await tool!.run({ action: "recover", branch: "task/x" }, {} as never)).output, /^Recovered task\/x \(from remote\) into \/w\/r/);
  assert.match((await tool!.run({ action: "recover", branch: "gone" }, {} as never)).output, /^Not recovered \(gone\): the branch no longer exists/);
  await assert.rejects(tool!.run({ action: "recover" }, {} as never), /branch is required/);
});

test("worktree_cleanup: the preview also says what the last run removed", async () => {
  const last = { at: Date.UTC(2026, 11, 22, 3), removed: 3, merged: 2, empty: 1, duplicate: 0, kept: 5 };
  const [tool] = worktreeChatTools({ cleanup: async (d) => result(d), recover: async (b) => ({ ok: true, branch: b, path: "/w/r", from: "local" }), last: () => last });
  assert.match((await tool!.run({}, {} as never)).output, /Last automatic run 2026-12-22T03:00:00\.000Z: removed 3 \(2 merged, 1 empty, 0 duplicate\), kept 5\./);
  assert.doesNotMatch((await tool!.run({ action: "clean" }, {} as never)).output, /Last automatic run/);
});
