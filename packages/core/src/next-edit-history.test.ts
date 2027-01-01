import { test } from "node:test";
import assert from "node:assert/strict";
import { addEdit, editHistoryBlock, nextEditWindowRange, parseWhy } from "./next-edit-history.js";

const edit = (over: Partial<Parameters<typeof addEdit>[1]> = {}): Parameters<typeof addEdit>[1] => ({
  path: "src/a.ts",
  startLine: 2,
  endLine: 3,
  before: "old text",
  after: "new text",
  at: 1_000,
  ...over,
});

test("history: the ring keeps the last N edits, oldest first, without mutating the input", () => {
  let h = addEdit([], edit({ at: 1 }));
  h = addEdit(h, edit({ at: 2, startLine: 5, endLine: 5 }));
  h = addEdit(h, edit({ at: 3, startLine: 9, endLine: 9 }));
  assert.deepEqual(h.map((e) => e.at), [1, 2, 3]);
  const capped = addEdit(h, edit({ at: 4 }), 3);
  assert.deepEqual(capped.map((e) => e.at), [2, 3, 4]);
  assert.deepEqual(h.map((e) => e.at), [1, 2, 3]);
});

test("history: the block is numbered, newest first, and cut to the size limit", () => {
  const h = [edit({ at: 1 }), edit({ at: 2, startLine: 5, endLine: 5, after: "fresh" })];
  const block = editHistoryBlock(h);
  assert.match(block, /^1\. src\/a\.ts:5 — old text → fresh$/m);
  assert.match(block, /^2\. src\/a\.ts:2-3 — old text → new text$/m);
  assert.equal(editHistoryBlock([]), "");
  const small = editHistoryBlock(h, 40);
  assert.ok(small.length <= 40);
  assert.ok(small.startsWith("1. src/a.ts:5"));
});

test("why: a line in the window or a past edit makes it real; anything else is null", () => {
  const h = [edit({ at: 1 })];
  const win = { first: 1, last: 10 };
  assert.equal(parseWhy('{"startLine":2,"endLine":2,"text":"x"}\nwhy: line 3 needs the same guard', win, h), "line 3 needs the same guard");
  assert.equal(parseWhy("why: lines 2-3 were just changed", win, h), "lines 2-3 were just changed");
  assert.equal(parseWhy("why: src/a.ts was just edited", win, h), "src/a.ts was just edited");
  assert.equal(parseWhy("why: line 99 is far away", win, h), null);
  assert.equal(parseWhy("why: because it is nice", win, h), null);
  assert.equal(parseWhy('{"startLine":2,"endLine":2,"text":"x"}', win, h), null);
  assert.equal(parseWhy("why:   ", win, h), null);
});

test("why: the window range follows the cursor and the file size", () => {
  assert.deepEqual(nextEditWindowRange(150, 300), { first: 90, last: 210 });
  assert.deepEqual(nextEditWindowRange(1, 5), { first: 1, last: 5 });
});
