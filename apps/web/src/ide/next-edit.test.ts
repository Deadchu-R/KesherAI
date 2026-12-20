import { test } from "node:test";
import assert from "node:assert/strict";
import { applyNextEdit, editRange, ghostDelay, editPreview, editStats, isSwipeDown } from "./next-edit";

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

test("ghost edit: one range gives the same text as applyNextEdit; delay by last character", () => {
  const apply = (d: string, e: { startLine: number; endLine: number; text: string }) => {
    const r = editRange(d, e)!;
    const at = (l: number, c: number) => d.split("\n").slice(0, l - 1).reduce((s, x) => s + x.length + 1, 0) + c - 1;
    return d.slice(0, at(r.startLine, r.startCol)) + r.text + d.slice(at(r.endLine, r.endCol));
  };
  for (const e of [{ startLine: 2, endLine: 2, text: "x\ny" }, { startLine: 2, endLine: 3, text: "" }, { startLine: 1, endLine: 1, text: "" }, { startLine: 2, endLine: 1, text: "n" }, { startLine: 4, endLine: 3, text: "d" }, { startLine: 1, endLine: 3, text: "" }]) {
    assert.equal(apply(doc, e), applyNextEdit(doc, e), JSON.stringify(e));
  }
  assert.equal(editRange(doc, { startLine: 9, endLine: 9, text: "z" }), null);
  assert.equal(ghostDelay(";"), 250);
  assert.equal(ghostDelay("a"), 400);
});

test("next edit card: only a clear downward swipe dismisses", () => {
  assert.equal(isSwipeDown(100, 100, 105, 200), true);
  assert.equal(isSwipeDown(100, 100, 100, 130), false);
  assert.equal(isSwipeDown(100, 100, 220, 190), false);
});
