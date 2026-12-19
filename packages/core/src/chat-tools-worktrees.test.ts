import assert from "node:assert/strict";
import { test } from "node:test";
import { groupOfTool, groupsByWords, NOT_FROM_TELEGRAM } from "./chat-tool-groups.js";
import { worktreeChatTools } from "./chat-tools-worktrees.js";
import type { SweptWorktree } from "./session-worktrees.js";

const W: SweptWorktree[] = [
  { path: "/data/worktrees/proj/gcli-r-20261201-01-1", branch: "gcli/r-20261201-01" },
  { path: "/data/worktrees/proj/old-folder", orphan: true },
  { path: "/data/worktrees/proj/codex-r-20261202-02-1", deps: true },
];

function rig(o: { last?: boolean; running?: boolean; busy?: boolean } = {}) {
  let runs = 0;
  const [tool] = worktreeChatTools({
    async status() {
      return { wouldRemove: W, ...(o.last ? { last: { at: Date.UTC(2026, 11, 19, 9), removed: W.slice(0, 1) } } : {}), running: !!o.running };
    },
    async run() {
      runs++;
      return o.busy ? { removed: [], busy: true } : { removed: W, busy: false };
    },
  });
  return { tool: tool!, runs: () => runs };
}

test("worktree_cleanup show lists what would go by folder name only, and the last run", async () => {
  const { tool, runs } = rig({ last: true });
  assert.equal(tool.askFirst!({ action: "show" }), undefined);
  const out = (await tool.run({ action: "show" }, undefined as never)).output;
  assert.match(out, /Would remove now: 3/);
  assert.match(out, /gcli-r-20261201-01-1 \(gcli\/r-20261201-01\): the whole worktree/);
  assert.match(out, /old-folder: leftover folder/);
  assert.match(out, /codex-r-20261202-02-1: packages only/);
  assert.match(out, /Last run 2026-12-19T09:00:00.000Z: 1 removed/);
  assert.doesNotMatch(out, /\/data\/worktrees/);
  assert.equal(runs(), 0);
  assert.match((await rig().tool.run({ action: "show" }, undefined as never)).output, /No run since KesherAI started/);
  assert.match((await rig({ running: true }).tool.run({ action: "show" }, undefined as never)).output, /running now/);
});

test("worktree_cleanup run asks first, then cleans once", async () => {
  const r = rig();
  assert.match(r.tool.askFirst!({ action: "run" })!, /never a running task's folder/);
  assert.match((await r.tool.run({ action: "run" }, undefined as never)).output, /Removed 3/);
  assert.equal(r.runs(), 1);
  assert.match((await rig({ busy: true }).tool.run({ action: "run" }, undefined as never)).output, /already running/);
  await assert.rejects(r.tool.run({ action: "delete" }, undefined as never), /show or run/);
});

test("worktree_cleanup has its own group and is not offered to chats written from Telegram", () => {
  assert.equal(groupOfTool("worktree_cleanup"), "worktrees");
  assert.ok(groupsByWords("תנקה את תיקיות העבודה הישנות").includes("worktrees"));
  assert.ok(groupsByWords("clean up the old worktrees").includes("worktrees"));
  assert.ok(NOT_FROM_TELEGRAM.test("worktree_cleanup"));
});
