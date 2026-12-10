import { test } from "node:test";
import assert from "node:assert/strict";
import { applyNextEdit, editPreview, editStats, editWhy, isSwipeDown } from "./next-edit";

const doc = "a\nb\nc";
const L = (he: string, _en: string) => he;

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

test("next edit card: Why shows the model's reason, or a local one with the edited lines", () => {
  const one = { startLine: 2, endLine: 2, text: "x" };
  assert.equal(editWhy(one, "The caller now passes the new argument.", L), "The caller now passes the new argument.");
  assert.equal(editWhy(one, "  one\nshort  reason  ", L), "one short reason");
  assert.equal(editWhy(one, "r".repeat(400), L).length, 300);
  const many = { startLine: 3, endLine: 5, text: "x" };
  assert.ok(editWhy(many, undefined, L).includes("3–5"));
  assert.ok(editWhy(one, undefined, L).includes("2"));
});
