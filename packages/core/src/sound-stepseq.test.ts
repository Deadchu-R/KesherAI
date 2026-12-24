import { test } from "node:test";
import assert from "node:assert/strict";
import { DEFAULT_ROWS, NUDGE_MAX, STEP, clearRow, cycleStep, gridOf, nextVel, nudgeOf, nudgeStep, offGrid, stepOf, paintMode, paintSteps, rowVelocity, rowsFor, setRowVelocity, setStep, stepAtTime, stepsFor } from "../../../plugins/sound-editor/ui/stepseq.js";
import { parseSteps } from "./roll-tools.js";
import { cleanNotes } from "../../../plugins/sound-editor/ui/synth.js";

type N = { at: number; len: number; note: number; vel: number };
const hit = (step: number, note: number, vel = 0.8): N => ({ at: step * STEP, len: STEP, note, vel });

test("the default rows are the common kit, hats on top and the kick at the bottom", () => {
  assert.deepEqual(rowsFor([]), DEFAULT_ROWS);
  assert.equal(DEFAULT_ROWS[DEFAULT_ROWS.length - 1], 36);
});

test("a drum pitch outside the default rows gets a row of its own, so nothing from a MIDI file is hidden", () => {
  const rows = rowsFor([hit(0, 56), hit(1, 54), hit(2, 56), hit(3, 60 /* not a kit pitch */)]);
  assert.deepEqual(rows, [...DEFAULT_ROWS, 56, 54]);
});

test("the grid holds the loudest hit of each cell and ignores steps beyond its length", () => {
  const notes = [hit(0, 36, 0.5), hit(0, 36, 0.9), hit(4, 38), hit(20, 36)];
  const g = gridOf(notes, 16, DEFAULT_ROWS);
  const kick = DEFAULT_ROWS.indexOf(36), snare = DEFAULT_ROWS.indexOf(38);
  assert.equal(g[kick]![0], 0.9);
  assert.equal(g[snare]![4], 0.8);
  assert.equal(g[kick]!.length, 16);
  assert.equal(g[kick]!.reduce((a: number, b: number) => a + b, 0), 0.9, "the hit on step 20 is outside 16 steps");
  assert.equal(gridOf(notes, 32, DEFAULT_ROWS)[kick]![20], 0.8);
});

test("a pattern needs 16 steps, or 32 when a hit starts in the second bar", () => {
  assert.equal(stepsFor([]), 16);
  assert.equal(stepsFor([hit(15, 36)]), 16);
  assert.equal(stepsFor([hit(16, 36)]), 32);
});

test("setStep puts a one-step hit on the grid line, replaces what was there, and 0 removes it", () => {
  let n: N[] = setStep([], 36, 4, 0.8);
  assert.deepEqual(n, [{ at: 1, len: 0.25, note: 36, vel: 0.8 }]);
  n = setStep(n, 36, 4, 1);
  assert.equal(n.length, 1);
  assert.equal(n[0]!.vel, 1);
  n = setStep(n, 38, 4, 0.5);
  assert.equal(n.length, 2);
  n = setStep(n, 36, 4, 0);
  assert.deepEqual(n.map((x) => x.note), [38]);
  const before = [hit(0, 36)];
  setStep(before, 36, 0, 0);
  assert.equal(before.length, 1, "the old list is untouched");
});

test("a tap cycles empty, the row's level, the accent, off", () => {
  assert.equal(nextVel(0, 0.6), 0.6);
  assert.equal(nextVel(0.6, 0.6), 1);
  assert.equal(nextVel(0.3, 0.6), 1, "a softer hit from a file goes to the accent too");
  assert.equal(nextVel(1, 0.6), 0);
  assert.equal(nextVel(0, 1), 1);
  let n: N[] = [];
  for (const expect of [0.6, 1, 0]) {
    n = cycleStep(n, 42, 2, 0.6);
    assert.equal(n.find((x) => x.note === 42)?.vel ?? 0, expect);
  }
  assert.equal(n.length, 0);
});

test("the row level is the average of its hits and the slider sets all of them", () => {
  const notes = [hit(0, 38, 0.4), hit(4, 38, 0.8), hit(0, 36, 1)];
  assert.ok(Math.abs(rowVelocity(notes, 38) - 0.6) < 1e-9);
  assert.equal(rowVelocity(notes, 49), 0.8, "no hits: the normal level");
  const louder = setRowVelocity(notes, 38, 1.5);
  assert.deepEqual(louder.filter((x: N) => x.note === 38).map((x: N) => x.vel), [1, 1]);
  assert.equal(louder.find((x: N) => x.note === 36)!.vel, 1);
  assert.equal(setRowVelocity(notes, 38, 0).find((x: N) => x.note === 38)!.vel, 0.05, "never silent: that is what removing is for");
});

test("clearing a row leaves the others, and off-grid hits are counted and kept", () => {
  const notes = [hit(0, 36), hit(1, 38), { at: 0.33, len: 0.25, note: 42, vel: 0.8 }];
  assert.deepEqual(clearRow(notes, 36).map((x: N) => x.note), [38, 42]);
  assert.equal(offGrid(notes), 1);
  assert.equal(offGrid([hit(3, 36)]), 0);
});

