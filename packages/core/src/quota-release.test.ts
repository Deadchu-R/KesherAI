import assert from "node:assert/strict";
import { test } from "node:test";
import { lineOrder, categoryOf, type InboxTaskView } from "@kesher/shared";
import { releaseStaleQuota } from "./quota-release.js";

const NOW = 1_800_000_000_000;
const task = (id: string, o: Partial<InboxTaskView> = {}): InboxTaskView => ({ id, title: `Task ${id}`, goal: "", kind: "code", runBy: "claude", status: "waiting", addedAt: NOW - 1000, ...o }) as InboxTaskView;

test("releaseStaleQuota: an over quota stop goes back to waiting and keeps no stale mark", () => {
  const t = task("a", { status: "deferred-quota", retryAt: NOW - 1, category: "3" });
  assert.deepEqual(releaseStaleQuota([t], NOW, () => true), ["a"]);
  assert.equal(t.status, "waiting");
  assert.equal(t.retryAt, undefined);
});

test("releaseStaleQuota: stays parked while the reset is ahead or the provider has no quota", () => {
  const ahead = task("a", { status: "deferred-quota", retryAt: NOW + 5000, category: "3" });
  const out = task("b", { status: "deferred-quota", retryAt: NOW - 1, category: "3" });
  assert.deepEqual(releaseStaleQuota([ahead], NOW, () => true), []);
  assert.deepEqual(releaseStaleQuota([out], NOW, () => false), []);
  assert.equal(out.status, "deferred-quota");
});

test("releaseStaleQuota: gives a category to a task without one and never changes one that has it", () => {
  const none = task("a", { title: "0a – autonomy: DeskDive" });
  const set = task("b", { category: "7" });
  releaseStaleQuota([none, set], NOW, () => true);
  assert.equal(none.category, "0a");
  assert.equal(set.category, "7");
});

test("a restored 0a task goes before an older uncategorized-turned-future one in the line", () => {
  const old = task("o-20261127-15", { title: "something", addedAt: NOW - 9_000_000 });
  const restored = task("r-20261221-23", { title: "0a – DeskDive", status: "deferred-quota", retryAt: NOW - 1, addedAt: NOW });
  const tasks = [old, restored];
  releaseStaleQuota(tasks, NOW, () => true);
  const line = lineOrder(tasks.map((t) => ({ id: t.id, category: categoryOf(t), ...(t.addedAt ? { addedAt: t.addedAt } : {}) })));
  assert.equal(line[0]!.id, "r-20261221-23");
});
