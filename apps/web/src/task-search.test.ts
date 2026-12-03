import { test } from "node:test";
import assert from "node:assert/strict";
import type { InboxTaskView } from "@kesher/shared";
import { checkedAgo, matchesQuery, taskSearchText, waitingForRun } from "./task-search";

const task = (over: Partial<InboxTaskView>): InboxTaskView => ({ id: "r-20261203-35", title: "Research the flight grid", runBy: "antigravity", executor: "antigravity", status: "waiting", ...over }) as InboxTaskView;

test("task search: partial id, title words in any order, executor, status, category and shown names", () => {
  const text = taskSearchText(task({ category: "🔬" as InboxTaskView["category"] }), ["ממתין ל\"הפעל\"", "מחקר"]);
  for (const q of ["35", "r-20261203-35", "20261203", "GRID flight", "antigravity", "waiting", "🔬", "מחקר", "הפעל", ""]) assert.equal(matchesQuery(text, q), true, q);
  for (const q of ["36", "opencode", "flight done"]) assert.equal(matchesQuery(text, q), false, q);
});

test("task search: Hebrew niqqud and extra spaces do not matter", () => {
  const text = taskSearchText(task({ title: "בדיקת   שָׁלוֹם" }));
  assert.equal(matchesQuery(text, "שלום  בדיקת"), true);
});

test("waiting for my approval: Antigravity tasks waiting for Run, not queued ones or other executors", () => {
  const list = [task({ id: "a" }), task({ id: "b", queued: 1 }), task({ id: "c", runBy: "local" }), task({ id: "d", status: "running" })];
  assert.deepEqual(waitingForRun(list).map((t) => t.id), ["a"]);
});

test("checked ago: none, just now, minutes, hours", () => {
  const now = 10 * 3_600_000;
  assert.equal(checkedAgo(undefined, now).en, "Not checked yet");
  assert.equal(checkedAgo(now - 20_000, now).he, "נבדק עכשיו");
  assert.equal(checkedAgo(now - 60_000, now).en, "Checked 1 minute ago");
  assert.equal(checkedAgo(now - 7 * 60_000, now).he, "נבדק לפני 7 דקות");
  assert.equal(checkedAgo(now - 3 * 3_600_000, now).en, "Checked 3 hours ago");
});
