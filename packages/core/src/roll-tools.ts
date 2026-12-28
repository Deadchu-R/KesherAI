/**
 * The `piano_roll` chat tool: makes a piano roll item by itself (no model in the roll, no sound-editor page needed) and
 * returns the address the chat opens with `open_in_chat`. The item is what the sound editor's Piano roll surface reads
 * (plugins/sound-editor/ui/roll.html): the plugin's storage value `roll-<id>` = { notes, bpm, wave, title }, notes in
 * beats with a MIDI pitch. The same limits as the editor's synth.js (`cleanNotes`) apply, so a bad answer cannot hang
 * the page.
 */
import { mkdir } from "node:fs/promises";
import { randomBytes } from "node:crypto";
import { join } from "node:path";
import type { AgentTool } from "@kesher/agent";
import { writeFileSafe } from "./replace-file.js";

/** The grid's limits (same numbers as plugins/sound-editor/ui/synth.js GRID). */
export const ROLL_LIMITS = { minNote: 12, maxNote: 120, maxBeats: 512, maxNotes: 4000, step: 0.25 } as const;

/** The sounds the roll offers: four synth waves and the drum kit. */
export const ROLL_WAVES = ["saw", "triangle", "square", "sine", "drums"] as const;

/** One note of a roll: start and length in beats, MIDI pitch, velocity 0-1. */
export interface RollNote { at: number; len: number; note: number; vel: number }

const SEMITONES: Record<string, number> = { C: 0, D: 2, E: 4, F: 5, G: 7, A: 9, B: 11 };

/**
 * A pitch as a MIDI number: a number is kept (rounded), a name like "C4", "F#3", "Bb2" is read (C4 = 60, middle C).
 * @param v - A number or a note name.
 * @returns The MIDI number, or undefined when it is neither.
 */
