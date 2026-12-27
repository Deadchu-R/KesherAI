/** "Needs me" (categories, the 5-minute filter) and edit mode's layout: home-needs.ts and home-layout.ts. */
import { test } from "node:test";
import assert from "node:assert/strict";
import { filterNeeds, needsOf, byImportance, type Need } from "./home-needs.js";
import { compact, isShown, loadLayout, moved, resized, saveLayout, shownAs, sorted, started } from "./home-layout.js";

const approval = { kind: "chat" as const, conversationId: "c", title: "", requestId: "a1", tool: "run", preview: "", reason: "", at: "" };
const wait = (what: "question" | "review" | "task", options?: string[]) => ({ who: "roee", what, title: what, since: 1, link: `#/${what}`, ...(options ? { ask: { conversationId: "c", questionId: "q", question: "?", options } } : {}) });

test("5 minutes keeps approvals and questions, and leaves what has to be read through", () => {
  const all = needsOf([approval], [wait("question", ["yes"]), wait("question"), wait("review"), wait("task")]);
  assert.deepEqual(all.map((n) => n.minutes), [1, 1, 3, 10, 10]);
  assert.deepEqual(filterNeeds(all, { quick: true }).map((n) => n.kind), ["approval", "question", "question"]);
  assert.deepEqual(filterNeeds(all, { kind: "review" }).map((n) => n.kind), ["review"]);
  assert.equal(filterNeeds(all, { kind: "review", quick: true }).length, 0);
});

test("without a saved layout the blocks keep the calm order; with one, the user's order, new ones last", () => {
  const blocks = [{ id: "running" }, { id: "needs" }, { id: "today" }];
  assert.deepEqual(sorted(blocks, null).map((b) => b.id), ["running", "needs", "today"]);
  assert.deepEqual(sorted(blocks, { order: ["today", "running"], hidden: [] }).map((b) => b.id), ["today", "running", "needs"]);
});

test("opt-in blocks are off until added, and a screen saved before the rule keeps what it showed", () => {
  const study = { id: "study", optIn: true };
  const none = { order: [], hidden: [] };
  assert.equal(isShown(study, null), false);
  assert.equal(isShown(study, { order: ["needs", "study"], hidden: [] }), true);
  const on = shownAs(none, study, true);
  assert.equal(isShown(study, on), true);
  assert.equal(isShown(study, shownAs(on, study, false)), false);
  assert.equal(isShown({ id: "needs" }, none), true);
});

test("the strip is one block of two parts: it goes only when both are hidden", () => {
  const strip = { id: "today", ids: ["today", "computer"] };
  assert.equal(isShown(strip, { order: [], hidden: ["computer"] }), true);
  assert.equal(isShown(strip, shownAs({ order: [], hidden: [] }, strip, false)), false);
});

test("a smaller block is remembered, and a layout that says nothing is not kept", () => {
  const small = resized({ order: [], hidden: [] }, "needs");
  assert.deepEqual(compact(small), { order: [], hidden: [], small: ["needs"] });
  assert.equal(compact(resized(small, "needs")), null);
});

test("a block moves among its column's blocks and stops at the ends", () => {
  const order = ["needs", "today", "running"];
  assert.deepEqual(moved(order, ["needs", "running"], "running", -1), ["running", "today", "needs"]);
  assert.deepEqual(moved(order, ["needs", "running"], "needs", -1), order);
  assert.deepEqual(moved(order, ["needs", "running"], "today", 1), order);
});

test("the layout is kept on the device; broken or missing storage means by need", () => {
  const kept = new Map<string, string>();
  const g = globalThis as { localStorage?: unknown };
  const before = g.localStorage;
  g.localStorage = { getItem: (k: string) => kept.get(k) ?? null, setItem: (k: string, v: string) => void kept.set(k, v), removeItem: (k: string) => void kept.delete(k) };
  try {
    assert.equal(loadLayout(), null);
    assert.equal(started(), false);
    saveLayout({ order: ["today"], hidden: ["running"] });
    assert.deepEqual(loadLayout(), { order: ["today"], hidden: ["running"] });
    assert.equal(started(), true);
    saveLayout(null);
    assert.equal(loadLayout(), null);
    kept.set("kesher-home-layout", "{");
    assert.equal(loadLayout(), null);
  } finally {
    g.localStorage = before;
  }
});

test("the most important come first: approvals, questions, tasks, then reviews, oldest first within each", () => {
  const need = (key: string, kind: Need["kind"]) => ({ key, kind }) as Need;
  const list = [need("r1", "review"), need("t1", "task"), need("q1", "question"), need("q2", "question"), need("a1", "approval")];
  assert.deepEqual(byImportance(list).map((n) => n.key), ["a1", "q1", "q2", "t1", "r1"]);
});
