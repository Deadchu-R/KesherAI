// Multi-select for the piano roll: pure list maths with no page access, so it is tested on its own
// (packages/core/src/sound-roll-select.test.ts). A selection is a sorted list of indexes into the notes array; every
// edit returns a NEW notes array (clean and sorted, see synth.js) and the selection re-found in it, because sorting
// changes the indexes. The pointer and the buttons live in roll-view.js.
import { GRID, cleanNotes } from "./synth.js";
import { ROLL, noteRect } from "./pianoroll.js";

/** The pitch range the roll shows; moves and transposes stay inside it so a selection never leaves the rows on screen. */
const LOW = ROLL.low, HIGH = ROLL.high;

/**
 * The indexes of the notes whose rectangle touches a rubber band.
 * @param {{at: number, len: number, note: number}[]} notes
 * @param {{x0: number, y0: number, x1: number, y1: number}} box two opposite corners in CSS pixels from the canvas's left/top edge (any order)
 * @returns {number[]} ascending
 */
export function notesInBox(notes, box) {
  const l = Math.min(box.x0, box.x1), r = Math.max(box.x0, box.x1), t = Math.min(box.y0, box.y1), b = Math.max(box.y0, box.y1);
  const out = [];
  notes.forEach((n, i) => {
    const q = noteRect(n);
    if (q && q.x <= r && q.x + q.w >= l && q.y <= b && q.y + q.h >= t) out.push(i);
  });
  return out;
}

/**
 * Shift-click or the Select mode's tap: adds the index to the selection, or takes it out when it is there.
 * @param {number[]} sel  @param {number} index @returns {number[]} a new ascending list
 */
export function toggleIndex(sel, index) {
  return (sel.includes(index) ? sel.filter((i) => i !== index) : [...sel, index]).sort((a, b) => a - b);
}

/** A rubber band with Shift keeps what was selected and adds the band's notes; without Shift the band replaces it. */
export function mergeBand(sel, band, add) {
  return add ? [...new Set([...sel, ...band])].sort((a, b) => a - b) : band.slice();
}

/** Every index of a list of `count` notes. */
export const allIndexes = (count) => Array.from({ length: count }, (_, i) => i);

/**
 * Finds the picked notes again in a clean list (same start, pitch and length), for after a sort.
 * @returns {number[]} ascending indexes into `list`
 */
function refind(list, picked) {
  const used = new Set(), out = [];
  for (const p of picked) {
    const i = list.findIndex((n, k) => !used.has(k) && n.at === p.at && n.note === p.note && Math.abs(n.len - p.len) < 1e-9);
    if (i >= 0) { used.add(i); out.push(i); }
  }
  return out.sort((a, b) => a - b);
}

/**
 * How far the selection may move: the asked shift cut back so that the notes keep their shape (none is squeezed against a
 * wall alone), start at 0 or later, end inside the grid, and stay on the rows shown.
 * @returns {{dBeats: number, dNotes: number}}
 */
export function clampShift(notes, sel, dBeats, dNotes) {
  const s = sel.map((i) => notes[i]).filter(Boolean);
  if (!s.length) return { dBeats: 0, dNotes: 0 };
  const minAt = Math.min(...s.map((n) => n.at)), maxEnd = Math.max(...s.map((n) => n.at + n.len));
  const minNote = Math.min(...s.map((n) => n.note)), maxNote = Math.max(...s.map((n) => n.note));
  return {
    dBeats: Math.min(GRID.maxBeats - maxEnd, Math.max(-minAt, dBeats)) || 0, // `|| 0` turns -0 into 0
    dNotes: Math.min(HIGH - maxNote, Math.max(LOW - minNote, dNotes)),
  };
}

/**
 * The same list with the selected notes shifted (no sort, the indexes stay, so a drag can run on it live).
 * @param {object[]} notes  @param {number[]} sel @param {number} dBeats  @param {number} dNotes whole semitones
 * @param {number} [step] the snap of the start in beats
 */
export function shiftIndexed(notes, sel, dBeats, dNotes, step = GRID.step) {
  const c = clampShift(notes, sel, Math.round(dBeats / step) * step, Math.round(dNotes));
  const pick = new Set(sel);
  return notes.map((n, i) => (pick.has(i) ? { ...n, at: Math.max(0, n.at + c.dBeats), note: n.note + c.dNotes } : n));
}

/**
 * Moves the selection; the result is clean and sorted and the selection follows the notes.
 * @returns {{notes: object[], sel: number[]}}
 */
export function moveSelection(notes, sel, dBeats, dNotes, step = GRID.step) {
  const moved = shiftIndexed(notes, sel, dBeats, dNotes, step), picked = sel.map((i) => moved[i]).filter(Boolean);
  const list = cleanNotes(moved);
  return { notes: list, sel: refind(list, picked) };
}

/** Transposes the selection by whole semitones (12 = an octave), kept on the rows shown. */
export const transposeSelection = (notes, sel, semis) => moveSelection(notes, sel, 0, semis);

/** Removes the selected notes; nothing stays selected. */
export function deleteSelection(notes, sel) {
  const pick = new Set(sel);
  return { notes: notes.filter((_, i) => !pick.has(i)), sel: [] };
}

/**
 * Copies the selection right after itself (the copy starts where the selection ends, on the grid), and selects the copy,
 * so a pattern is repeated by pressing Duplicate again. Does nothing when the copy would not fit in the grid.
 * @returns {{notes: object[], sel: number[]}}
 */
export function duplicateSelection(notes, sel, step = GRID.step) {
  const s = sel.map((i) => notes[i]).filter(Boolean);
  if (!s.length) return { notes, sel: [] };
  const start = Math.min(...s.map((n) => n.at)), end = Math.max(...s.map((n) => n.at + n.len));
  const offset = Math.ceil((end - start) / step - 1e-9) * step;
  if (end + offset > GRID.maxBeats || notes.length + s.length > GRID.maxNotes) return { notes, sel: sel.slice() };
  const copies = s.map((n) => ({ ...n, at: n.at + offset }));
  const list = cleanNotes([...notes, ...copies]);
  return { notes: list, sel: refind(list, copies) };
}

/**
 * The selection after the notes changed from outside (an added note, align, clear): kept only when the count is the same
 * and nothing was reordered, otherwise dropped, so a stale index never points at the wrong note.
 */
export function keepSelection(before, after, sel) {
  return before === after || (before.length === after.length && before.every((n, i) => n === after[i])) ? sel : [];
}
