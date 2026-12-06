import { test } from "node:test";
import assert from "node:assert/strict";
import { NOTIFY_CATEGORIES, categoryOfNote, categoryReachesPhone, categorySwitches, channelOfCategory, cleanCategorySwitches, isNotifyCategory } from "./notify-categories.js";

test("notify categories: the board's split, 6 reach the phone and 3 stay quiet", () => {
  assert.equal(NOTIFY_CATEGORIES.length, 9);
  assert.deepEqual(NOTIFY_CATEGORIES.filter((c) => c.phone).map((c) => c.id), ["approvals", "tasks", "bigTasks", "chats", "research", "reminders"]);
  assert.deepEqual(NOTIFY_CATEGORIES.filter((c) => !c.phone).map((c) => c.id), ["handoffs", "quotas", "smallTasks"]);
  for (const c of NOTIFY_CATEGORIES) assert.ok(c.he && c.en && c.hintHe && c.hintEn);
});

test("notify categories: saved switches win over the defaults; unknown ids are dropped", () => {
  assert.equal(categoryReachesPhone("quotas"), false);
  assert.equal(categoryReachesPhone("quotas", { quotas: true }), true);
  assert.equal(categoryReachesPhone("approvals", { approvals: false }), false);
  assert.equal(categorySwitches({ chats: false }).chats, false);
  assert.equal(categorySwitches({ chats: false }).research, true);
  assert.deepEqual(cleanCategorySwitches({ research: false, nope: true, chats: "yes", __proto__: { x: true } }), { research: false });
  assert.deepEqual(cleanCategorySwitches(null), {});
  assert.deepEqual(cleanCategorySwitches([true]), {});
  assert.equal(isNotifyCategory("handoffs"), true);
  assert.equal(isNotifyCategory("toString"), false);
});

test("categoryOfNote: own tag first, then buttons/question, kind, background; an untagged phone alert has none", () => {
  assert.equal(categoryOfNote({ category: "quotas", phone: true, actions: [1] }), "quotas");
  assert.equal(categoryOfNote({ actions: [{}] }), "approvals");
  assert.equal(categoryOfNote({ question: "Run it?" }), "approvals");
  assert.equal(categoryOfNote({ kind: "research" }), "research");
  assert.equal(categoryOfNote({ kind: "code" }), "tasks");
  assert.equal(categoryOfNote({}), "smallTasks");
  assert.equal(categoryOfNote({ phone: true }), undefined);
});

test("channelOfCategory: approvals and reminders pop up, research has its own channel, the rest are done", () => {
  assert.equal(channelOfCategory("approvals"), "waiting");
  assert.equal(channelOfCategory("reminders"), "waiting");
  assert.equal(channelOfCategory("research"), "research");
  assert.equal(channelOfCategory("bigTasks"), "done");
});
