import assert from "node:assert/strict";
import { test } from "node:test";
import { ROW_STEP, windowRows } from "./list-window";

const list = Array.from({ length: 500 }, (_, i) => i);

test("windowRows: a short list is drawn whole", () => {
  assert.deepEqual(windowRows([1, 2, 3], ROW_STEP), { rows: [1, 2, 3], hidden: 0 });
});

test("windowRows: a long list draws its first rows and counts the rest", () => {
  const w = windowRows(list, 60);
  assert.equal(w.rows.length, 60);
  assert.equal(w.rows[59], 59);
  assert.equal(w.hidden, 440);
});

test("windowRows: a kept row past the limit is drawn too, in order", () => {
  const w = windowRows(list, 10, (n) => n === 321);
  assert.equal(w.rows.length, 11);
  assert.equal(w.rows.at(-1), 321);
  assert.equal(w.hidden, 489);
});

test("windowRows: a zero or negative limit draws only the kept rows", () => {
  assert.deepEqual(windowRows([1, 2, 3], 0, (n) => n === 2), { rows: [2], hidden: 2 });
  assert.deepEqual(windowRows([1, 2, 3], -5), { rows: [], hidden: 3 });
});
