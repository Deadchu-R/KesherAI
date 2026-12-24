// The drum step sequencer's maths (design SoundDrumSteps): a drum pattern as rows of 16th-note steps, read from and
// written to the SAME notes the piano roll uses ({ at, len, note, vel }, times in beats), so the two views are one
// pattern: a hit put on a step shows in the roll, and a note drawn in the roll shows as a lit step. Pure functions on
// plain arrays (no page, no audio), tested in packages/core/src/sound-stepseq.test.ts. The picture and the fingers are
// step-view.js. A step is a sixteenth, so 16 steps are one bar of 4/4 and 32 steps two bars.
import { cleanNotes } from "./synth.js";
import { DRUM_RANGE } from "./drums.js";

/** One step in beats (a sixteenth note). */
export const STEP = 0.25;

/** The step counts the view offers. */
export const STEP_COUNTS = [16, 32];

/** A hit's velocity when it is put on a step with no row level set, and the louder "accent" a second tap gives. */
export const VEL = { normal: 0.8, accent: 1 };

/** The rows every pattern shows, top to bottom: General MIDI hat, open hat, crash, ride, tom, clap, snare, kick. */
export const DEFAULT_ROWS = [42, 46, 49, 51, 45, 39, 38, 36];

/** Whether `note` is a pitch of the drum kit (General MIDI 35-59). */
const inKit = (note) => note >= DRUM_RANGE.low && note <= DRUM_RANGE.high;

/** The step a note starts on (the nearest sixteenth). */
export const stepOf = (n) => Math.round(n.at / STEP);

/** The step heard `sec` seconds after the pattern started at `bpm`, or -1 before it and after its `steps` (the tail). */
export function stepAtTime(sec, bpm, steps) {
  const step = Math.floor((sec * Math.min(300, Math.max(20, bpm || 120))) / 60 / STEP); // the same limits as synth.js
  return step >= 0 && step < steps ? step : -1;
}

/** How many steps the pattern needs: 16 when every hit starts inside the first bar, else 32 (the most the view shows). */
export function stepsFor(notes) {
  return (notes || []).some((n) => stepOf(n) >= STEP_COUNTS[0]) ? STEP_COUNTS[1] : STEP_COUNTS[0];
}

/**
 * The rows to show: the default kit rows, then any other drum pitch the notes use (so a pattern from a MIDI file
 * loses nothing from view), each once, the extra ones highest pitch first after the defaults.
 */
export function rowsFor(notes) {
  const extra = [...new Set((notes || []).map((n) => n.note).filter((p) => inKit(p) && !DEFAULT_ROWS.includes(p)))].sort((a, b) => b - a);
  return [...DEFAULT_ROWS, ...extra];
}

/**
 * The grid as numbers: `cells[r][s]` is the loudest velocity of a hit of `rows[r]` that starts on step `s` (0 = none).
 *
 * @param {{at: number, note: number, vel?: number}[]} notes  @param {number} steps  @param {number[]} rows
 * @returns {number[][]}
 */
export function gridOf(notes, steps, rows) {
  const at = new Map(rows.map((p, r) => [p, r]));
  const cells = rows.map(() => new Array(steps).fill(0));
  for (const n of notes || []) {
    const r = at.get(n.note), s = stepOf(n);
    if (r === undefined || s < 0 || s >= steps) continue;
    cells[r][s] = Math.max(cells[r][s], Number.isFinite(n.vel) ? n.vel : VEL.normal);
  }
  return cells;
}

/** How many hits do not sit on a step (a triplet, a nudged hit or a free-hand note): they are kept as they are and shown on the nearest step. */
export function offGrid(notes) {
  return (notes || []).filter((n) => Math.abs(n.at / STEP - Math.round(n.at / STEP)) > 0.02).length;
}

/**
 * Puts a hit of `note` on `step` at velocity `vel`, or takes it away when `vel` is 0. Any hit of that pitch that starts
 * on that step is replaced, so a cell never holds two. Returns a new clean list; the old one is untouched.
 */
export function setStep(notes, note, step, vel) {
  const old = (notes || []).find((n) => n.note === note && stepOf(n) === step);
  const rest = (notes || []).filter((n) => !(n.note === note && stepOf(n) === step));
  // A hit that is changed (accent, softer) keeps its nudge: only a new hit starts exactly on the step.
  return cleanNotes(vel > 0 ? [...rest, { at: old ? old.at : step * STEP, len: STEP, note, vel: Math.min(1, Math.max(0.05, vel)) }] : rest);
}

