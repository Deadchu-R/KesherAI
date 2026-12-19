import { test } from "node:test";
import assert from "node:assert/strict";
import { categoryFromTitle, categoryOf, categoryRank, classifyCategory, isTaskCategory, orderQueue, type OrderInput } from "./index.js";

test("categoryFromTitle: the title's leading number names the category; 0a2 is 0a, 11-17 are the word ids", () => {
  assert.equal(categoryFromTitle("0a – אוטונומיה: התור לפי סדר הקטגוריות"), "0a");
  assert.equal(categoryFromTitle("0a2 – architecture audit"), "0a");
  assert.equal(categoryFromTitle("cat 0c: watch"), "0c");
  assert.equal(categoryFromTitle("16 – Redesign the inbox"), "redesign");
  assert.equal(categoryFromTitle("11 - Godot bridge"), "engines");
  assert.equal(categoryFromTitle("3 – tools in chat"), "3");
  assert.equal(categoryFromTitle("3D viewer for the scene"), undefined);
  assert.equal(categoryFromTitle("2 bugs in the chat"), undefined);
  assert.equal(categoryFromTitle(undefined), undefined);
  // A design task's title has no number but names 16 (r-20261218-68 went to place 95 in Claude Code's line).
  assert.equal(categoryFromTitle("עיצוב: מסך ההגדרות"), "redesign");
  assert.equal(categoryFromTitle("Design: the settings page"), "redesign");
  assert.equal(categoryFromTitle("designer notes for the chat"), undefined);
});

test("categoryOf: the user's pick wins, then the title's number, then the saved category, then the guess", () => {
  assert.equal(categoryOf({ title: "0a – the queue", category: "redesign" }), "0a");
  assert.equal(categoryOf({ title: "0a – the queue", category: "redesign", categoryManual: true }), "redesign");
  assert.equal(categoryOf({ title: "a redesign of the inbox", category: "7" }), "7");
  assert.equal(classifyCategory({ title: "0b – something about a redesign" }), "0b");
});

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
