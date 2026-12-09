// Standard MIDI files for the piano roll, as pure logic (no DOM, no audio): `notesToMidi` writes a format 0 file with
// one track and `midiToNotes` reads format 0, 1 and 2 files (every track merged into one list of notes), so a
// melody moves between the roll and any DAW (Ableton, FL Studio, Logic, Reaper, MuseScore, a phone keyboard app).
// Roll notes are { at, len, note, vel } with times in beats; a file counts time in ticks, `PPQ` per beat.
// The reader is defensive (running status, note-on with velocity 0, sysex, unknown meta, truncated tracks) and caps
// file size, tracks and notes, so a bad file cannot hang the page. The tests (packages/core/src/sound-midi.test.ts)
// run this same file.
/* global TextEncoder */
import { cleanNotes, GRID } from "./synth.js";

/** Ticks per beat in files this module writes (480 is what most DAWs write). */
export const PPQ = 480;

/** Limits of the reader: bytes of a file, tracks, and raw note events, so a hostile file cannot use up the page. */
export const MIDI_LIMITS = { bytes: 4 * 1024 * 1024, tracks: 64, events: 200000 };

/** The MIDI channel General MIDI uses for drums (channel 10, counted from 1). */
export const DRUM_CHANNEL = 9;

/** A variable-length quantity (7 bits per byte, high bit = more follows), as bytes. */
function vlq(n) {
  let v = Math.max(0, Math.floor(n));
  const out = [v & 0x7f];
  while ((v >>= 7) > 0) out.unshift((v & 0x7f) | 0x80);
  return out;
}

/** A 32-bit big-endian number as four bytes. */
const u32 = (n) => [(n >>> 24) & 255, (n >>> 16) & 255, (n >>> 8) & 255, n & 255];

/**
 * Writes the notes as a Standard MIDI File (format 0, one track): the tempo, 4/4, an optional track name, and for
 * each note a note-on and a note-off. Velocity 0-1 becomes 1-127. Drum notes go on channel 10 as General MIDI says.
 *
 * @param notes - The roll's notes ({ at, len, note, vel }, beats and MIDI pitches); they are cleaned first.
 * @param o - { bpm (20-300, default 120), name (a track name, up to 100 characters), drums (true = channel 10) }.
 * @returns The file's bytes.
 */
export function notesToMidi(notes, o = {}) {
  const list = cleanNotes(notes), bpm = Math.min(300, Math.max(20, Number(o.bpm) || 120)), ch = o.drums ? DRUM_CHANNEL : 0;
  const events = [];
  for (const n of list) {
    const on = Math.round(n.at * PPQ), off = Math.max(on + 1, Math.round((n.at + n.len) * PPQ));
    events.push({ tick: on, order: 1, bytes: [0x90 | ch, n.note, Math.max(1, Math.min(127, Math.round(n.vel * 127)))] });
    events.push({ tick: off, order: 0, bytes: [0x80 | ch, n.note, 0] }); // an off before an on at the same tick: a repeated note retriggers
  }
  events.sort((a, b) => a.tick - b.tick || a.order - b.order);
  const body = [];
  const tempo = Math.round(60000000 / bpm);
  body.push(0, 0xff, 0x51, 3, (tempo >> 16) & 255, (tempo >> 8) & 255, tempo & 255);
  body.push(0, 0xff, 0x58, 4, 4, 2, 24, 8);
  const name = typeof o.name === "string" ? new TextEncoder().encode(o.name.slice(0, 100)) : null;
  if (name?.length) body.push(0, 0xff, 0x03, ...vlq(name.length), ...name);
  let last = 0;
  for (const e of events) { body.push(...vlq(e.tick - last), ...e.bytes); last = e.tick; }
  body.push(0, 0xff, 0x2f, 0);
  return Uint8Array.from([0x4d, 0x54, 0x68, 0x64, ...u32(6), 0, 0, 0, 1, (PPQ >> 8) & 255, PPQ & 255, 0x4d, 0x54, 0x72, 0x6b, ...u32(body.length), ...body]);
}

/** A reader over bytes that never goes past the end: `u8` and friends return -1 when nothing is left. */
function reader(bytes, at, end) {
  return {
    get at() { return at; },
    set at(v) { at = v; },
    done: () => at >= end,
    u8: () => (at < end ? bytes[at++] : -1),
    vlq() {
      let v = 0;
      for (let i = 0; i < 4; i++) {
        const b = this.u8();
        if (b < 0) return -1;
        v = (v << 7) | (b & 0x7f);
        if (!(b & 0x80)) return v;
      }
      return -1; // more than four bytes is not a valid quantity
    },
    skip(n) { if (n < 0 || at + n > end) { at = end; return false; } at += n; return true; },
  };
}