/** The most a hit can be pushed off its step, as a share of a step: under half, so it always stays in its own cell. */
export const NUDGE_MAX = 0.45;

/**
 * How far the hit of `note` on `step` is pushed off the grid, as a share of a step (-0.45 early … 0.45 late, 0 = on the
 * step or no hit there), to two decimals.
 */
export function nudgeOf(notes, note, step) {
  const n = (notes || []).find((x) => x.note === note && stepOf(x) === step);
  return n ? Math.round(Math.max(-NUDGE_MAX, Math.min(NUDGE_MAX, n.at / STEP - step)) * 100) / 100 : 0;
}

/**
 * Pushes the hit of `note` on `step` early (negative) or late (positive) by `frac` of a step, kept within ±NUDGE_MAX
 * (the first step cannot go before the start): the swing and "push / lay back" of a drum machine. The hit keeps its
 * cell, velocity and length; the piano roll shows it slightly off its grid line. Returns a new clean list (the very
 * same list when there is no hit on that step).
 */
export function nudgeStep(notes, note, step, frac) {
  const list = notes || [];
  if (!list.some((n) => n.note === note && stepOf(n) === step)) return list;
  const f = Number.isFinite(frac) ? Math.max(step === 0 ? 0 : -NUDGE_MAX, Math.min(NUDGE_MAX, frac)) : 0;
  return cleanNotes(list.map((n) => (n.note === note && stepOf(n) === step ? { ...n, at: Math.max(0, (step + f) * STEP) } : n)));
}

/**
 * The velocity a tap gives next on a cell now at `now` (0 = empty): empty goes to the row's own level, any softer hit
 * goes to the accent, and an accent is switched off (a row at full level just toggles on and off).
 */
export function nextVel(now, rowVel) {
  if (!(now > 0)) return rowVel;
  return now < VEL.accent - 0.01 ? VEL.accent : 0;
}

/** A tap on a cell: the pattern after the cell moved to its next velocity (see nextVel). */
export function cycleStep(notes, note, step, rowVel, steps = 32, rows = rowsFor(notes)) {
  const r = rows.indexOf(note), now = r < 0 ? 0 : gridOf(notes, steps, rows)[r][step] ?? 0;
  return setStep(notes, note, step, nextVel(now, rowVel));
}

/** What a drag that starts on a cell now at `now` does to every cell it crosses: an empty start paints, a lit start erases. */
export const paintMode = (now) => (now > 0 ? "erase" : "paint");

/**
 * A drag from step `from` to step `to` (either order, clamped to the grid) on one row. "paint" lights every EMPTY cell
 * of the range at `vel` and leaves cells already lit alone (an accent stays an accent); "erase" takes the hits of the
 * range away. Pure: returns a new clean list, so a drag that goes back shrinks the painted range again when the view
 * calls it with the start of the drag each time.
 */
export function paintSteps(notes, note, from, to, mode, vel, steps = 32) {
  const lo = Math.max(0, Math.min(from, to)), hi = Math.min(steps - 1, Math.max(from, to));
  let out = notes || [];
  for (let s = lo; s <= hi; s++) {
    const lit = out.some((n) => n.note === note && stepOf(n) === s);
    if (mode === "erase" && lit) out = setStep(out, note, s, 0);
    else if (mode === "paint" && !lit) out = setStep(out, note, s, vel);
  }
  return cleanNotes(out);
}

/** The level a row plays at: the average velocity of its hits (0.05-1), or the normal level when it has none. */
export function rowVelocity(notes, note) {
  const own = (notes || []).filter((n) => n.note === note);
  if (!own.length) return VEL.normal;
  return Math.min(1, Math.max(0.05, own.reduce((s, n) => s + (Number.isFinite(n.vel) ? n.vel : VEL.normal), 0) / own.length));
}

/** Sets every hit of a row to velocity `vel` (the row's level slider); the steps themselves do not move. */
export function setRowVelocity(notes, note, vel) {
  const v = Math.min(1, Math.max(0.05, vel));
  return cleanNotes((notes || []).map((n) => (n.note === note ? { ...n, vel: v } : n)));
}

/** Takes every hit of a row away. */
export function clearRow(notes, note) {
  return cleanNotes((notes || []).filter((n) => n.note !== note));
}
