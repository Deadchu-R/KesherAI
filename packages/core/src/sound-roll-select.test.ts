import { test } from "node:test";
import assert from "node:assert/strict";
// @ts-expect-error plain browser JS, no types
import { ROLL, noteRect } from "../../../plugins/sound-editor/ui/pianoroll.js";
// @ts-expect-error plain browser JS, no types
import { allIndexes, clampShift, deleteSelection, duplicateSelection, mergeBand, moveSelection, notesInBox, shiftIndexed, toggleIndex, transposeSelection } from "../../../plugins/sound-editor/ui/roll-select.js";

const N = (at: number, note: number, len = 1) => ({ at, len, note, vel: 0.8 });
const three = [N(0, 60), N(1, 64), N(4, 67, 2)];

test("a rubber band picks the notes it touches, from any corner", () => {
  const a = noteRect(three[0])!, b = noteRect(three[1])!;
  assert.deepEqual(notesInBox(three, { x0: a.x - 2, y0: a.y - 2, x1: a.x + 3, y1: a.y + 3 }), [0]);
  assert.deepEqual(notesInBox(three, { x0: b.x + b.w, y0: a.y + a.h, x1: a.x, y1: b.y }), [0, 1], "reversed corners");
  assert.deepEqual(notesInBox(three, { x0: 0, y0: 0, x1: 2, y1: 2 }), []);
  assert.deepEqual(notesInBox([N(0, ROLL.low - 5)], { x0: 0, y0: 0, x1: 999, y1: 999 }), [], "off the rows shown");
});

test("toggle and merge keep the list sorted and without repeats", () => {
  assert.deepEqual(toggleIndex([0, 2], 1), [0, 1, 2]);
  assert.deepEqual(toggleIndex([0, 1, 2], 1), [0, 2]);
  assert.deepEqual(mergeBand([0, 2], [1, 2], true), [0, 1, 2]);
  assert.deepEqual(mergeBand([0, 2], [1], false), [1]);
  assert.deepEqual(allIndexes(3), [0, 1, 2]);
});

test("moving the selection keeps its shape and follows the notes through the sort", () => {
  const r = moveSelection(three, [0, 1], 4, 2, 0.25);
  assert.deepEqual(r.notes.map((n: { at: number; note: number }) => [n.at, n.note]), [[4, 67], [4, 62], [5, 66]].sort((a, b) => a[0] - b[0] || a[1] - b[1]));
  assert.equal(r.sel.length, 2);
  for (const i of r.sel) assert.ok([62, 66].includes(r.notes[i].note));
  assert.deepEqual(three[0], N(0, 60), "the input is untouched");
});

test("a move is cut back as a group at the walls, not note by note", () => {
  assert.deepEqual(clampShift(three, [0, 1], -9, 0), { dBeats: 0, dNotes: 0 });
  const r = moveSelection(three, [0, 1], -9, 0);
  assert.deepEqual(r.notes.map((n: { at: number; note: number }) => n.at), [0, 1, 4]);
  const up = clampShift(three, [0, 2], 0, 99);
  assert.equal(up.dNotes, ROLL.high - 67);
  assert.equal(clampShift(three, [], 3, 3).dBeats, 0);
});

test("shiftIndexed keeps the indexes so a drag can run on it live", () => {
  const l = shiftIndexed(three, [2], 1, -1, 0.25);
  assert.deepEqual(l[2], { ...three[2], at: 5, note: 66 });
  assert.equal(l[0], three[0]);
});

test("transpose by a semitone and an octave stays on the rows shown", () => {
  assert.deepEqual(transposeSelection(three, [0], 12).notes.map((n: { at: number; note: number }) => n.note), [72, 64, 67]);
  const top = transposeSelection([N(0, ROLL.high)], [0], 5);
  assert.equal(top.notes[0].note, ROLL.high);
});

test("delete removes only the selection", () => {
  const r = deleteSelection(three, [0, 2]);
  assert.deepEqual(r.notes, [three[1]]);
  assert.deepEqual(r.sel, []);
});

test("duplicate puts a copy right after the selection and selects the copy", () => {
  const r = duplicateSelection(three, [0, 1], 0.25);
  assert.equal(r.notes.length, 5);
  assert.deepEqual(r.sel.map((i: number) => r.notes[i].at), [2, 3]);
  const again = duplicateSelection(r.notes, r.sel, 0.25);
  assert.deepEqual(again.sel.map((i: number) => again.notes[i].at), [4, 5], "a second press repeats the pattern");
});

test("duplicate does nothing when the copy would not fit", () => {
  const edge = [N(511, 60)];
  const r = duplicateSelection(edge, [0], 0.25);
  assert.equal(r.notes.length, 1);
});
