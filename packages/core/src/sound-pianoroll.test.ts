import { test } from "node:test";
import assert from "node:assert/strict";
// @ts-expect-error plain browser JS, no types
import { ROLL, cellAt, drawRoll, isBlack, noteRect, rollBeats, rollSize } from "../../../plugins/sound-editor/ui/pianoroll.js";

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
