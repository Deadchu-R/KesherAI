import { test } from "node:test";
import assert from "node:assert/strict";
// @ts-expect-error plain browser modules (no types)
import { MODEL, WINDOW_HOP, assembleFrames, cleanActivations, extractNotes, frameWindows, limitVoices, summary, toGridNotes, toModelRate } from "../../../plugins/sound-editor/ui/pitch-notes.js";
// @ts-expect-error plain browser module (no types)
import { noteName } from "../../../plugins/sound-editor/ui/synth.js";
// @ts-expect-error plain browser module (no types)
import { PitchError, humToNotes } from "../../../plugins/sound-editor/ui/basic-pitch.js";

const P = MODEL.pitches as number;
/** A fixture: frames/onsets for notes given as [midi, startFrame, endFrame]. */
function fixture(n: number, notes: Array<[number, number, number]>) {
  const frames = Array.from({ length: n }, () => new Float32Array(P));
  const onsets = Array.from({ length: n }, () => new Float32Array(P));
  for (const [m, a, b] of notes) {
    for (let t = a; t < b; t++) frames[t][m - MODEL.lowest] = 0.9;
    onsets[a][m - MODEL.lowest] = 0.9;
  }
  return { frames, onsets };
}

test("toModelRate halves 44.1 kHz and keeps a ramp's shape", () => {
  const src = Float32Array.from({ length: 44100 }, (_, i) => i / 44100);
  const out = toModelRate(src, 44100) as Float32Array;
  assert.equal(out.length, 22050);
  assert.ok(Math.abs(out[11025] - 0.5) < 1e-3);
  assert.equal(toModelRate(new Float32Array(0), 44100).length, 0);
  assert.equal(toModelRate(src, 0).length, 0);
});

test("frameWindows: model-sized windows, silence in front, one more per hop", () => {
  const audio = new Float32Array(MODEL.rate * 5).fill(0.5);
  const w = frameWindows(audio) as Float32Array[];
  assert.ok(w.every((x) => x.length === MODEL.window));
  assert.equal(w[0][0], 0);
  assert.equal(w[0][4000], 0.5);
  assert.equal(w.length, Math.ceil((audio.length + 3840) / WINDOW_HOP));
  assert.deepEqual(frameWindows(new Float32Array(0)), []);
});

test("cleanActivations makes untrusted output safe and refuses wrong shapes", () => {
  const row = Array.from({ length: P }, (_, i) => (i === 0 ? NaN : i === 1 ? 5 : i === 2 ? -1 : 0.5));
  const [r] = cleanActivations([row]) as Float32Array[];
  assert.deepEqual([r[0], r[1], r[2], r[3]], [0, 1, 0, 0.5]);
  assert.throws(() => cleanActivations([[0.1, 0.2]]), /wrong shape/);
  assert.throws(() => cleanActivations("x"), /wrong shape/);
  assert.throws(() => cleanActivations(new Array(100000).fill(row)), /wrong shape/);
});

test("assembleFrames places frames by time across windows without drift", () => {
  const samples = WINDOW_HOP * 3;
  const wins = [0, 1, 2, 3].map((w) => Array.from({ length: 172 }, (_, k) => Float32Array.from({ length: P }, () => w * 1000 + k)));
  const frames = assembleFrames(wins, samples) as Float32Array[];
  assert.equal(frames.length, Math.floor(samples / MODEL.hop));
  assert.equal(frames[0][0], 15); // window 0, frame 15 is the first real audio
  const f = Math.floor(WINDOW_HOP / MODEL.hop) + 2; // just after the second window's start
  assert.equal(Math.floor(frames[f][0] / 1000), 1);
  assert.ok(frames[f][0] % 1000 >= 15 && frames[f][0] % 1000 < 157);
});

test("extractNotes finds notes with their times, drops short ones and tidies neighbours", () => {
  const { frames, onsets } = fixture(200, [[60, 10, 50], [64, 60, 120], [67, 130, 135]]);
  frames[20][61 - MODEL.lowest] = 0.8; // a leak onto the next key: silenced by the note's neighbours
  const notes = extractNotes(frames, onsets) as Array<{ start: number; end: number; midi: number; amp: number }>;
  assert.deepEqual(notes.map((n) => n.midi), [60, 64]); // the 5-frame note is too short
  const sec = (f: number) => (f * MODEL.hop) / MODEL.rate;
  assert.ok(Math.abs(notes[0].start - sec(10)) < 1e-9 && Math.abs(notes[0].end - sec(50 + 11) + 0) < 0.2);
  assert.ok(notes[0].amp > 0.85 && notes[0].amp <= 0.9);
});

