import { test } from "node:test";
import assert from "node:assert/strict";
import { dispatchConfigOf, idDate, lineOrder, lineReason, orderFactors, orderQueue, type OrderInput } from "./dispatch-order.js";
import { categoryOf, TASK_CATEGORY_NAMES } from "./task-category.js";

const NOW = Date.UTC(2026, 10, 29, 12);
const H = 3_600_000;
const inp = (over: Partial<OrderInput> & { id: string }): OrderInput => ({ addedAt: NOW, score: 0.5, room: { open: true }, pickReason: { he: "GhostCLI: 9/10 הצליחו במחקר", en: "GhostCLI: 9/10 succeeded on research" }, ...over });

test("orderFactors: urgency = weight × (1 + min(age h, 72) / 24); success clamped; room from what is left", () => {
  const f = orderFactors(inp({ id: "a", priority: "high", addedAt: NOW - 24 * H, score: 0.8, room: { open: true, left: 0.5 } }), NOW);
  assert.equal(f.urgency, 6);
  assert.equal(f.success, 0.8);
  assert.equal(f.room, 0.625);
  assert.equal(f.value, 6 * 0.8 * 0.625);
  // Age stops at 3 days; low priority is half; a score past 2 is held at 2, a bad one at 0.05.
  assert.equal(orderFactors(inp({ id: "b", priority: "low", addedAt: NOW - 30 * 24 * H }), NOW).urgency, 0.5 * 4);
  assert.equal(orderFactors(inp({ id: "c", score: 9 }), NOW).success, 2);
  assert.equal(orderFactors(inp({ id: "d", score: Number.NaN }), NOW).success, 0.05);
  // Out of quota: 0.05, whatever is "left".
  assert.equal(orderFactors(inp({ id: "e", room: { open: false, left: 1 } }), NOW).room, 0.05);
  // No addedAt: the id's date counts (00:00 UTC that day).
  assert.equal(orderFactors(inp({ id: "r-20261128-01", addedAt: undefined }), NOW).urgency, 1 + 36 / 24);
});

