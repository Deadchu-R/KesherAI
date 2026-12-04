import { test } from "node:test";
import assert from "node:assert/strict";
import type { InboxTaskView } from "@kesher/shared";
import { checkedAgo, hitPieces, matchesQuery, taskSearchText, waitingForRun } from "./task-search";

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

test("task search: highlight pieces around each matching word", () => {
  assert.deepEqual(hitPieces("flight grid", "grid"), [{ text: "flight ", hit: false }, { text: "grid", hit: true }]);
  assert.deepEqual(hitPieces("r-20261203-35 things", "20261203"), [{ text: "r-", hit: false }, { text: "20261203", hit: true }, { text: "-35 things", hit: false }]);
  assert.deepEqual(hitPieces("Research the flight grid", "flight grid"), [
    { text: "Research the ", hit: false },
    { text: "flight", hit: true },
    { text: " ", hit: false },
    { text: "grid", hit: true },
  ]);
  assert.deepEqual(hitPieces("Research", "nothing here"), [{ text: "Research", hit: false }], "no match keeps the line whole");
  assert.deepEqual(hitPieces("", "x"), [{ text: "", hit: false }], "an empty line stays one piece");
  assert.deepEqual(hitPieces("בדיקה עם ניקוד", "שלום"), [{ text: "בדיקה עם ניקוד", hit: false }], "no match: the Hebrew line stays whole");
  assert.deepEqual(hitPieces("רחוב שלום", "שלום"), [{ text: "רחוב ", hit: false }, { text: "שלום", hit: true }], "Hebrew highlight");
  assert.deepEqual(hitPieces("Flight GRID", "grid"), [{ text: "Flight ", hit: false }, { text: "GRID", hit: true }], "case does not matter");
});

test("checked ago: none, just now, minutes, hours", () => {
  const now = 10 * 3_600_000;
  assert.equal(checkedAgo(undefined, now).en, "Not checked yet");
  assert.equal(checkedAgo(now - 20_000, now).he, "נבדק עכשיו");
  assert.equal(checkedAgo(now - 60_000, now).en, "Checked 1 minute ago");
  assert.equal(checkedAgo(now - 7 * 60_000, now).he, "נבדק לפני 7 דקות");
  assert.equal(checkedAgo(now - 3 * 3_600_000, now).en, "Checked 3 hours ago");
});
