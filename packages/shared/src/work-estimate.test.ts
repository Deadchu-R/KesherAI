import { test } from "node:test";
import assert from "node:assert/strict";
import { parseConnectorQuery } from "./hub-connector.js";
import { parseCategorySet } from "./task-category.js";
import { DEFAULT_SIZE_MINUTES, heldDrafts, itemCorrection, itemWaits, markedSize, openWorkItems, planUnits, rollupText, sizePace, sumRows, uncoveredItems, workRollup, type OpenWorkItem } from "./work-estimate.js";

const LIST = `## Order of work by whole categories
- ⬜ cat 0a – autonomy Build the queue card for the phone.
- ⬜ cat 0a – autonomy S, Small thing to build here.
## Backlog 12 – Models and agents
- ⬜ [L] A large model feature that is not written.
- 👤 Choose a paid plan for the second account.
- ⬜ Check on Roee's phone that the sign-in works.
- 🟨 The meter is built, no live check yet.
- 🟨 The router is built. ⬜ Left: a button that shows the reason.
- 🟨 The cache is built. ⬜ Left: check it on the PC.
- ✅ Done already, nothing left.
## 16 – Redesign
- ⬜ Move the search into Rust (kesherd) as well.
`;
const items = openWorkItems(LIST);
const pace = sizePace([]);
const run = (size: "S" | "M" | "L", min: number) => ({ size, ms: min * 60_000, steps: 10 });

test("sizes: a mark is read, an unmarked item is M, a built item's remainder is S", () => {
  assert.equal(markedSize("M, Platform: x"), "M");
  assert.equal(markedSize("URGENT (S): x"), "S");
  assert.equal(markedSize("a plain item"), undefined);
  assert.deepEqual(items.map((i) => i.size), ["M", "S", "L", "M", "M", "S", "S", "S", "M"]);
  assert.deepEqual(items.map((i) => i.category), ["0a", "0a", "models", "models", "models", "models", "models", "models", "redesign"]);
});

test("waiting: owner marks, device checks and built items wait; code left does not", () => {
  assert.deepEqual(items.map((i) => i.waits), [false, false, false, true, true, true, false, true, false]);
  assert.equal(itemWaits({ status: "next", text: "Needs Roee's approval of the design board" }, false), true);
  assert.equal(itemWaits({ status: "next", text: "Add a download button" }, false), false);
});

test("pace: measured with three finished tasks of a size, else from all, else the default", () => {
  assert.equal(pace.M.minutes, DEFAULT_SIZE_MINUTES.M);
  assert.equal(pace.M.basis, "default");
  const p = sizePace([run("S", 10), run("S", 20), run("S", 30)]);
  assert.deepEqual([p.S.minutes, p.S.basis, p.M.minutes, p.M.basis, p.L.minutes], [20, "measured", 20, "scaled", 50]);
});

test("ranges: the likely time and 90% from the actual times; a hung run is capped; a set adds up by spread", () => {
  const p = sizePace([10, 10, 10, 10, 20, 20, 20, 20, 30, 1000].map((m) => run("M", m)));
  assert.deepEqual([p.M.minutes, p.M.p90], [20, 30]);
  assert.ok(p.M.mean < 30);
  const one = workRollup(items.filter((i) => i.size === "M").slice(0, 1), [], p, 0).total;
  assert.deepEqual([one.estMinutes, one.highMinutes], [20, 30]);
  const all = workRollup(items, [], p, 0);
  assert.ok(all.total.highMinutes > all.total.estMinutes);
  assert.ok(all.total.highMinutes <= all.total.p90Sum);
  // With no history the range is the stated assumption.
  const none = workRollup(items.filter((i) => i.size === "M").slice(0, 1), [], pace, 0).total;
  assert.deepEqual([none.estMinutes, none.highMinutes], [35, 70]);
});

test("a finished task changes the next answer (recalculated from actual times)", () => {
  const before = workRollup(items, [], sizePace([]), 0).total.estMinutes;
  const after = workRollup(items, [], sizePace([run("S", 5), run("M", 5), run("L", 5)]), 0).total.estMinutes;
  assert.ok(after < before);
});

