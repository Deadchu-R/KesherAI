// Hum or whistle to notes: the pure part around Spotify's Basic Pitch model (Apache-2.0, basic-pitch.js runs it).
// Everything here is plain maths on arrays: no model, no audio device, no clock, so it runs in the page and in a test.
//   samples at any rate -> toModelRate -> frameWindows -> (the model, one window at a time) -> assembleFrames
//   -> extractNotes (seconds) -> toGridNotes (the synth's note grid, synth.js).
// The model's output is treated as untrusted: shapes are checked, numbers are made finite and clamped to 0-1, and the
// number of frames, notes and voices is capped, so a broken or hostile result cannot hang or flood the page.
import { GRID, cleanNotes, snap } from "./synth.js";

/** The model's fixed numbers (Basic Pitch's constants.py): audio at 22.05 kHz, a window of 43844 samples, 256 samples a frame, 88 piano keys from MIDI 21. */
export const MODEL = { rate: 22050, window: 22050 * 2 - 256, hop: 256, pitches: 88, lowest: 21, overlapFrames: 30 };
/** Samples between two windows' starts: the window less the overlap that is thrown away. */
export const WINDOW_HOP = MODEL.window - MODEL.overlapFrames * MODEL.hop;
const PAD = (MODEL.overlapFrames * MODEL.hop) / 2;
/** The longest stretch handled in one go (seconds): about a minute and a half of a hum is plenty and bounds the time and memory. */
export const MAX_SECONDS = 60;
/** The most frames a result may have (one minute plus a little slack); more is refused as a broken result. */
export const MAX_FRAMES = Math.ceil(((MAX_SECONDS + 2) * MODEL.rate) / MODEL.hop);

/** The default extraction settings (Basic Pitch's own, with a shorter minimum note and one voice, as a hum is one voice). */
export const DEFAULTS = { onsetThreshold: 0.5, frameThreshold: 0.3, minNoteMs: 100, gapFrames: 11, voices: 1, inferOnsets: true };

/**
 * Mono samples at the model's rate (22.05 kHz): averages the source samples under each new one when making it slower
 * (a plain box filter, enough for a hum), and interpolates when making it faster.
 *
 * @param samples - Mono samples.
 * @param rate - Their rate in Hz.
 * @returns A new Float32Array at 22050 Hz.
 */
export function toModelRate(samples, rate) {
  if (!(rate > 0) || !samples?.length) return new Float32Array(0);
  const ratio = rate / MODEL.rate, n = Math.floor(samples.length / ratio), out = new Float32Array(n);
  for (let i = 0; i < n; i++) {
    if (ratio > 1) {
      const a = Math.floor(i * ratio), b = Math.max(a + 1, Math.min(samples.length, Math.floor((i + 1) * ratio)));
      let s = 0;
      for (let j = a; j < b; j++) s += samples[j];
      out[i] = s / (b - a);
    } else {
      const p = i * ratio, a = Math.floor(p), f = p - a;
      out[i] = samples[a] * (1 - f) + (samples[Math.min(samples.length - 1, a + 1)] ?? 0) * f;
    }
  }
  return out;
}

/**
 * Splits audio (at the model's rate) into the overlapping windows the model reads, like Basic Pitch does: a half
 * overlap of silence in front, a window every WINDOW_HOP samples, the last one padded with silence.
 *
 * @param audio - Mono samples at 22.05 kHz.
 * @returns Windows of MODEL.window samples each; none for empty audio.
 */
export function frameWindows(audio) {
  if (!audio.length) return [];
  const total = audio.length + PAD, count = Math.ceil(total / WINDOW_HOP), out = [];
  for (let w = 0; w < count; w++) {
    const win = new Float32Array(MODEL.window), from = w * WINDOW_HOP - PAD;
    for (let i = 0; i < MODEL.window; i++) {
      const s = from + i;
      if (s >= 0 && s < audio.length) win[i] = audio[s];
    }
    out.push(win);
  }
  return out;
}

