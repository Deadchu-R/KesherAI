// The piano roll of the built-in synth track (design SoundPianoRoll): a grid of beats across and pitches down where a tap
// puts or removes a note. This file is the layout and the drawing only (no page access besides the canvas it is given),
// so the maths is tested on its own (packages/core/src/sound-pianoroll.test.ts); the notes themselves are edited with
// synth.js (toggleNote, quantize, ...).
import { GRID, noteName, snap } from "./synth.js";
import { DRUM_RANGE, drumLabel } from "./drums.js";

/** The roll's fixed sizes in CSS pixels: a finger-sized row, the key gutter on the left, and the pitches shown (C3 to C6). */
export const ROLL = { rowPx: 18, beatPx: 40, gutterPx: 34, low: 48, high: 84 };

/** The rows the roll shows for a melody (C3 to C6) and for the drum kit (General MIDI drums, B1 to B3). */
const RANGES = { melody: { low: 48, high: 84, gutterPx: 34 }, drums: { ...DRUM_RANGE, gutterPx: 62 } };
let drumMode = false;

/**
 * Switches the rows between the melody range and the drum kit's (each row then carries a drum's name). The edit code
 * reads `ROLL.low/high` on every call, so one call here is all a page needs before it draws again.
 * @param {boolean} drums true for the drum kit
 */
export function setRollMode(drums) {
  drumMode = !!drums;
  Object.assign(ROLL, drumMode ? RANGES.drums : RANGES.melody);
}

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

/** Touch sizes in CSS pixels: the grab zone at a note's right end (it never takes more than half the note) and how far a finger may wander before a tap becomes a drag. */
export const TOUCH = { handlePx: 18, slopPx: 6 };

/**
 * The note under a point and which part of it: "end" (the right edge, drag to change its length) or "body" (drag to move
 * it). The right edge reaches a few pixels past the note so a thin note can still be grabbed; the later note wins when
 * two overlap (it is drawn on top).
 * @param {{at: number, len: number, note: number}[]} notes  @param {number} x from the canvas's left edge  @param {number} y from its top
 * @returns {{index: number, zone: "body" | "end"} | null}
 */
export function hitNote(notes, x, y) {
  for (let i = notes.length - 1; i >= 0; i--) {
    const r = noteRect(notes[i]);
    if (!r || y < r.y || y >= r.y + ROLL.rowPx || x < r.x || x > r.x + r.w + 4) continue;
    return { index: i, zone: x >= r.x + r.w - Math.min(TOUCH.handlePx, r.w / 2) ? "end" : "body" };
  }
  return null;
}

/**
 * A note after a drag of (`dx`, `dy`) pixels from where it was grabbed: "body" moves it (to the snapped beat and the
 * pitch row under it), "end" changes its length (never under one step). Always inside the grid and the rows shown.
 * @param {{at: number, len: number, note: number, vel?: number}} n the note as it was when the drag began
 * @param {"body" | "end"} zone  @param {number} dx  @param {number} dy pixels  @param {number} [step] the snap in beats (default 0.25)
 * @returns {{at: number, len: number, note: number, vel?: number}} a new note; `n` is untouched
 */
export function dragNote(n, zone, dx, dy, step = GRID.step) {
  const dBeats = dx / ROLL.beatPx;
  if (zone === "end") {
    const len = Math.min(GRID.maxBeats - n.at, Math.max(step, snap(n.len + dBeats, step)));
    return { ...n, len };
  }
  const at = Math.min(GRID.maxBeats - n.len, snap(n.at + dBeats, step));
  const note = Math.min(ROLL.high, Math.max(ROLL.low, n.note - Math.round(dy / ROLL.rowPx)));
  return { ...n, at, note };
}

/**
 * Draws the grid, the key gutter (a label on each C) and the notes.
 * @param {CanvasRenderingContext2D} g  @param {number} beats  @param {{at: number, len: number, note: number, vel?: number}[]} notes
 * @param {{ink: string, accent: string, line: string, dark: string}} colors CSS colours read from the page
 * @param {number} [active] index of the note being dragged (drawn with an outline), -1 or none for no note
 * @param {number[]} [selected] indexes of the selected notes (drawn lighter with an outline; roll-select.js)
 * @param {{x0: number, y0: number, x1: number, y1: number} | null} [band] the rubber band being dragged, in canvas pixels
 */
export function drawRoll(g, beats, notes, colors, active = -1, selected = [], band = null) {
  const picked = new Set(selected);
  const { w, h } = rollSize(beats);
  g.clearRect(0, 0, w, h);
  g.font = "10px system-ui, sans-serif";
  g.textBaseline = "middle";
  for (let n = ROLL.high; n >= ROLL.low; n--) {
    const y = (ROLL.high - n) * ROLL.rowPx;
    if (!drumMode && isBlack(n)) { g.fillStyle = colors.dark; g.fillRect(ROLL.gutterPx, y, w - ROLL.gutterPx, ROLL.rowPx); }
    if (drumMode) { const d = drumLabel(n); if (d) { g.fillStyle = colors.ink; g.fillText(d, 3, y + ROLL.rowPx / 2); } }
    else if (n % 12 === 0) { g.fillStyle = colors.ink; g.fillText(noteName(n), 3, y + ROLL.rowPx / 2); }
  }
  g.strokeStyle = colors.line;
  g.lineWidth = 1;
  g.beginPath();
  for (let b = 0; b <= beats; b++) { const x = ROLL.gutterPx + b * ROLL.beatPx + 0.5; g.moveTo(x, 0); g.lineTo(x, h); }
  for (let n = ROLL.high + 1; n >= ROLL.low; n--) { const y = (ROLL.high + 1 - n) * ROLL.rowPx + 0.5; g.moveTo(ROLL.gutterPx, y); g.lineTo(w, y); }
  g.stroke();
  notes.forEach((n, i) => {
    const r = noteRect(n);
    if (!r) return;
    g.fillStyle = colors.accent;
    g.fillRect(r.x, r.y, r.w, r.h);
    // A grip at the right end of a note wide enough to have one: this is where a drag changes the length.
    if (r.w >= 2 * TOUCH.handlePx) { g.fillStyle = colors.dark; g.fillRect(r.x + r.w - 3, r.y + 3, 2, r.h - 6); }
    if (picked.has(i)) { g.fillStyle = "rgba(255,255,255,0.35)"; g.fillRect(r.x, r.y, r.w, r.h); g.strokeStyle = colors.ink; g.lineWidth = 2; g.strokeRect(r.x + 1, r.y + 1, r.w - 2, r.h - 2); }
    if (i === active) { g.strokeStyle = colors.ink; g.lineWidth = 2; g.strokeRect(r.x + 1, r.y + 1, r.w - 2, r.h - 2); }
  });
  if (band) {
    const x = Math.min(band.x0, band.x1), y = Math.min(band.y0, band.y1), bw = Math.abs(band.x1 - band.x0), bh = Math.abs(band.y1 - band.y0);
    g.fillStyle = "rgba(143,162,255,0.2)"; g.fillRect(x, y, bw, bh);
    g.strokeStyle = colors.accent; g.lineWidth = 1; g.setLineDash([4, 3]); g.strokeRect(x + 0.5, y + 0.5, bw, bh); g.setLineDash([]);
  }
}
