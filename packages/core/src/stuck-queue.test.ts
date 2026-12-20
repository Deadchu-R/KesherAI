import { test } from "node:test";
import assert from "node:assert/strict";
import { buildStuckQuestion, eligibleFor, stuckDecisionRow, type ProviderState, type StuckTask } from "./stuck-queue.js";

const day = new Date(2026, 11, 19, 14, 0);
const task = (id: string, o: Partial<StuckTask> = {}): StuckTask => ({
  id, title: `t ${id}`, status: "waiting", runBy: "antigravity", kind: "code", risk: "low", maxFiles: 3, allowedPaths: ["apps/web/**"], ...o,
});
const providers: ProviderState[] = [
  { executor: "antigravity", idle: false, blocked: { reason: "quota-out" } },
  { executor: "ghostcli", idle: true },
];

test("stuck Antigravity queue gives one grouped question with targets", () => {
  const q = buildStuckQuestion([task("a"), task("b")], providers, day);
  assert.ok(q);
  assert.equal(q.groups.length, 1);
  assert.deepEqual(q.groups[0]!.moves.map((m) => m.to), ["ghostcli", "ghostcli"]);
  assert.deepEqual(q.buttons.map((b) => b.id), ["move-all", "choose", "wait"]);
});

test("sensitive tasks never go to GhostCLI; no question when nothing can move", () => {
  const t = task("s", { risk: "high" });
  assert.equal(eligibleFor(t, "ghostcli", day).ok, false);
  assert.equal(buildStuckQuestion([t], providers, day), undefined);
});

test("gemini rules, claude-code size rule and local hours", () => {
  assert.equal(eligibleFor(task("r", { kind: "research" }), "gemini", day).ok, true);
  assert.equal(eligibleFor(task("c"), "gemini", day).ok, false);
  assert.equal(eligibleFor(task("c", { maxFiles: 5 }), "gemini-code", day).ok, false);
  assert.equal(eligibleFor(task("c"), "claude-code", day).ok, false);
  assert.equal(eligibleFor(task("c"), "local", day).ok, false);
  assert.equal(eligibleFor(task("c"), "local", new Date(2026, 11, 19, 23, 30)).ok, true);
  assert.equal(eligibleFor(task("c"), "claude", day).ok, false);
});

test("cool-down suppresses a repeat; onlyThis tasks stay; decision row", () => {
  const q = buildStuckQuestion([task("a")], providers, day)!;
  const asked = new Map([[q.key, day.getTime()]]);
  assert.equal(buildStuckQuestion([task("a")], providers, new Date(day.getTime() + 3600_000), asked), undefined);
  assert.ok(buildStuckQuestion([task("a")], providers, new Date(day.getTime() + 7 * 3600_000), asked));
  assert.equal(buildStuckQuestion([task("a", { onlyThis: true })], providers, day), undefined);
  assert.deepEqual(stuckDecisionRow(q, "wait", 1).moves, []);
});
