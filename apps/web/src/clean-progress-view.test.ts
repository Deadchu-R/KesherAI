import { test } from "node:test";
import assert from "node:assert/strict";
import { CLEAN_SHOWN_MS, cleanAmounts, cleanPercent, cleanPlaceLine, shownRuns, type CleanRunView } from "./clean-progress-view.js";

const run = (over: Partial<CleanRunView> = {}): CleanRunView => ({ id: 1, kind: "caches", startedAt: 0, freed: 0, moved: 0, files: 0, places: [], live: true, ...over });
const GB = 1024 ** 3;

test("a percent only from something measured, never 100 while it runs", () => {
  assert.equal(cleanPercent(run({ freed: GB })), undefined);
  assert.equal(cleanPercent(run({ freed: GB, total: 4 * GB })), 25);
  assert.equal(cleanPercent(run({ freed: 5 * GB, total: 4 * GB })), 99);
  assert.equal(cleanPercent(run({ kind: "worktrees", files: 3, count: 6 })), 50);
  assert.equal(cleanPercent(run({ freed: GB, total: 4 * GB, live: false })), undefined);
});

test("the amounts say the total only when it is known", () => {
  assert.equal(cleanAmounts(run({ freed: GB, total: 4 * GB, files: 2 }), false), "1.0 GB of about 4.0 GB freed · 2 files");
  assert.equal(cleanAmounts(run({ freed: GB }), false), "1.0 GB freed");
  assert.equal(cleanAmounts(run({ freed: GB, total: 4 * GB }), true), "פונו \u20661.0 GB\u2069 מתוך כ־\u20664.0 GB\u2069");
  assert.equal(cleanAmounts(run({ kind: "disk", moved: GB, endedAt: 1 }), false), "1.0 GB moved to quarantine for 7 days");
  assert.equal(cleanAmounts(run({ kind: "worktrees", files: 1, count: 3 }), false), "1 of 3 folders removed");
  assert.match(cleanAmounts(run({ live: false }), false), /at the end/);
});

test("a place says what was left and why; ended runs stay for an hour", () => {
  const p = { id: "a", he: "א", en: "a", state: "done" as const, freed: GB, moved: 0, files: 4, kept: { "in-use": 3, "too-new": 1 } };
  assert.equal(cleanPlaceLine(p, "caches", false), "1.0 GB freed · 3 left: in use · 1 left: too new");
  assert.equal(cleanPlaceLine({ ...p, freed: 0, state: "skipped", kept: { "program-open": 1 } }, "caches", true), "התוכנה פתוחה");
  const runs = [run(), run({ id: 2, kind: "disk", endedAt: 1000 })];
  assert.deepEqual(shownRuns(runs, ["caches", "disk"], 2000).map((r) => r.id), [1, 2]);
  assert.deepEqual(shownRuns(runs, ["disk"], 1000 + CLEAN_SHOWN_MS).map((r) => r.id), []);
});
