import { test } from "node:test";
import assert from "node:assert/strict";
// @ts-expect-error plain browser module (no types)
import { cleanNotes, envelope, hzOf, lengthBeats, moveNotes, noteName, quantize, renderSynth, snap, toggleNote } from "../../../plugins/sound-editor/ui/synth.js";

type N = { at: number; len: number; note: number; vel: number };
const n = (at: number, len: number, note: number): N => ({ at, len, note, vel: 0.8 });

test("note names and frequencies", () => {
  assert.equal(noteName(60), "C4");
  assert.equal(noteName(69), "A4");
  assert.equal(noteName(61), "C#4");
  assert.equal(hzOf(69), 440);
  assert.ok(Math.abs(hzOf(81) - 880) < 1e-9);
});

test("cleanNotes drops bad notes, clamps, sorts and caps", () => {
  const out = cleanNotes([n(2, 1, 64), { at: "x" }, null, n(0, 1, 200), n(-3, 0, 60), n(9999, 1, 60)]) as N[];
  assert.deepEqual(out.map((x) => [x.at, x.note]), [[0, 120], [0, 60], [2, 64]].sort((a, b) => a[0] - b[0] || a[1] - b[1]));
  assert.ok(out.every((x) => x.len >= 0.25));
  assert.deepEqual(cleanNotes("nope"), []);
});

test("a tap adds a note, a second tap on it removes it, and the input is not changed", () => {
  const start: N[] = [];
  const one = toggleNote(start, 1.1, 60) as N[];
  assert.equal(start.length, 0);
  assert.deepEqual(one.map((x) => [x.at, x.note]), [[1, 60]]);
  assert.equal((toggleNote(one, 1.4, 60) as N[]).length, 0); // inside the same note
  assert.equal((toggleNote(one, 1.4, 62) as N[]).length, 2); // another pitch
});

test("snap, move and quantize stay on the grid", () => {
  assert.equal(snap(0.37), 0.25);
  assert.equal(snap(-2), 0);
  const moved = moveNotes([n(1, 1, 60)], 1.1, -2) as N[];
  assert.deepEqual([moved[0].at, moved[0].note], [2, 58]);
  const q = quantize([n(0.9, 0.6, 60)]) as N[];
  assert.deepEqual([q[0].at, q[0].len], [1, 0.5]);
  assert.equal(lengthBeats([n(1, 2, 60), n(0, 1, 62)]), 3);
});

test("the envelope rises, holds at the sustain, and dies after the release", () => {
  const o = { attack: 0.1, decay: 0.1, sustain: 0.5, release: 0.2 };
  assert.equal(envelope(0, 1, o), 0);
  assert.ok(Math.abs(envelope(0.1, 1, o) - 1) < 1e-9);
  assert.equal(envelope(0.5, 1, o), 0.5);
  assert.ok(envelope(1.1, 1, o) > 0 && envelope(1.1, 1, o) < 0.5);
  assert.equal(envelope(1.3, 1, o), 0);
});

test("renderSynth makes a track of the right length and pitch, silent when empty, and never clips", () => {
  const rate = 8000;
  assert.equal(renderSynth([], { rate }).samples[0].length, 0);
  // A4 for one beat at 120 bpm (0.5 s): about 220 cycles in a second, so ~110 zero crossings going up in 0.5 s.
  const { samples, at } = renderSynth([n(0, 1, 69)], { rate, bpm: 120, wave: "sine", release: 0.1 });
  assert.equal(at, 0);
  assert.equal(samples[0].length, Math.ceil(0.6 * rate) + 1);
  let up = 0;
  for (let i = 1; i < 0.5 * rate; i++) if (samples[0][i - 1] < 0 && samples[0][i] >= 0) up++;
  assert.ok(Math.abs(up - 220) <= 2, `crossings ${up}`);
  const chord = renderSynth([n(0, 1, 60), n(0, 1, 64), n(0, 1, 67), n(0, 1, 72)], { rate, gain: 1, wave: "square" }).samples[0];
  assert.ok(chord.every((v: number) => Math.abs(v) <= 1));
  assert.equal(chord[chord.length - 1], 0); // the release has died away, no click
});

test("an unknown waveform and a silly tempo fall back to safe values", () => {
  const out = renderSynth([n(0, 1, 60)], { rate: 8000, bpm: 99999, wave: "nope" }).samples[0];
  assert.ok(out.length > 0 && out.length < 8000);
});