test("steps and the piano roll are one pattern: a roll note on a sixteenth shows as a lit step and the other way round", () => {
  const drawn = cleanNotes([{ at: 1.5, len: 0.5, note: 38, vel: 0.9 }]);
  assert.equal(gridOf(drawn, 16, DEFAULT_ROWS)[DEFAULT_ROWS.indexOf(38)]![6], 0.9);
  const back = setStep(drawn, 38, 6, 0);
  assert.equal(back.length, 0);
});

test("a pattern written in the chat (piano_roll steps) lands on the same cells the sequencer shows", () => {
  const notes = cleanNotes(parseSteps({ kick: "x...x...x...x...", snare: "....X.......X...", hat: "o.o.o.o.o.o.o.o." }));
  const g = gridOf(notes, 16, DEFAULT_ROWS);
  assert.deepEqual(g[DEFAULT_ROWS.indexOf(36)]!.map((v: number) => (v ? 1 : 0)), [1,0,0,0,1,0,0,0,1,0,0,0,1,0,0,0]);
  assert.equal(g[DEFAULT_ROWS.indexOf(38)]![4], 1);
  assert.equal(g[DEFAULT_ROWS.indexOf(42)]![2], 0.45);
  assert.equal(stepsFor(notes), 16);
});

test("paint by dragging: an empty start lights the empty cells of the range and keeps a lit accent as it is", () => {
  const start = [hit(2, 36, 1)];
  assert.equal(paintMode(0), "paint");
  const out = paintSteps(start, 36, 0, 4, "paint", 0.6, 16);
  const row = gridOf(out, 16, DEFAULT_ROWS)[DEFAULT_ROWS.indexOf(36)]!;
  assert.deepEqual(row.slice(0, 6), [0.6, 0.6, 1, 0.6, 0.6, 0]);
  assert.equal(start.length, 1, "the old list is untouched");
});

test("paint by dragging: a lit start erases the range, in either direction, and only the dragged row", () => {
  const notes = [hit(0, 36), hit(1, 36), hit(2, 36), hit(3, 36), hit(1, 38)];
  assert.equal(paintMode(0.8), "erase");
  const out = paintSteps(notes, 36, 2, 0, "erase", 0.8, 16);
  assert.deepEqual(out.map((n: N) => [n.note, n.at / STEP]).sort(), [[36, 3], [38, 1]]);
});

test("paint by dragging: the range is clamped to the grid and a drag back from the start gives a shorter range", () => {
  const long = paintSteps([], 42, 14, 40, "paint", 0.8, 16);
  assert.deepEqual(long.map((n: N) => n.at / STEP), [14, 15]);
  const back = paintSteps([], 42, 3, 1, "paint", 0.8, 16);
  assert.deepEqual(back.map((n: N) => n.at / STEP), [1, 2, 3]);
});

test("nudge pushes a hit early or late inside its own step, and the cell keeps it", () => {
  let notes = setStep([], 38, 4, 0.8);
  assert.equal(nudgeOf(notes, 38, 4), 0);
  notes = nudgeStep(notes, 38, 4, 0.2);
  assert.equal(nudgeOf(notes, 38, 4), 0.2);
  assert.ok(Math.abs(notes[0].at - 4.2 * STEP) < 1e-9);
  assert.equal(stepOf(notes[0]), 4, "still on its step");
  assert.equal(gridOf(notes, 16, rowsFor(notes))[rowsFor(notes).indexOf(38)][4], 0.8);
  assert.equal(nudgeOf(nudgeStep(notes, 38, 4, -9), 38, 4), -NUDGE_MAX, "never more than 45% either way");
  assert.equal(nudgeOf(nudgeStep(notes, 38, 4, 9), 38, 4), NUDGE_MAX);
  assert.equal(nudgeOf(nudgeStep(notes, 38, 4, Number.NaN), 38, 4), 0, "a bad number puts it back on the step");
  assert.equal(nudgeStep(notes, 38, 5, 0.2), notes, "no hit there: the same list");
  // changing the level (a tap) keeps the nudge; the first step cannot go before the start
  const accent = cycleStep(notes, 38, 4, 0.8, 16, rowsFor(notes));
  assert.equal(accent[0].vel, 1);
  assert.equal(nudgeOf(accent, 38, 4), 0.2);
  assert.equal(nudgeOf(nudgeStep(setStep([], 36, 0, 0.8), 36, 0, -0.4), 36, 0), 0);
  assert.equal(nudgeOf(setStep(notes, 38, 4, 0), 38, 4), 0, "taking the hit away takes the nudge with it");
});

test("the step heard during play: a sixteenth each, nothing before the start or after the pattern", () => {
  // 120 bpm: a sixteenth lasts 0.125 s.
  assert.equal(stepAtTime(0, 120, 16), 0);
  assert.equal(stepAtTime(0.13, 120, 16), 1);
  assert.equal(stepAtTime(1.99, 120, 16), 15);
  assert.equal(stepAtTime(2, 120, 16), -1);
  assert.equal(stepAtTime(-0.01, 120, 16), -1);
  assert.equal(stepAtTime(0.13, 9999, 16), 2, "the bpm limits of the synth");
});