/**
 * Makes one model output (frames x 88) safe: it must be an array of rows of 88 numbers; NaN, infinity and anything
 * outside 0-1 are made 0 or clamped.
 *
 * @param rows - The output of one window, from anywhere.
 * @param pitches - The expected row width.
 * @returns A list of Float32Array rows.
 * @throws If the shape is wrong or there are too many rows.
 */
export function cleanActivations(rows, pitches = MODEL.pitches) {
  if (!Array.isArray(rows) || rows.length > MAX_FRAMES) throw new Error("The note model gave a result of the wrong shape.");
  return rows.map((r) => {
    if (!r || r.length !== pitches) throw new Error("The note model gave a result of the wrong shape.");
    const row = new Float32Array(pitches);
    for (let p = 0; p < pitches; p++) row[p] = Number.isFinite(r[p]) ? Math.min(1, Math.max(0, r[p])) : 0;
    return row;
  });
}

/**
 * Puts the windows' outputs together on one time line: every frame comes from the window that has it away from its
 * edges (the first and last 15 frames of a window are the least sure), placed by its real position, so the notes'
 * times do not drift however long the audio is.
 *
 * @param windows - One cleaned output (list of rows) per window, in order.
 * @param samples - The audio's length at the model's rate.
 * @returns One row per frame, frame f being at f * 256 / 22050 seconds.
 */
export function assembleFrames(windows, samples) {
  const frames = Math.min(MAX_FRAMES, Math.floor(samples / MODEL.hop)), out = [];
  for (let f = 0; f < frames; f++) {
    const s = f * MODEL.hop;
    const w = Math.min(windows.length - 1, Math.floor(s / WINDOW_HOP));
    const rows = windows[w];
    if (!rows?.length) { out.push(new Float32Array(MODEL.pitches)); continue; }
    const k = Math.min(rows.length - 1, Math.max(0, Math.round((s + PAD - w * WINDOW_HOP) / MODEL.hop)));
    out.push(rows[k]);
  }
  return out;
}

/**
 * Notes from the onset and frame activations (Basic Pitch's own method without the extra "melodia" pass and the pitch
 * bends): every onset peak starts a note that lasts while its pitch stays active, short notes are dropped, the two
 * neighbouring pitches of a note are silenced for its length (so one tone is not heard as three), and then at most
 * `voices` notes sound at the same time.
 *
 * @param frames - Rows of 88 numbers 0-1: how active each pitch is at each frame.
 * @param onsets - The same shape: how likely a note starts there.
 * @param options - Any of DEFAULTS.
 * @returns Notes { start, end, midi, amp } in seconds, sorted by start; at most GRID.maxNotes.
 */
export function extractNotes(frames, onsets, options = {}) {
  const o = { ...DEFAULTS, ...options };
  const n = Math.min(frames.length, onsets.length), P = MODEL.pitches;
  if (n < 2) return [];
  const minLen = Math.max(1, Math.round((o.minNoteMs / 1000) * (MODEL.rate / MODEL.hop)));
  const left = frames.slice(0, n).map((r) => Float32Array.from(r)); // what is not yet part of a note
  const peaks = [];
  for (let t = 1; t < n - 1; t++) {
    for (let p = 0; p < P; p++) {
      // An onset the model saw, or (when asked) a clear rise of the pitch itself.
      const at = (i) => Math.max(onsets[i][p], o.inferOnsets && i >= 2 ? frames[i][p] - frames[i - 2][p] : 0);
      const v = at(t);
      if (v >= o.onsetThreshold && v > at(t - 1) && v >= at(t + 1)) peaks.push([t, p]);
    }
  }
  const notes = [];
  for (let q = peaks.length - 1; q >= 0 && notes.length < GRID.maxNotes * 2; q--) {
    const [start, p] = peaks[q];
    let i = start + 1, quiet = 0;
    while (i < n - 1 && quiet < o.gapFrames) {
      quiet = left[i][p] < o.frameThreshold ? quiet + 1 : 0;
      i++;
    }
    i -= quiet;
    if (i - start <= minLen) continue;
    let sum = 0;
    for (let t = start; t < i; t++) sum += frames[t][p];
    for (let t = start; t < i; t++) for (const d of [-1, 0, 1]) if (p + d >= 0 && p + d < P) left[t][p + d] = 0;
    const sec = (f) => (f * MODEL.hop) / MODEL.rate;
    notes.push({ start: sec(start), end: sec(i), midi: p + MODEL.lowest, amp: sum / (i - start) });
  }
  notes.sort((a, b) => a.start - b.start || a.midi - b.midi);
  return limitVoices(notes, o.voices).slice(0, GRID.maxNotes);
}

