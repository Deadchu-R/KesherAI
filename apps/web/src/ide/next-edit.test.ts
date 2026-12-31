import { test } from "node:test";
import assert from "node:assert/strict";
import { applyNextEdit, editPreview, editStats, ghostChange, isSwipeDown } from "./next-edit";

const doc = "a\nb\nc";

test("next edit card: replace, delete, insert and append", () => {
  assert.equal(applyNextEdit(doc, { startLine: 2, endLine: 2, text: "x\ny" }), "a\nx\ny\nc");
  assert.equal(applyNextEdit(doc, { startLine: 2, endLine: 3, text: "" }), "a");
  assert.equal(applyNextEdit(doc, { startLine: 2, endLine: 1, text: "n" }), "a\nn\nb\nc");
  assert.equal(applyNextEdit(doc, { startLine: 4, endLine: 3, text: "d" }), "a\nb\nc\nd");
  assert.equal(applyNextEdit(doc, { startLine: 9, endLine: 9, text: "z" }), null);
  assert.equal(applyNextEdit("a", { startLine: 1, endLine: 5, text: "z" }), null);
});

test("next edit card: +/- counts and the preview", () => {
  assert.deepEqual(editStats(doc, { startLine: 2, endLine: 2, text: "x\ny\nz" }), { added: 3, removed: 1 });
  assert.deepEqual(editStats(doc, { startLine: 2, endLine: 3, text: "" }), { added: 0, removed: 2 });
  assert.deepEqual(editStats(doc, { startLine: 1, endLine: 0, text: "n" }), { added: 1, removed: 0 });
  const p = editPreview(doc, { startLine: 2, endLine: 3, text: `${"w".repeat(200)}` });
  assert.deepEqual(p.old, ["b", "c"]);
  assert.equal(p.next[0]!.length, 120);
});

test("next edit card: only a clear downward swipe dismisses", () => {
  assert.equal(isSwipeDown(100, 100, 105, 200), true);
  assert.equal(isSwipeDown(100, 100, 100, 130), false);
  assert.equal(isSwipeDown(100, 100, 220, 190), false);
});

test("ghost change: replace, delete, insert and append", () => {
  assert.deepEqual(ghostChange(doc, { startLine: 2, endLine: 2, text: "x\ny" }), { removed: { startLine: 2, endLine: 2 }, added: ["x", "y"] });
  assert.deepEqual(ghostChange(doc, { startLine: 2, endLine: 3, text: "" }), { removed: { startLine: 2, endLine: 3 }, added: [] });
  assert.deepEqual(ghostChange(doc, { startLine: 2, endLine: 1, text: "n" }), { removed: null, added: ["n"] });
  assert.deepEqual(ghostChange(doc, { startLine: 4, endLine: 3, text: "d" }), { removed: null, added: ["d"] });
  assert.deepEqual(ghostChange(doc, { startLine: 1, endLine: 0, text: "n" }), { removed: null, added: ["n"] });
  assert.equal(ghostChange(doc, { startLine: 9, endLine: 9, text: "z" }), null);
  assert.equal(ghostChange("a", { startLine: 1, endLine: 5, text: "z" }), null);
  // A Hebrew line is kept as-is, in the added lines.
  assert.deepEqual(ghostChange(doc, { startLine: 2, endLine: 2, text: "שלום" }), { removed: { startLine: 2, endLine: 2 }, added: ["שלום"] });
});
