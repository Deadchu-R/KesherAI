import { test } from "node:test";
import assert from "node:assert/strict";
import { categoryOf, categoryRank, classifyCategory, isTaskCategory, orderQueue, type OrderInput } from "./index.js";

test("classifyCategory: top categories, nouns, and the default", () => {
  assert.equal(classifyCategory({ title: "Trackpad mode for the multi-monitor remote control" }), "0b");
  assert.equal(classifyCategory({ title: "Native Wear OS app for approvals" }), "0c");
  assert.equal(classifyCategory({ title: "Self-release from dry-run to real" }), "0a");
  assert.equal(classifyCategory({ title: "Image editor selection tools" }), "editors");
  assert.equal(classifyCategory({ title: "Flights grid: switch months" }), "7");
  assert.equal(classifyCategory({ title: "Tune the dispatcher scoring" }), "5");
  assert.equal(classifyCategory({ title: "Something unrelated" }), "future");
  assert.equal(classifyCategory({ title: "Item", section: "Backlog: Game engines" }), "engines");
});

test("categoryOf: a set category wins over the guess; rank follows the list", () => {
  assert.equal(categoryOf({ title: "Image editor selection tools", category: "0a" }), "0a");
  assert.equal(categoryOf({ title: "Image editor selection tools" }), "editors");
  assert.ok(categoryRank("0a") < categoryRank("0b") && categoryRank("10") < categoryRank("engines") && categoryRank("future") < categoryRank(undefined));
  assert.equal(isTaskCategory("0b"), true);
  assert.equal(isTaskCategory("zz"), false);
});

const base = { room: { open: true }, pickReason: { he: "x", en: "x" } };
test("orderQueue: category first, the score only breaks ties inside a category", () => {
  const now = Date.parse("2026-12-01T12:00:00Z");
  const tasks: OrderInput[] = [
    { id: "editor-high-score", category: "editors", score: 2, priority: "high", ...base },
    { id: "b-low-score", category: "0b", score: 0.1, priority: "low", ...base },
    { id: "b-high-score", category: "0b", score: 1.5, ...base },
    { id: "a", category: "0a", score: 0.1, ...base },
  ];
  const o = orderQueue(tasks, now);
  assert.deepEqual(o.map((e) => e.id), ["a", "b-high-score", "b-low-score", "editor-high-score"]);
  assert.match(o[1]!.reason.he, /^#2 · 0b שליטה מרחוק/);
  assert.match(o[1]!.reason.en, /^#2 · 0b remote control/);
});