export function parsePitch(v: unknown): number | undefined {
  if (typeof v === "number") return Number.isFinite(v) ? Math.round(v) : undefined;
  if (typeof v !== "string") return undefined;
  const m = /^([A-Ga-g])([#♯b♭]?)(-?\d)$/.exec(v.trim());
  if (!m) return /^\d{1,3}$/.test(v.trim()) ? Number(v.trim()) : undefined;
  const acc = m[2] === "#" || m[2] === "♯" ? 1 : m[2] ? -1 : 0;
  return (Number(m[3]) + 1) * 12 + SEMITONES[m[1]!.toUpperCase()]! + acc;
}

/**
 * Notes from a short text: names with a length in beats after a colon, separated by spaces; `-` is a rest, `+` joins
 * notes into a chord ("C4+E4+G4:2"). Without a length a note is one beat. Example: "C4:1 E4 G4:2 -:1 C4+E4+G4:4".
 * @param text - The pattern.
 * @returns The notes in order from beat 0 (unreadable parts are skipped).
 */
export function parsePattern(text: string): RollNote[] {
  const out: RollNote[] = [];
  let at = 0;
  for (const tok of text.split(/\s+/).filter(Boolean).slice(0, 2000)) {
    const [names = "", lenText] = tok.split(":");
    const len = lenText === undefined ? 1 : Number(lenText);
    if (!Number.isFinite(len) || len <= 0) continue;
    if (names !== "-") {
      for (const part of names.split("+")) {
        const note = parsePitch(part);
        if (note !== undefined) out.push({ at, len, note, vel: 0.8 });
      }
    }
    at += len;
  }
  return out;
}

/** The drum names `steps` accepts (the General MIDI kit the roll's Drums sound plays), besides a plain MIDI number. */
export const DRUM_NAMES: Record<string, number> = {
  kick: 36, snare: 38, stick: 37, clap: 39, hat: 42, hihat: 42, closedhat: 42, openhat: 46, pedalhat: 44,
  tomlow: 41, tomlo: 41, tom: 45, tommid: 45, tomhigh: 48, tomhi: 48, crash: 49, ride: 51, tambourine: 54, tamb: 54, cowbell: 56,
};

/**
 * A drum pattern from rows of steps: each key is a drum (a name from {@link DRUM_NAMES} or a MIDI number 35-59) and each
 * value a string with one character per sixteenth note: `x` a hit, `X` an accent, `o` a soft ghost hit, `.` `-` `_` or a
 * space a rest. "x...x...x...x..." is a hit on every beat of one bar. This is the same pattern the editor's step
 * sequencer shows (16 or 32 steps); more than 32 steps are read too (up to 128).
 * @param rows - The object from the tool input.
 * @returns The notes (one-step hits), unreadable rows and characters skipped.
 */
export function parseSteps(rows: unknown): RollNote[] {
  const out: RollNote[] = [];
  if (!rows || typeof rows !== "object" || Array.isArray(rows)) return out;
  for (const [key, text] of Object.entries(rows as Record<string, unknown>).slice(0, 24)) {
    const name = key.toLowerCase().replace(/[\s_-]/g, "");
    const note = DRUM_NAMES[name] ?? (/^\d{2}$/.test(name) ? Number(name) : undefined);
    if (note === undefined || note < 35 || note > 59 || typeof text !== "string") continue;
    [...text.slice(0, 128)].forEach((ch, i) => {
      const vel = ch === "X" ? 1 : ch === "x" ? 0.8 : ch === "o" ? 0.45 : 0;
      if (vel) out.push({ at: i * ROLL_LIMITS.step, len: ROLL_LIMITS.step, note, vel });
    });
  }
  return out;
}

/**
 * Cleans notes from the model like the editor's own `cleanNotes`: pitch names read, everything clamped into the grid,
 * the ones past the limits dropped, sorted by start then pitch.
 * @param list - Anything.
 */
export function cleanRollNotes(list: unknown): RollNote[] {
  if (!Array.isArray(list)) return [];
  const out: RollNote[] = [];
  for (const raw of list) {
    if (!raw || typeof raw !== "object") continue;
    const n = raw as Record<string, unknown>;
    const note = parsePitch(n.note), at = Number(n.at), len = Number(n.len ?? 1);
    if (note === undefined || !Number.isFinite(at) || !Number.isFinite(len)) continue;
    const start = Math.max(0, at);
    if (start >= ROLL_LIMITS.maxBeats) continue;
    out.push({
      at: start,
      len: Math.min(ROLL_LIMITS.maxBeats - start, Math.max(ROLL_LIMITS.step, len)),
      note: Math.min(ROLL_LIMITS.maxNote, Math.max(ROLL_LIMITS.minNote, note)),
      vel: Number.isFinite(Number(n.vel)) && n.vel !== undefined ? Math.min(1, Math.max(0.05, Number(n.vel))) : 0.8,
    });
    if (out.length >= ROLL_LIMITS.maxNotes) break;
  }
  return out.sort((a, b) => a.at - b.at || a.note - b.note);
}

/**
 * The tool that makes a roll item.
 * @param pluginDataRoot - The folder with every plugin's data (`<data>/plugin-data`).
 */
export function rollTools(pluginDataRoot: string): AgentTool[] {
  return [
    {
      risk: "read",
      spec: {
        name: "piano_roll",
        description:
          "Makes a piano roll the user sees and edits in the chat (tap, drag, select several notes, play with the built-in synth; no model and no file needed) and returns its address; then call open_in_chat with that address. Give the notes either as `pattern` (short text: note names with a length in beats after a colon, spaces between, - is a rest, + makes a chord: \"C4:1 E4 G4:2 -:1 C4+E4+G4:4\"; C4 is middle C) or as `notes` ([{note: \"C4\" or 60, at: beat, len: beats, vel: 0-1}]). Pitches C0-C9, at most 512 beats and 4000 notes. title: a short name in the user's language. A drum pattern can be given as `steps` instead ({\"kick\": \"x...x...x...x...\", \"snare\": \"....x.......x...\", \"hat\": \"x.x.x.x.x.x.x.x.\"}: one character per sixteenth note, x hit, X accent, o soft, . rest; names kick snare clap hat openhat tom crash ride cowbell, or a MIDI number); it sets wave drums unless you give another, and the editor shows it as the 16/32-step sequencer. bpm 20-300, wave saw/triangle/square/sine, or drums (a built-in drum kit on the General MIDI notes: 36 kick, 38 snare, 39 clap, 42 closed hat, 46 open hat, 41/43/45/47/48/50 toms, 49 crash, 51 ride; note length is ignored).",
        inputSchema: {
          type: "object",
          properties: {
            title: { type: "string" },
            pattern: { type: "string" },
            steps: { type: "object", additionalProperties: { type: "string" }, description: "A drum pattern: drum name or MIDI number -> a string of steps (x hit, X accent, o soft, . rest), one per sixteenth." },
            notes: { type: "array", items: { type: "object", properties: { note: {}, at: { type: "number" }, len: { type: "number" }, vel: { type: "number" } } } },
            bpm: { type: "number" },
            wave: { type: "string", enum: [...ROLL_WAVES] },
          },
        },
      },
      async run(input) {
        const steps = parseSteps(input.steps);
        const notes = cleanRollNotes([...(typeof input.pattern === "string" ? parsePattern(input.pattern) : []), ...steps, ...(Array.isArray(input.notes) ? input.notes : [])]);
        const bpm = Math.min(300, Math.max(20, Math.round(Number(input.bpm)) || 100));
        const wave = (ROLL_WAVES as readonly string[]).includes(String(input.wave)) ? String(input.wave) : steps.length ? "drums" : "saw";
        const title = typeof input.title === "string" ? input.title.trim().slice(0, 120) : "";
        const id = `r${randomBytes(5).toString("hex")}`;
        const dir = join(pluginDataRoot, "sound-editor", "storage");
        await mkdir(dir, { recursive: true });
        await writeFileSafe(join(dir, `roll-${id}.json`), JSON.stringify({ notes, bpm, wave, ...(title ? { title } : {}) }));
        const end = notes.reduce((m, n) => Math.max(m, n.at + n.len), 0);
        return { output: `Made a piano roll with ${notes.length} notes (${Math.round(end * 10) / 10} beats, ${bpm} BPM).\nThe user sees it at #/s/sound-editor/roll/${id} — open it with open_in_chat (item: that address). It needs the Sound editor tool installed.` };
      },
    },
  ];
}