/**
 * Reads a Standard MIDI File into roll notes. Every track and channel is merged; tempo changes do not move notes
 * (they are kept in beats); the first tempo is returned as `bpm`.
 *
 * @param input - The file's bytes (Uint8Array or ArrayBuffer).
 * @returns { notes, bpm, tracks, drums (all notes were on channel 10), dropped (notes outside the roll's range or
 *   past its limits) } or { error } with a short reason when the file cannot be read.
 */
export function midiToNotes(input) {
  const bytes = input instanceof Uint8Array ? input : new Uint8Array(input);
  if (bytes.length > MIDI_LIMITS.bytes) return { error: "too big" };
  const str = (a) => String.fromCharCode(bytes[a], bytes[a + 1], bytes[a + 2], bytes[a + 3]);
  if (bytes.length < 14 || str(0) !== "MThd") return { error: "not a MIDI file" };
  const dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const hdrLen = dv.getUint32(4), count = dv.getUint16(10), division = dv.getUint16(12);
  if (hdrLen < 6 || 8 + hdrLen > bytes.length) return { error: "damaged header" };
  if (division & 0x8000 || division === 0) return { error: "time code files are not supported" };
  const raw = [], open = new Map();
  let bpm = 0, pos = 8 + hdrLen, tracks = 0, events = 0, tooMany = false;
  for (let t = 0; t < count && pos + 8 <= bytes.length && tracks < MIDI_LIMITS.tracks; t++) {
    if (str(pos) !== "MTrk") { pos += 8 + dv.getUint32(pos + 4); continue; } // a chunk of another kind: skip it
    const len = dv.getUint32(pos + 4), end = Math.min(bytes.length, pos + 8 + len), r = reader(bytes, pos + 8, end);
    pos = pos + 8 + len;
    tracks++;
    let tick = 0, status = 0;
    open.clear();
    while (!r.done() && !tooMany) {
      const d = r.vlq();
      if (d < 0) break;
      tick += d;
      let b = r.u8();
      if (b < 0) break;
      if (b & 0x80) status = b; else { r.at -= 1; if (!status) break; } // running status: this byte is data
      b = status;
      if (b === 0xff) { // meta
        const type = r.u8(), n = r.vlq();
        if (type < 0 || n < 0) break;
        if (type === 0x51 && n === 3 && !bpm) {
          const us = (bytes[r.at] << 16) | (bytes[r.at + 1] << 8) | bytes[r.at + 2];
          if (us > 0) bpm = 60000000 / us;
        }
        if (!r.skip(n) || type === 0x2f) break;
      } else if (b === 0xf0 || b === 0xf7) { // sysex
        const n = r.vlq();
        if (n < 0 || !r.skip(n)) break;
        status = 0;
      } else if (b >= 0xf1) { // other system messages carry no track data
        status = 0;
      } else {
        const kind = b & 0xf0, ch = b & 0x0f, one = kind === 0xc0 || kind === 0xd0;
        const a = r.u8(), v = one ? 0 : r.u8();
        if (a < 0 || v < 0) break;
        if (kind === 0x90 && v > 0) {
          const key = ch * 128 + a;
          if (open.has(key)) raw.push({ ...open.get(key), end: tick }); // the same key struck again: end the first
          open.set(key, { start: tick, note: a, vel: v, ch });
          if (++events > MIDI_LIMITS.events) tooMany = true;
        } else if (kind === 0x80 || (kind === 0x90 && v === 0)) {
          const key = ch * 128 + a, o = open.get(key);
          if (o) { raw.push({ ...o, end: tick }); open.delete(key); }
        }
      }
    }
    for (const o of open.values()) raw.push({ ...o, end: Math.max(tick, o.start + 1) }); // a note never switched off ends with the track
    open.clear();
  }
  if (!tracks) return { error: "no tracks" };
  const asRoll = raw.map((o) => ({ at: o.start / division, len: Math.max(GRID.step, (o.end - o.start) / division), note: o.note, vel: o.vel / 127 }));
  const inRange = asRoll.filter((n) => n.note >= GRID.minNote && n.note <= GRID.maxNote && n.at < GRID.maxBeats);
  const notes = cleanNotes(inRange);
  return {
    notes,
    bpm: Math.min(300, Math.max(20, Math.round(bpm || 120))),
    tracks,
    drums: raw.length > 0 && raw.every((o) => o.ch === DRUM_CHANNEL),
    dropped: raw.length - notes.length,
  };
}