test("orderQueue: urgent and older first, likely success before unlikely, out of quota last; ties keep today's order", () => {
  const o = orderQueue(
    [
      inp({ id: "old-normal", addedAt: NOW - 30 * H }),
      inp({ id: "new-normal" }),
      inp({ id: "new-urgent", priority: "high" }),
      inp({ id: "no-quota", priority: "high", room: { open: false } }),
      inp({ id: "new-normal-2" }),
      inp({ id: "likely", score: 1 }),
    ],
    NOW,
  );
  assert.deepEqual(o.map((e) => e.id), ["new-urgent", "old-normal", "likely", "new-normal", "new-normal-2", "no-quota"]);
  assert.deepEqual(o.map((e) => e.rank), [1, 2, 3, 4, 5, 6]);
  assert.equal(o[0]!.reason.he, "ראשון: דחוף, GhostCLI: 9/10 הצליחו במחקר");
  assert.equal(o[0]!.reason.en, "First: urgent, GhostCLI: 9/10 succeeded on research");
  assert.match(o[1]!.reason.he, /^#2: ממתין יום, /);
  assert.match(o[3]!.reason.en, /^#4: normal, /);
  assert.match(o[5]!.reason.en, /urgent, waiting for quota/);
  // Deterministic: the same input gives the same order.
  assert.deepEqual(orderQueue([inp({ id: "x" }), inp({ id: "y" })], NOW).map((e) => e.id), ["x", "y"]);
});

test("dispatchConfigOf: defaults on and 0.3; exploration clamped to 0-1; bad values = defaults", () => {
  assert.deepEqual(dispatchConfigOf(), { on: true, exploration: 0.3, threads: 4 });
  assert.deepEqual(dispatchConfigOf({ on: false, exploration: 4 }), { on: false, exploration: 1, threads: 4 });
  assert.deepEqual(dispatchConfigOf({ exploration: -1 }), { on: true, exploration: 0, threads: 4 });
  assert.deepEqual(dispatchConfigOf({ on: "yes" as never, exploration: "x" as never }), { on: true, exploration: 0.3, threads: 4 });
});

test("dispatchConfigOf: the model is a plain file name (else off); threads clamped to 1-16", () => {
  assert.equal(dispatchConfigOf({ model: "Qwen3.5-2B-Q4_K_M.gguf" }).model, "Qwen3.5-2B-Q4_K_M.gguf");
  assert.equal("model" in dispatchConfigOf({ model: "../x.gguf" }), false);
  assert.equal("model" in dispatchConfigOf({ model: "" }), false);
  assert.equal(dispatchConfigOf({ threads: 99 }).threads, 16);
  assert.equal(dispatchConfigOf({ threads: 0 }).threads, 1);
  assert.equal(dispatchConfigOf({ threads: "x" as never }).threads, 4);
});

test("idDate: the date in a task id, else undefined", () => {
  assert.equal(idDate("t-20261128-06"), Date.UTC(2026, 10, 28));
  assert.equal(idDate("clear-downloads"), undefined);
});

test("lineOrder: a new 0a task added after 200 waiting redesign (16) tasks is next in the line", () => {
  const old = Array.from({ length: 200 }, (_, i) => ({ id: `r-20261210-${i}`, category: categoryOf({ title: `16 – עיצוב מחדש: board ${i}` }), addedAt: NOW - (300 - i) * H }));
  const fresh = { id: "r-20261218-57", category: categoryOf({ title: "0a – אוטונומיה: the queue by category" }), addedAt: NOW };
  const line = lineOrder([...old, fresh]);
  assert.equal(line[0]?.id, "r-20261218-57");
  assert.equal(line[1]?.id, "r-20261210-0");
  assert.equal(line.length, 201);
});

test("lineOrder: category first (a tap and urgent only inside their category), then the dispatcher's rank, the oldest; no category last", () => {
  const line = lineOrder([
    { id: "none-old", addedAt: NOW - 99 * H },
    { id: "c9-old", category: "9", addedAt: NOW - 50 * H },
    { id: "c0b", category: "0b", addedAt: NOW },
    { id: "c0a-new", category: "0a", addedAt: NOW },
    { id: "c0a-old", category: "0a", addedAt: NOW - H },
    { id: "c0a-ranked", category: "0a", addedAt: NOW, rank: 1 },
    { id: "future-urgent", category: "future", urgent: true, addedAt: NOW },
    { id: "redesign-tapped", category: "redesign", tapped: true, addedAt: NOW },
  ]);
  assert.deepEqual(line.map((t) => t.id), ["c0a-ranked", "c0a-old", "c0a-new", "c0b", "redesign-tapped", "c9-old", "future-urgent", "none-old"]);
});

test("lineReason: the place and why, in Hebrew and English", () => {
  assert.equal(lineReason({ id: "a", category: "0a" }, 1, "GhostCLI").en, "Next in GhostCLI's line: category 0a autonomy");
  assert.equal(lineReason({ id: "a", category: "redesign", urgent: true }, 3, "Claude Code").en, "#3 in Claude Code's line: category redesign " + TASK_CATEGORY_NAMES.redesign.en + ", urgent");
  assert.match(lineReason({ id: "a" }, 2, "GhostCLI").he, /בלי קטגוריה/);
});

test("lineOrder: a tapped old task never jumps over a 0a task, and a guessed 0a never outranks a named one", () => {
  const line = lineOrder([
    { id: "old-tapped", category: "9", tapped: true, addedAt: NOW - 500 * H },
    { id: "old-guessed-0a", category: "0a", guessed: true, addedAt: NOW - 400 * H },
    { id: "real-0a", category: "0a", addedAt: NOW },
  ]);
  assert.deepEqual(line.map((t) => t.id), ["real-0a", "old-guessed-0a", "old-tapped"]);
});
