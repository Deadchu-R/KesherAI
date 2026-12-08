import { test } from "node:test";
import assert from "node:assert/strict";
// @ts-expect-error plain browser JS, no types
import { ROLL, cellAt, dragNote, drawRoll, hitNote, isBlack, noteRect, rollBeats, rollSize } from "../../../plugins/sound-editor/ui/pianoroll.js";

test("the roll is at least 8 beats, leaves room after the notes, and stops at the grid limit", () => {
  assert.equal(rollBeats(0), 8);
  assert.equal(rollBeats(10.2), 15);
  assert.equal(rollBeats(100000), 512);
});

test("a tap maps to a snapped beat and a pitch, and the gutter and outside give null", () => {
  const top = ROLL.high, x = ROLL.gutterPx;
  assert.deepEqual(cellAt(x + 5, 3, 8), { beat: 0, note: top });
  assert.deepEqual(cellAt(x + ROLL.beatPx * 2.6, ROLL.rowPx * 2 + 1, 8), { beat: 2.5, note: top - 2 });
  assert.deepEqual(cellAt(x + ROLL.beatPx * 2.6, 1, 8, 1), { beat: 2, note: top });
  assert.equal(cellAt(5, 5, 8), null, "gutter");
  assert.equal(cellAt(x + 8 * ROLL.beatPx, 5, 8), null, "past the last beat");
  assert.equal(cellAt(x + 5, rollSize(8).h + 1, 8), null, "below the lowest row");
});

test("a note's rectangle sits on its row and beat; pitches off the roll have none", () => {
  assert.deepEqual(noteRect({ at: 1, len: 2, note: ROLL.high }), { x: ROLL.gutterPx + ROLL.beatPx, y: 0, w: 2 * ROLL.beatPx - 1, h: ROLL.rowPx - 1 });
  assert.equal(noteRect({ at: 0, len: 1, note: ROLL.low - 1 }), null);
  assert.ok(noteRect({ at: 0, len: 0.01, note: 60 })!.w >= 4, "a tiny note stays tappable");
});

test("black keys are found by pitch class", () => {
  assert.deepEqual([60, 61, 62, 63, 66, 70, 71].map(isBlack), [false, true, false, true, true, true, false]);
});

test("drawRoll paints a rectangle for each note on the canvas it is given", () => {
  const calls: string[] = [];
  const g = new Proxy({}, { get: (_t, k) => (k === "fillRect" ? (...a: number[]) => calls.push(a.join(",")) : () => undefined), set: () => true });
  drawRoll(g, 8, [{ at: 0, len: 1, note: 60 }], { ink: "#fff", accent: "#00f", line: "#444", dark: "#111" });
  const r = noteRect({ at: 0, len: 1, note: 60 });
  assert.ok(calls.includes(`${r.x},${r.y},${r.w},${r.h}`));
});

test("a tap on a note finds it, its right end is the resize grip, and the top note wins", () => {
  const n = { at: 1, len: 2, note: 60 }, r = noteRect(n)!;
  assert.deepEqual(hitNote([n], r.x + 5, r.y + 3), { index: 0, zone: "body" });
  assert.deepEqual(hitNote([n], r.x + r.w - 4, r.y + 3), { index: 0, zone: "end" });
  assert.deepEqual(hitNote([n], r.x + r.w + 3, r.y + 3), { index: 0, zone: "end" }, "a few pixels past the end still grabs a thin note");
  assert.equal(hitNote([n], r.x + r.w + 6, r.y + 3), null);
  assert.equal(hitNote([n], r.x + 5, r.y + ROLL.rowPx + 1), null, "the row below");
  assert.equal(hitNote([{ ...n, note: ROLL.low - 5 }], r.x + 5, r.y + 3), null, "a pitch off the roll");
  assert.equal(hitNote([n, { ...n, len: 1 }], r.x + 5, r.y + 3)!.index, 1);
  const thin = noteRect({ at: 0, len: 0.25, note: 60 })!;
  assert.equal(hitNote([{ at: 0, len: 0.25, note: 60 }], thin.x + 1, thin.y + 2)!.zone, "body", "the grip is at most half a thin note");
});

test("dragging a note moves it on the snap and the rows; dragging its end changes the length; both stay inside", () => {
  const n = { at: 2, len: 1, note: 60, vel: 0.5 };
  assert.deepEqual(dragNote(n, "body", ROLL.beatPx, -ROLL.rowPx * 2), { at: 3, len: 1, note: 62, vel: 0.5 });
  assert.deepEqual(dragNote(n, "body", ROLL.beatPx * 0.3, 0, 0.5), { ...n, at: 2.5 }, "snapped to the step");
  assert.equal(dragNote(n, "body", -ROLL.beatPx * 9, 0).at, 0, "not before the start");
  assert.equal(dragNote(n, "body", 0, ROLL.rowPx * 99).note, ROLL.low);
  assert.equal(dragNote(n, "body", 0, -ROLL.rowPx * 99).note, ROLL.high);
  assert.equal(dragNote(n, "body", ROLL.beatPx * 9999, 0).at, 511, "the note still ends inside the grid");
  assert.deepEqual(dragNote(n, "end", ROLL.beatPx * 2, 99), { ...n, len: 3 }, "the end ignores the vertical move");
  assert.equal(dragNote(n, "end", -ROLL.beatPx * 5, 0).len, 0.25, "never shorter than one step");
  assert.equal(dragNote(n, "end", ROLL.beatPx * 9999, 0).len, 510);
  assert.equal(n.at, 2, "the original is untouched");
});
