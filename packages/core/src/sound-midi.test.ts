import { test } from "node:test";
import assert from "node:assert/strict";
// @ts-expect-error plain browser module (no types)
import { DRUM_CHANNEL, MIDI_LIMITS, midiToNotes, notesToMidi, PPQ } from "../../../plugins/sound-editor/ui/midi.js";

type N = { at: number; len: number; note: number; vel: number };
const n = (at: number, len: number, note: number, vel = 0.8): N => ({ at, len, note, vel });

test("a roll survives a round trip through a MIDI file", () => {
  const notes = [n(0, 1, 60), n(1, 0.5, 64, 1), n(1.5, 2, 67, 0.4), n(1.5, 2, 72)];
  const bytes = notesToMidi(notes, { bpm: 90, name: "Tune" });
  assert.equal(String.fromCharCode(...bytes.slice(0, 4)), "MThd");
  const r = midiToNotes(bytes);
  assert.ok(!("error" in r));
  assert.equal(r.bpm, 90);
  assert.equal(r.drums, false);
  assert.deepEqual(r.notes.map((x: N) => [x.at, x.len, x.note]), notes.map((x) => [x.at, x.len, x.note]));
  assert.ok(Math.abs(r.notes[1].vel - 1) < 0.01 && Math.abs(r.notes[2].vel - 0.4) < 0.01);
});

test("drums are written on channel 10 and read back as drums", () => {
  const bytes = notesToMidi([n(0, 0.25, 36)], { drums: true });
  assert.ok(bytes.includes(0x90 | DRUM_CHANNEL));
  const r = midiToNotes(bytes);
  assert.equal(r.drums, true);
});

test("a repeated note retriggers instead of merging", () => {
  const r = midiToNotes(notesToMidi([n(0, 1, 60), n(1, 1, 60)]));
  assert.equal(r.notes.length, 2);
});

test("the reader handles running status, note-on velocity 0 and format 1 with a tempo track", () => {
  const head = (tracks: number) => [0x4d, 0x54, 0x68, 0x64, 0, 0, 0, 6, 0, 1, 0, tracks, 0, 96];
  const trk = (body: number[]) => [0x4d, 0x54, 0x72, 0x6b, 0, 0, 0, body.length, ...body];
  const tempo = trk([0, 0xff, 0x51, 3, 0x07, 0xa1, 0x20, 0, 0xff, 0x2f, 0]); // 500000 us = 120 bpm
  // note on 60, running status note on 64, then both off by velocity 0 (running status again)
  const notes = trk([0, 0x90, 60, 100, 0, 64, 100, 96, 60, 0, 0, 64, 0, 0, 0xff, 0x2f, 0]);
  const r = midiToNotes(Uint8Array.from([...head(2), ...tempo, ...notes]));
  assert.equal(r.bpm, 120);
  assert.deepEqual(r.notes.map((x: N) => [x.at, x.len, x.note]), [[0, 1, 60], [0, 1, 64]]);
});

test("a note never switched off ends with its track; out of range notes are counted", () => {
  const body = [0, 0x90, 60, 90, 0, 0x90, 5, 90, 0, 0xff, 0x2f, 0];
  const f = [0x4d, 0x54, 0x68, 0x64, 0, 0, 0, 6, 0, 0, 0, 1, 0, 96, 0x4d, 0x54, 0x72, 0x6b, 0, 0, 0, body.length, ...body];
  const r = midiToNotes(Uint8Array.from(f));
  assert.equal(r.notes.length, 1);
  assert.equal(r.dropped, 1);
});

test("bad files are refused with a reason, never thrown", () => {
  assert.deepEqual(midiToNotes(new Uint8Array([1, 2, 3])), { error: "not a MIDI file" });
  assert.equal(midiToNotes(new Uint8Array(MIDI_LIMITS.bytes + 1)).error, "too big");
  const smpte = [0x4d, 0x54, 0x68, 0x64, 0, 0, 0, 6, 0, 0, 0, 1, 0xe7, 0x28];
  assert.match(midiToNotes(Uint8Array.from(smpte)).error, /time code/);
  const cut = notesToMidi([n(0, 1, 60), n(1, 1, 62)]).slice(0, 30); // truncated track
  assert.ok(Array.isArray(midiToNotes(cut).notes ?? []));
  assert.equal(PPQ, 480);
});
