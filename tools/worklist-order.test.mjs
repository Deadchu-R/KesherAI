import { test } from "node:test";
import assert from "node:assert/strict";
import { parseWorkListOrder, parseCategoryArray, writeCategoryArray, describeDifference } from "./worklist-order.mjs";

const doc = (para) => `# x\n## Order of work by whole categories (Roee)\n**intro**\n${para}\n**Roee 30.11 — moved:**\n0a. other\n`;
const PLAIN = [
  "0a – אוטונומיה Autonomy (incl. 0a2) · 0b – שליטה Remote · 0c – שעון Watch ·",
  "1 – בדיקה Check · 2 – Like Claude (also \"Backlog\") · 10 – Performance · 11 – Game engines [engines] ·",
  "15 – Platform [platform] · 16 – Redesign [redesign] · 17 – Far future [future].",
].join("\n");

test("parses numbers, bracket ids and ignores 0a2", () => {
  assert.deepEqual(parseWorkListOrder(doc(PLAIN)), ["0a", "0b", "0c", "1", "2", "10", "engines", "platform", "redesign", "future"]);
});

test("follows the paragraph when redesign moves after 0b", () => {
  const moved = "0a – A · 0b – B · 16 – Redesign [redesign] · 0c – C · 1 – One · 17 – Future [future].";
  assert.deepEqual(parseWorkListOrder(doc(moved)), ["0a", "0b", "redesign", "0c", "1", "future"]);
});

test("errors: no section, duplicate id", () => {
  assert.throws(() => parseWorkListOrder("# nothing"), /no "Order of work/);
  assert.throws(() => parseWorkListOrder(doc("1 – A · 1 – B.")), /twice/);
});

const TS = 'x\nexport const TASK_CATEGORIES = ["0a", "0b", "redesign", "future"] as const;\ny\n';

test("reads and rewrites the TASK_CATEGORIES array", () => {
  assert.deepEqual(parseCategoryArray(TS), ["0a", "0b", "redesign", "future"]);
  const out = writeCategoryArray(TS, ["0a", "redesign", "0b", "future"]);
  assert.equal(out, 'x\nexport const TASK_CATEGORIES = ["0a", "redesign", "0b", "future"] as const;\ny\n');
  assert.throws(() => parseCategoryArray("nothing"), /not found/);
});

test("describeDifference: equal, reordered, missing/extra", () => {
  assert.equal(describeDifference(["a", "b"], ["a", "b"]), undefined);
  assert.match(describeDifference(["a", "b"], ["b", "a"]), /different order/);
  const d = describeDifference(["a", "b", "c"], ["a", "x"]);
  assert.match(d, /missing from TASK_CATEGORIES: b, c/);
  assert.match(d, /not in WORK_LIST: x/);
});
