// A built-in synth track for the sound editor: a note grid (piano roll) as pure data and a polyphonic synth that
// renders it to samples, with no model, no audio device and no clock, so it runs in the page, in a worker or in a test.
// The rendered samples are an ordinary mixer track (mixer.js: gain, pan, solo, mute) and go through effects.js like
// any other. Grid times are in beats; `bpm` turns them into seconds.

/** The waveforms the synth offers. */
export const WAVES = ["sine", "triangle", "saw", "square"];

/** The grid's limits: notes are MIDI 12-120 (C0-C9), at most this many beats and notes, so a bad file cannot hang the page. */
export const GRID = { minNote: 12, maxNote: 120, maxBeats: 512, maxNotes: 4000, step: 0.25 };

/** The note name of a MIDI number, e.g. 60 gives "C4" (sharps; the same in Hebrew and English). */
export function noteName(n) {
  return ["C", "C#", "D", "D#", "E", "F", "F#", "G", "G#", "A", "A#", "B"][((n % 12) + 12) % 12] + (Math.floor(n / 12) - 1);
}

/** Frequency of a MIDI note in Hz (A4 = 69 = 440 Hz). */
export const hzOf = (n) => 440 * Math.pow(2, (n - 69) / 12);

/** Rounds a time in beats to the grid step (a quarter beat by default); never below 0. */
export function snap(beat, step = GRID.step) {
  return Math.max(0, Math.round(beat / step) * step);
}

/**
 * Cleans a list of notes from anywhere (a saved project, a pasted file): keeps only well-formed ones, clamps them into
 * the grid, drops those past the limits, and sorts by start then pitch. Notes: { at, len, note, vel } with times in
 * beats, `note` a MIDI number and `vel` 0-1.
 *
 * @param list - Anything.
 * @returns A new array of clean notes.
 */
export function cleanNotes(list) {
  if (!Array.isArray(list)) return [];
  const out = [];
  for (const n of list) {
    if (!n || ![n.at, n.len, n.note].every(Number.isFinite)) continue;
    const at = Math.max(0, n.at);
    if (at >= GRID.maxBeats) continue;
    out.push({
      at,
      len: Math.min(GRID.maxBeats - at, Math.max(GRID.step, n.len)),
      note: Math.min(GRID.maxNote, Math.max(GRID.minNote, Math.round(n.note))),
      vel: Number.isFinite(n.vel) ? Math.min(1, Math.max(0.05, n.vel)) : 0.8,
    });
    if (out.length >= GRID.maxNotes) break;
  }
  return out.sort((a, b) => a.at - b.at || a.note - b.note);
}

/**
 * A tap on a grid cell: removes the note that covers that beat and pitch, or adds a one-step note there (the usual
 * piano-roll tap, which works the same with a finger on a phone). Returns a new list; the old one is untouched.
 *
 * @param notes - The current notes.
 * @param beat - The tapped time in beats (it is snapped).
 * @param note - The tapped pitch (MIDI).
 * @param len - Length of a new note in beats.
 */
export function toggleNote(notes, beat, note, len = 1) {
  const at = snap(beat);
  const hit = notes.findIndex((n) => n.note === note && at >= n.at && at < n.at + n.len);
  if (hit >= 0) return notes.filter((_, i) => i !== hit);
  return cleanNotes([...notes, { at, len, note, vel: 0.8 }]);
}

/** Moves notes by `dBeats` and `dNotes` (a selection dragged or nudged), clamped into the grid. */
export function moveNotes(notes, dBeats, dNotes) {
  return cleanNotes(notes.map((n) => ({ ...n, at: snap(n.at + dBeats), note: n.note + dNotes })));
}

/** Lines the notes' starts up to the grid step (Quantize) and keeps their ends where they were when possible. */
export function quantize(notes, step = GRID.step) {
  return cleanNotes(notes.map((n) => {
    const at = snap(n.at, step);
    return { ...n, at, len: Math.max(step, snap(n.at + n.len, step) - at) };
  }));
}

/** Where the notes end, in beats (0 for none). */
export function lengthBeats(notes) {
  return notes.reduce((m, n) => Math.max(m, n.at + n.len), 0);
}

/** One cycle of a waveform at phase p in [0, 1). */
function wave(kind, p) {
  switch (kind) {
    case "saw": return 2 * p - 1;
    case "square": return p < 0.5 ? 1 : -1;
    case "triangle": return 4 * Math.abs(p - 0.5) - 1;
    default: return Math.sin(2 * Math.PI * p);
  }
}

/**
 * The synth's note envelope: a short linear attack, a decay to the sustain level, and a release after the note ends
 * (so no click at either end).
 *
 * @param t - Seconds since the note started.
 * @param dur - The note's length in seconds.
 * @param o - { attack, decay, sustain (0-1), release } in seconds.
 */
export function envelope(t, dur, o) {
  if (t < 0) return 0;
  if (t >= dur) return o.release > 0 && t < dur + o.release ? envelope(dur - 1e-9, dur, o) * (1 - (t - dur) / o.release) : 0;
  if (t < o.attack) return t / o.attack;
  const d = t - o.attack;
  return d < o.decay ? 1 - (1 - o.sustain) * (d / o.decay) : o.sustain;
}

/**
 * Renders the notes to one mono track at the given tempo and sample rate. Voices are summed and scaled by the square
 * root of the busiest chord so a chord is no louder than it must be; the result never passes full scale.
 *
 * @param notes - The notes (see cleanNotes).
 * @param o - { bpm (20-300), rate (Hz), wave (one of WAVES), attack, decay, sustain, release, gain (0-1) }, all optional.
 * @returns { samples: [Float32Array], at: 0 }, ready to be a mixer track.
 */
export function renderSynth(notes, o = {}) {
  const bpm = Math.min(300, Math.max(20, o.bpm ?? 120)), rate = o.rate ?? 44100, kind = WAVES.includes(o.wave) ? o.wave : "saw";
  const env = { attack: o.attack ?? 0.01, decay: o.decay ?? 0.12, sustain: o.sustain ?? 0.7, release: o.release ?? 0.15 };
  const gain = Math.min(1, Math.max(0, o.gain ?? 0.5)), sec = 60 / bpm;
  const list = cleanNotes(notes);
  const total = Math.ceil((lengthBeats(list) * sec + env.release) * rate) + 1;
  const out = new Float32Array(list.length ? total : 0);
  let busiest = 1;
  for (const n of list) busiest = Math.max(busiest, list.filter((m) => m.at < n.at + n.len && n.at < m.at + m.len).length);
  const k = gain / Math.sqrt(busiest);
  for (const n of list) {
    const start = Math.round(n.at * sec * rate), dur = n.len * sec, hz = hzOf(n.note);
    const count = Math.min(out.length - start, Math.ceil((dur + env.release) * rate));
    for (let i = 0; i < count; i++) {
      const t = i / rate, p = (hz * t) % 1;
      out[start + i] += wave(kind, p) * envelope(t, dur, env) * n.vel * k;
    }
  }
  for (let i = 0; i < out.length; i++) out[i] = Math.max(-1, Math.min(1, out[i]));
  return { samples: [out], at: 0 };
}
