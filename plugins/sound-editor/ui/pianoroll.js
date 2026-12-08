// The piano roll of the built-in synth track (design SoundPianoRoll): a grid of beats across and pitches down where a tap
// puts or removes a note. This file is the layout and the drawing only (no page access besides the canvas it is given),
// so the maths is tested on its own (packages/core/src/sound-pianoroll.test.ts); the notes themselves are edited with
// synth.js (toggleNote, quantize, ...).
import { GRID, noteName } from "./synth.js";

/** The roll's fixed sizes in CSS pixels: a finger-sized row, the key gutter on the left, and the pitches shown (C3 to C6). */
export const ROLL = { rowPx: 18, beatPx: 40, gutterPx: 34, low: 48, high: 84 };

/**
 * How many beats the roll shows: the notes' end plus room to add more, never less than 8 nor more than the grid's limit.
 * @param {number} endBeat where the last note ends (beats)
 */
export function rollBeats(endBeat) {
  return Math.min(GRID.maxBeats, Math.max(8, Math.ceil(endBeat) + 4));
}

/**
 * The canvas size for a roll `beats` long.
 * @param {number} beats
 * @returns {{w: number, h: number}} CSS pixels
 */
export function rollSize(beats) {
  return { w: ROLL.gutterPx + beats * ROLL.beatPx, h: (ROLL.high - ROLL.low + 1) * ROLL.rowPx };
}

/**
 * The beat and pitch under a tap, or null on the key gutter or outside the grid. The beat is snapped down to `step`.
 * @param {number} x tap position from the canvas's left edge, CSS pixels  @param {number} y from its top
 * @param {number} beats the roll's length  @param {number} [step] the snap in beats (default 0.5)
 * @returns {{beat: number, note: number} | null}
 */
export function cellAt(x, y, beats, step = 0.5) {
  const col = x - ROLL.gutterPx;
  if (col < 0 || y < 0) return null;
  const row = Math.floor(y / ROLL.rowPx), beat = Math.floor(col / ROLL.beatPx / step) * step;
  const note = ROLL.high - row;
  if (note < ROLL.low || note > ROLL.high || beat >= beats) return null;
  return { beat, note };
}

/**
 * A note's rectangle on the canvas, or null when its pitch is outside the rows shown.
 * @param {{at: number, len: number, note: number}} n
 * @returns {{x: number, y: number, w: number, h: number} | null}
 */
export function noteRect(n) {
  if (n.note < ROLL.low || n.note > ROLL.high) return null;
  return { x: ROLL.gutterPx + n.at * ROLL.beatPx, y: (ROLL.high - n.note) * ROLL.rowPx, w: Math.max(4, n.len * ROLL.beatPx - 1), h: ROLL.rowPx - 1 };
}

/** Whether a MIDI note is a black key (its row is drawn darker). */
export const isBlack = (note) => [1, 3, 6, 8, 10].includes(note % 12);

/**
 * Draws the grid, the key gutter (a label on each C) and the notes.
 * @param {CanvasRenderingContext2D} g  @param {number} beats  @param {{at: number, len: number, note: number, vel?: number}[]} notes
 * @param {{ink: string, accent: string, line: string, dark: string}} colors CSS colours read from the page
 */
export function drawRoll(g, beats, notes, colors) {
  const { w, h } = rollSize(beats);
  g.clearRect(0, 0, w, h);
  g.font = "10px system-ui, sans-serif";
  g.textBaseline = "middle";
  for (let n = ROLL.high; n >= ROLL.low; n--) {
    const y = (ROLL.high - n) * ROLL.rowPx;
    if (isBlack(n)) { g.fillStyle = colors.dark; g.fillRect(ROLL.gutterPx, y, w - ROLL.gutterPx, ROLL.rowPx); }
    if (n % 12 === 0) { g.fillStyle = colors.ink; g.fillText(noteName(n), 3, y + ROLL.rowPx / 2); }
  }
  g.strokeStyle = colors.line;
  g.lineWidth = 1;
  g.beginPath();
  for (let b = 0; b <= beats; b++) { const x = ROLL.gutterPx + b * ROLL.beatPx + 0.5; g.moveTo(x, 0); g.lineTo(x, h); }
  for (let n = ROLL.high + 1; n >= ROLL.low; n--) { const y = (ROLL.high + 1 - n) * ROLL.rowPx + 0.5; g.moveTo(ROLL.gutterPx, y); g.lineTo(w, y); }
  g.stroke();
  g.fillStyle = colors.accent;
  for (const n of notes) { const r = noteRect(n); if (r) g.fillRect(r.x, r.y, r.w, r.h); }
}