test("rollup: tasks by their own estimate, items by size, nothing twice, waiting never timed", () => {
  const covered = { id: "r-20261223-1", status: "waiting", goal: `x\nWORK_LIST item: ${items[0]!.id}`, category: "0a", runMinutes: 7 };
  const x = workRollup(items, [covered], pace, 1000);
  const a = x.categories.find((c) => c.category === "0a")!;
  assert.deepEqual([a.tasks, a.taskMinutes, a.items.S, a.items.M, a.itemMinutes, a.estMinutes, a.open], [1, 7, 1, 0, 15, 22, 2]);
  const m = x.categories.find((c) => c.category === "models")!;
  assert.deepEqual([m.items.L, m.items.S, m.waiting, m.estMinutes], [1, 1, 4, 105]);
  assert.equal(x.total.estMinutes, a.estMinutes + m.estMinutes + 35);
  assert.equal(x.total.waiting, 4);
  assert.equal(x.categories.find((c) => c.category === "redesign")!.coversRough, true);
  assert.match(rollupText(x), /waiting for you: 4 \(not in the time\)/);
});

test("a set of categories: one summed total with the waiting count, asked through the connector", () => {
  const x = workRollup(items, [], pace, 0);
  const set = parseCategorySet("0a + 12, 16, nonsense");
  assert.deepEqual(set, ["0a", "redesign", "models"]);
  const sum = sumRows(x.categories.filter((c) => (set as string[]).includes(c.category)), 0);
  assert.deepEqual([sum.estMinutes, sum.waiting], [x.total.estMinutes, x.total.waiting]);
  assert.match(rollupText(x, parseCategorySet("0a,16")), /Selected set \(0a autonomy \+ 16 redesign\): likely ~1 h 25 min/);
  const q = parseConnectorQuery({ queryId: "q-12345678", op: "tasks", categories: "0a,16" });
  assert.deepEqual(q?.categories, ["0a", "redesign"]);
  assert.deepEqual(parseConnectorQuery(q)?.categories, ["0a", "redesign"]);
});

test("a done task's item waits for its check; a skipped task covers nothing", () => {
  const goal = `WORK_LIST item: ${items[0]!.id}`;
  assert.equal(uncoveredItems(items, [{ id: "a", status: "done", goal }]).find((i) => i.id === items[0]!.id)!.waits, true);
  assert.equal(uncoveredItems(items, [{ id: "a", status: "skipped", goal }]).find((i) => i.id === items[0]!.id)!.waits, false);
});

test("held drafts: only the timed items, and none again once a held task names it", () => {
  const drafts = heldDrafts(items, []);
  assert.equal(drafts.length, 5);
  const tasks = drafts.map((d, n) => ({ id: `t${n}`, status: "held", title: d.title, goal: d.goal }));
  assert.equal(heldDrafts(items, tasks).length, 0);
});

test("items with no task use the same learned correction as tasks", () => {
  const records = Array.from({ length: 10 }, () => ({ estMs: 10 * 60_000, actualMs: 30 * 60_000, provider: "claude", size: "M" }));
  const f = itemCorrection(records);
  assert.equal(f("M"), 3);
  assert.equal(itemCorrection([])("M"), 1);
  const item = { id: "i1", category: "other", name: "a long enough name", text: "x", section: "s", size: "M", marked: true, waits: false } as unknown as OpenWorkItem;
  const pace = sizePace([]);
  const plain = workRollup([item], [], pace, 0).total;
  const learned = workRollup([item], [], pace, 0, {}, f).total;
  assert.equal(learned.itemMinutes, Math.round(pace.M.mean * 3));
  assert.equal(plain.itemMinutes, Math.round(pace.M.mean));
  assert.ok(learned.highMinutes > plain.highMinutes);
  assert.equal(planUnits([item], [], pace, {}, new Map(), f)[0]!.minutes, Math.round(pace.M.minutes * 3));
});
