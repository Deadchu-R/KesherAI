import { test } from "node:test";
import assert from "node:assert/strict";
// @ts-expect-error plain browser module (no types)
import { DRUM_KINDS, DRUM_RANGE, drumLabel, renderDrums, renderRoll } from "../../../plugins/sound-editor/ui/drums.js";
// @ts-expect-error plain browser module (no types)
import { ROLL, cellAt, noteRect, setRollMode } from "../../../plugins/sound-editor/ui/pianoroll.js";
// @ts-expect-error plain browser module (no types)
import { renderSynth } from "../../../plugins/sound-editor/ui/synth.js";

const hit = (at: number, note: number, vel = 1) => ({ at, len: 0.25, note, vel });
const peak = (a: Float32Array, from = 0, to = a.length) => { let m = 0; for (let i = from; i < Math.min(to, a.length); i++) m = Math.max(m, Math.abs(a[i]!)); return m; };

test("every drum row has a kind and a name", () => {
  for (let n = DRUM_RANGE.low; n <= DRUM_RANGE.high; n++) { assert.ok(DRUM_KINDS[n], `kind ${n}`); assert.ok(drumLabel(n), `label ${n}`); }
  assert.equal(drumLabel(60), "");
});

test("each drum makes sound, never passes full scale and is the same every time", () => {
  const rate = 22050;
  for (let note = DRUM_RANGE.low; note <= DRUM_RANGE.high; note++) {
    const a = renderDrums([hit(0, note)], { bpm: 120, rate }).samples[0], b = renderDrums([hit(0, note)], { bpm: 120, rate }).samples[0];
    assert.ok(peak(a) > 0.05, `note ${note} is audible`);
    assert.ok(peak(a) <= 1);
    assert.deepEqual(a, b);
    assert.ok(a.every(Number.isFinite));
  }
});

test("a kick is low, a hat is bright, and velocity scales the hit", () => {
  const rate = 22050;
  const crossings = (a: Float32Array, n: number) => { let c = 0; for (let i = 1; i < n; i++) if (a[i - 1]! < 0 !== a[i]! < 0) c++; return c; };
  const kick = renderDrums([hit(0, 36)], { rate }).samples[0], hat = renderDrums([hit(0, 42)], { rate }).samples[0];
  assert.ok(crossings(hat, 500) > crossings(kick, 500) * 3);
  const loud = peak(renderDrums([hit(0, 38, 1)], { rate }).samples[0]), soft = peak(renderDrums([hit(0, 38, 0.3)], { rate }).samples[0]);
  assert.ok(soft < loud * 0.6);
});

test("hits land at their beat, notes outside the kit are silent, no notes gives an empty track", () => {
  const rate = 8000, out = renderDrums([hit(2, 36), hit(0, 61)], { bpm: 120, rate }).samples[0]; // beat 2 at 120 bpm = 1 s
  assert.equal(peak(out, 0, rate - 10), 0);
  assert.ok(peak(out, rate, rate + 400) > 0.1);
  assert.equal(renderDrums([], {}).samples[0].length, 0);
  assert.equal(renderDrums([hit(0, 61)], {}).samples[0].length, 0);
});

test("renderRoll picks the kit for drums and the synth otherwise", () => {
  const rate = 8000, notes = [hit(0, 36)];
  assert.deepEqual(renderRoll(renderSynth, notes, { wave: "drums", rate }), renderDrums(notes, { rate }));
  assert.deepEqual(renderRoll(renderSynth, notes, { wave: "saw", rate }), renderSynth(notes, { wave: "saw", rate }));
});

test("the roll shows the drum rows in drum mode and the melody rows again after", () => {
  try {
    setRollMode(true);
    assert.deepEqual([ROLL.low, ROLL.high], [35, 59]);
    assert.ok(noteRect({ at: 0, len: 1, note: 36 }));
    assert.equal(noteRect({ at: 0, len: 1, note: 70 }), null);
    assert.equal(cellAt(ROLL.gutterPx + 5, 0, 8)?.note, 59);
  } finally { setRollMode(false); }
  assert.deepEqual([ROLL.low, ROLL.high, ROLL.gutterPx], [48, 84, 34]);
});
