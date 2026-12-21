import { test } from "node:test";
import assert from "node:assert/strict";
import type { InboxTaskView } from "@kesher/shared";
import { CLAUDE_PULL_AFTER_MS, claudeMayPull, ghostcliFailed, pickClaudePull, type ClaudePullCandidate } from "./claude-pull.js";

const NOW = 1_800_000_000_000;
const OLD = NOW - CLAUDE_PULL_AFTER_MS - 1;

/** A task with only the fields the pull reads. */
const task = (id: string, o: Partial<InboxTaskView> = {}): InboxTaskView => ({ id, title: `Task ${id}`, kind: "code", runBy: "opencode", status: "waiting", addedAt: OLD, ...o }) as InboxTaskView;
const cand = (t: InboxTaskView, o: Partial<ClaudePullCandidate> = {}): ClaudePullCandidate => ({ t, running: false, sensitive: false, ...o });

test("claude pull: a GhostCLI-failed task goes first, then a sensitive one, then the oldest", () => {
  const plain = cand(task("a", { addedAt: OLD - 5000 }));
  const sensitive = cand(task("b", { runBy: "antigravity" }), { sensitive: true });
  const failed = cand(task("c", { runBy: "ghostcli", status: "failed", addedAt: NOW }));
  assert.equal(pickClaudePull([plain, sensitive, failed], true, NOW)?.id, "c");
  assert.equal(pickClaudePull([plain, sensitive], true, NOW)?.id, "b");
  const newer = cand(task("d", { addedAt: OLD - 1 }));
  assert.equal(pickClaudePull([newer, plain], true, NOW)?.id, "a", "oldest first in the same category");
});

test("claude pull: never a running task, a fresh one, a research task, Claude's own or a pinned one", () => {
  assert.equal(claudeMayPull(cand(task("a", { status: "running" })), NOW), false);
  assert.equal(claudeMayPull(cand(task("a"), { running: true }), NOW), false);
  assert.equal(claudeMayPull(cand(task("a", { status: "needs-approval" })), NOW), false);
  assert.equal(claudeMayPull(cand(task("a", { addedAt: NOW - 1000 })), NOW), false, "the provider's own line goes first");
  assert.equal(claudeMayPull(cand(task("a", { kind: "research" })), NOW), false);
  assert.equal(claudeMayPull(cand(task("a", { runBy: "claude" })), NOW), false);
  assert.equal(claudeMayPull(cand(task("a", { onlyThis: true })), NOW), false);
  assert.equal(claudeMayPull(cand(task("a", { status: "done" })), NOW), false);
  assert.equal(claudeMayPull(cand(task("a", { runBy: "opencode", status: "failed" })), NOW), false, "only a GhostCLI failure");
  assert.equal(claudeMayPull(cand(task("a")), NOW), true);
  const running = cand(task("r", { runBy: "ghostcli", status: "running" }));
  assert.equal(pickClaudePull([running, cand(task("w"))], true, NOW)?.id, "w");
});

test("claude pull: a task moved off GhostCLI after a run counts as GhostCLI-failed", () => {
  const t = task("m", { runBy: "opencode", startedAt: NOW - 9000, movedFrom: { from: "ghostcli", at: NOW - 5000 } });
  assert.equal(ghostcliFailed(t), true);
  assert.equal(ghostcliFailed(task("q", { movedFrom: { from: "ghostcli", at: NOW - 5000 } })), false, "a quota move without a run");
});

test("claude pull: switch off, nothing is pulled", () => {
  assert.equal(pickClaudePull([cand(task("a")), cand(task("b", { runBy: "ghostcli", status: "failed" }))], false, NOW), undefined);
});

test("claude pull: a code task waiting in Claude's own agent (opus) may be pulled (r-20261220-10)", () => {
  assert.equal(claudeMayPull(cand(task("a", { runBy: "opus" })), NOW), true);
});

test("claude pull: category comes before GhostCLI-failed and sensitive (0a first)", () => {
  const failedLate = cand(task("c", { runBy: "ghostcli", status: "failed", category: "11" as never, addedAt: NOW }));
  const sensitiveLate = cand(task("s", { runBy: "antigravity", category: "3" }), { sensitive: true });
  const first = cand(task("z", { category: "0a", addedAt: OLD }));
  assert.equal(pickClaudePull([failedLate, sensitiveLate, first], true, NOW)?.id, "z");
});

test("claude pull: an old task with no category never outranks a task that names 0a", () => {
  const old = cand(task("g-20261127-09", { title: "autonomous cleanup", addedAt: OLD - 99_000_000 }));
  const named = cand(task("r-20261221-23", { title: "0a – אוטונומיה: DeskDive", addedAt: OLD }));
  assert.equal(pickClaudePull([old, named], true, NOW)?.id, "r-20261221-23");
});