/**
 * Keeps at most `max` notes sounding at once: when a note starts and the limit is reached, the weakest of the sounding
 * ones and the new one goes (a sounding one is cut short at the new start, or dropped when almost nothing is left).
 *
 * @param notes - Notes sorted by start.
 * @param max - The most voices at once (at least 1).
 * @returns New notes; the input is not changed.
 */
export function limitVoices(notes, max) {
  const limit = Math.max(1, Math.floor(max) || 1), out = [], live = [];
  for (const src of notes) {
    const note = { ...src };
    for (let i = live.length - 1; i >= 0; i--) if (live[i].end <= note.start) live.splice(i, 1);
    if (live.length >= limit) {
      const weak = live.reduce((a, b) => (b.amp < a.amp ? b : a));
      if (weak.amp >= note.amp) continue;
      weak.end = note.start;
      live.splice(live.indexOf(weak), 1);
      if (weak.end - weak.start < 0.04) out.splice(out.indexOf(weak), 1);
    }
    live.push(note);
    out.push(note);
  }
  return out;
}

/**
 * The notes on the synth's grid: times in beats snapped to the grid step, pitches kept in the grid's range, the loudness
 * as velocity, a note never shorter than a step, and notes of one pitch that touch or overlap joined. The same cleaning
 * that every saved note list goes through (synth.js cleanNotes) is the last step.
 *
 * @param notes - Notes in seconds, from extractNotes.
 * @param bpm - The tempo the grid plays at (20-300).
 * @param step - The grid step in beats.
 * @param offsetBeats - Where the first second lands on the grid (a stretch that starts later in the sound).
 * @returns Grid notes { at, len, note, vel }.
 */
export function toGridNotes(notes, bpm = 120, step = GRID.step, offsetBeats = 0) {
  const k = Math.min(300, Math.max(20, Number.isFinite(bpm) ? bpm : 120)) / 60;
  const mapped = [];
  for (const n of notes ?? []) {
    if (!n || ![n.start, n.end, n.midi].every(Number.isFinite) || n.end <= n.start) continue;
    const at = snap(offsetBeats + n.start * k, step), end = snap(offsetBeats + n.end * k, step);
    mapped.push({ at, len: Math.max(step, end - at), note: n.midi, vel: 0.35 + 0.65 * Math.min(1, Math.max(0, n.amp ?? 0.7)) });
  }
  mapped.sort((a, b) => a.note - b.note || a.at - b.at);
  const merged = [];
  for (const n of mapped) {
    const last = merged[merged.length - 1];
    if (last && last.note === n.note && n.at <= last.at + last.len) {
      last.len = Math.max(last.len, n.at + n.len - last.at);
      last.vel = Math.max(last.vel, n.vel);
    } else merged.push({ ...n });
  }
  return cleanNotes(merged);
}

/**
 * A short label for a result, such as "12 notes, C4 to G4".
 *
 * @param notes - Grid notes.
 * @param name - noteName from synth.js.
 * @returns The count and the lowest and highest pitch (null when empty).
 */
export function summary(notes, name) {
  if (!notes.length) return null;
  const midis = notes.map((n) => n.note);
  return { count: notes.length, low: name(Math.min(...midis)), high: name(Math.max(...midis)) };
}
