import { test } from "node:test";
import assert from "node:assert/strict";
import { applyNextEdit, editPreview, editRange, editStats, ghostPlan, isSwipeDown, type NextEdit } from "./next-edit";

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

/** Applies a 1-based line/column range to the text, like the editor does. */
function applyRange(doc: string, r: { startLine: number; startColumn: number; endLine: number; endColumn: number; text: string }): string {
  const lines = doc.split("\n");
  const off = (l: number, c: number) => lines.slice(0, l - 1).reduce((s, x) => s + x.length + 1, 0) + c - 1;
  return doc.slice(0, off(r.startLine, r.startColumn)) + r.text + doc.slice(off(r.endLine, r.endColumn));
}

test("ghost diff: one range gives the same text as the card (one undo step)", () => {
  const doc = "a\nb\nc";
  const edits: NextEdit[] = [
    { startLine: 2, endLine: 2, text: "B" },
    { startLine: 2, endLine: 2, text: "" },
    { startLine: 1, endLine: 0, text: "x\ny" },
    { startLine: 3, endLine: 2, text: "x" },
    { startLine: 4, endLine: 3, text: "d" },
    { startLine: 2, endLine: 3, text: "Z" },
    { startLine: 3, endLine: 3, text: "" },
    { startLine: 1, endLine: 3, text: "" },
    { startLine: 1, endLine: 3, text: "only" },
  ];
  for (const e of edits) {
    const r = editRange(doc, e);
    assert.ok(r, JSON.stringify(e));
    assert.equal(applyRange(doc, r), applyNextEdit(doc, e), JSON.stringify(e));
  }
  assert.equal(editRange(doc, { startLine: 5, endLine: 5, text: "x" }), null);
});

test("ghost diff: removed lines and where the added lines show", () => {
  assert.deepEqual(ghostPlan({ startLine: 2, endLine: 3, text: "x\ny" }), { removed: { from: 2, to: 3 }, afterLine: 3, added: ["x", "y"] });
  assert.deepEqual(ghostPlan({ startLine: 2, endLine: 2, text: "" }), { removed: { from: 2, to: 2 }, afterLine: 2, added: [] });
  assert.deepEqual(ghostPlan({ startLine: 1, endLine: 0, text: "x" }), { removed: null, afterLine: 0, added: ["x"] });
});