test("extractNotes keeps a note across a short dip and ends it after a long one", () => {
  const { frames, onsets } = fixture(120, [[69, 5, 100]]);
  for (let t = 40; t < 46; t++) frames[t][69 - MODEL.lowest] = 0; // 6 frames dip < 11
  const [one] = extractNotes(frames, onsets, { inferOnsets: false }) as Array<{ end: number }>;
  assert.ok(one.end > (90 * MODEL.hop) / MODEL.rate);
  for (let t = 40; t < 60; t++) frames[t][69 - MODEL.lowest] = 0; // 20 frames dip
  const [cut] = extractNotes(frames, onsets, { inferOnsets: false }) as Array<{ end: number }>;
  assert.ok(cut.end < (45 * MODEL.hop) / MODEL.rate);
});

test("extractNotes: one voice keeps the stronger of two overlapping notes, more voices keep both", () => {
  const { frames, onsets } = fixture(120, [[60, 10, 80], [67, 30, 100]]);
  for (let t = 30; t < 100; t++) frames[t][67 - MODEL.lowest] = 0.6;
  const mono = extractNotes(frames, onsets) as Array<{ midi: number }>;
  assert.deepEqual(mono.map((n) => n.midi), [60]);
  const poly = extractNotes(frames, onsets, { voices: 3 }) as Array<{ midi: number }>;
  assert.deepEqual(poly.map((n) => n.midi), [60, 67]);
});

test("extractNotes survives empty and tiny input and caps the number of notes", () => {
  assert.deepEqual(extractNotes([], []), []);
  assert.deepEqual(extractNotes([new Float32Array(P)], [new Float32Array(P)]), []);
  const many = limitVoices(Array.from({ length: 10 }, (_, i) => ({ start: i, end: i + 0.5, midi: 60, amp: 0.5 })), 1);
  assert.equal(many.length, 10);
});

test("limitVoices cuts the weaker sounding note and does not change its input", () => {
  const input = [{ start: 0, end: 2, midi: 60, amp: 0.4 }, { start: 1, end: 3, midi: 64, amp: 0.9 }];
  const out = limitVoices(input, 1) as typeof input;
  assert.deepEqual(out.map((n) => [n.midi, n.start, n.end]), [[60, 0, 1], [64, 1, 3]]);
  assert.equal(input[0].end, 2);
});

test("toGridNotes snaps to the grid, joins touching notes of one pitch and clamps", () => {
  const out = toGridNotes([
    { start: 0, end: 0.5, midi: 60, amp: 1 },
    { start: 0.5, end: 1, midi: 60, amp: 0.2 },
    { start: 1.01, end: 1.02, midi: 300, amp: 0.5 },
    { start: NaN, end: 1, midi: 60 },
    null,
  ], 120) as Array<{ at: number; len: number; note: number; vel: number }>;
  assert.deepEqual(out.map((n) => [n.at, n.len, n.note]), [[0, 2, 60], [2, 0.25, 120]]);
  assert.ok(out.every((n) => n.vel >= 0.35 && n.vel <= 1));
  assert.deepEqual(toGridNotes(undefined), []);
  assert.equal((toGridNotes([{ start: 0, end: 1, midi: 60, amp: 1 }], 120, 0.25, 4) as Array<{ at: number }>)[0].at, 4);
});

test("summary names the range", () => {
  assert.deepEqual(summary([{ note: 60 }, { note: 67 }], noteName), { count: 2, low: "C4", high: "G4" });
  assert.equal(summary([], noteName), null);
});

test("humToNotes refuses long, silent and blocked input before any model is loaded", async () => {
  const loud = new Float32Array(100).fill(0.5);
  await assert.rejects(humToNotes(new Float32Array(44100 * 61).fill(0.5), 44100), (e: { code: string }) => e instanceof PitchError && e.code === "tooLong");
  await assert.rejects(humToNotes(new Float32Array(1000), 44100), (e: { code: string }) => e.code === "silent");
  await assert.rejects(humToNotes(loud, 44100, { guard: async () => "A game is running." }), (e: { code: string; message: string }) => e.code === "blocked" && /game/.test(e.message));
  const stop = new AbortController();
  stop.abort();
  await assert.rejects(humToNotes(loud, 44100, { signal: stop.signal }), (e: { code: string }) => e.code === "aborted");
});
