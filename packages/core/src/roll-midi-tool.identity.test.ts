import assert from "node:assert/strict";
import crypto from "node:crypto";
import fs from "node:fs/promises";
import { syncBuiltinESMExports } from "node:module";
import { join, relative, resolve, sep } from "node:path";
import { test } from "node:test";
import { readGolden, writeGolden } from "../../../tools/identity/golden.mjs";
import { rollIdOf, rollMidiTool, rollMidiTools, type MidiApi } from "./roll-midi-tool.js";
import { cleanRollNotes, DRUM_NAMES, parsePattern, parsePitch, parseSteps, ROLL_LIMITS, ROLL_WAVES, rollTools } from "./roll-tools.js";
import { soundAlignTool, soundAlignTools } from "./sound-align-tool.js";
import { writeWav } from "./sound-automate-tool.js";

const name = "roll_midi_tool";
const root = resolve("virtual-fixture");
const workspace = join(root, "ws");
const store = "data/sound-editor/storage";
const data = join(root, "data");
const wav = writeWav({ rate: 1000, channels: [Float32Array.of(-0.5, 0.25)] });
const midi = Uint8Array.of(77, 84, 104, 100);
const invalid = Uint8Array.of(0);

type Input = Record<string, unknown>;
type Scenario = {
  tool: "piano_roll" | "roll_midi" | "sound_align";
  input: Input;
  workspace?: false;
  files?: Record<string, unknown>;
  variant?: "multiple" | "small-shift";
};

test("R37 roll, MIDI and WAV tool identity", async (t) => {
  const cases: unknown[] = [];
  const record = (op: string, input: unknown, result: unknown) => cases.push({ op, input, result });
  record("ROLL_LIMITS", null, ROLL_LIMITS);
  record("ROLL_WAVES", null, ROLL_WAVES);
  record("DRUM_NAMES", null, DRUM_NAMES);
  for (const v of ["#/s/sound-editor/roll/r0123456789", " abc-0_ ", "r1/..", 5, "", "גליל", "roll/", "x".repeat(41)]) {
    record("rollIdOf", v, rollIdOf(v) ?? null);
  }
  for (const v of ["C4", "a4", "F#3", "Bb2", 61.4, "64", "H4", {}, "", "דו", " C♯-1 ", "B♭9", -1.5, "١٢", null]) {
    record("parsePitch", v, parsePitch(v) ?? null);
  }
  record("pitchOverflow", "1e999", parsePitch(Infinity) ?? null);
  for (const v of ["C4:1 E4 -:1 C4+E4+G4:2 junk:x G4:0", "", "שלום C4:0x2\uFEFFD4:0.5:3\nE4:  G4:-1", "A4:1e308 B4:1e308 C4"]) {
    record("parsePattern", v, parsePattern(v));
  }
  record("patternLimit", 2001, parsePattern("C4 ".repeat(2001)).length);
  for (const v of [{ kick: "x...X...", "Open Hat": "..o.", 44: "x", cowbell: 5, banjo: "xxxx", 99: "x" },
    "x", null, {}, ["x"], { תוף: "x", "Closed_Hat": "😀x", "Open-Hat": "o", "035": "x", constructor: "X" },
    Object.fromEntries([...Array.from({ length: 24 }, (_, i) => [`bad${i}`, "X"]), ["kick", "X"]])]) {
    record("parseSteps", v, parseSteps(v));
  }
  record("stepLimit", 500, parseSteps({ kick: "x".repeat(500) }).length);
  for (const v of [[{ note: "E4", at: 2, len: 1 }, { note: 60, at: -3, len: 0.01, vel: 9 }, { note: 5, at: 0 }, { note: "x", at: 0 }, null, { note: 60, at: 9999 }],
    [], "nope", {}, [{ note: "סול", at: 0 }, { note: 127, at: "511.9", len: 9, vel: null }, { note: "A4", at: false, len: null, vel: "0.25" }, { note: "C4" }, { note: 50, at: ["2"], len: "0b10" }]]) {
    record("cleanRollNotes", v, cleanRollNotes(v));
  }
  record("noteLimit", 5000, cleanRollNotes(Array.from({ length: 5000 }, (_, i) => ({ note: 60, at: i % 500 }))).length);

  const midiTool = rollMidiTool({ load: async () => { throw Error("loaded during preview"); }, pluginDataRoot: data });
  const alignTool = soundAlignTool(async () => { throw Error("loaded during preview"); });
  const descriptor = ({ risk, spec }: typeof midiTool) => ({ risk, spec });
  record("rollTools", null, rollTools(data).map(descriptor));
  record("rollMidiTool", null, descriptor(midiTool));
  record("soundAlignTool", null, descriptor(alignTool));
  for (const file of [undefined, "", "plugin.js"]) {
    const files = (op: string) => {
      const queries: string[][] = [];
      const plugins = { fileOf: (id: string, rel: string) => { queries.push([id, rel]); return file; } };
      const tools = op === "rollMidiTools" ? rollMidiTools(plugins, data) : soundAlignTools(plugins);
      record(op, file ?? null, { queries, tools: tools.map(descriptor) });
    };
    files("rollMidiTools");
    files("soundAlignTools");
  }
  for (const v of [{}, { op: "import", midi: "סולם.MIDI", file: "הקלטה.wav", ms: "-0.5" },
    { op: "import", midi: null, file: null, ms: null }, { op: "import", midi: ["a", 3], file: {}, ms: false },
    { op: "export", out: "new.mid", file: 7, ms: [null, 2] }]) {
    record("midiPreview", v, await midiTool.preview!(v, {} as never));
    record("alignPreview", v, await alignTool.preview!(v, {} as never));
  }

  const saved = { [`${store}/roll-r1.json`]: { notes: [{ at: 1, note: "C4" }, { at: 0, note: 38 }], bpm: "90", title: "שלום", wave: "drums" } };
  const midis = { "ws/סולם.MIDI": "midi", "ws/bad.mid": "invalid", "ws/big.mid": "big", "ws/folder.mid": "dir" };
  const wavs = { "ws/הקלטה.wav": "wav", "ws/bad.wav": "invalid", "ws/big.wav": "big", "ws/folder.wav": "dir", "ws/old.wav": "wav" };
  const scenarios: Scenario[] = [
    { tool: "piano_roll", input: { title: "  סולם  ", pattern: "C4 D4 E4", bpm: 5000, wave: "bogus" } },
    { tool: "piano_roll", input: { steps: { kick: "x...x...", snare: "....x..." }, bpm: 110 } },
    { tool: "piano_roll", input: { steps: { kick: "x" }, wave: "saw", bpm: false } },
    { tool: "piano_roll", input: { title: "א".repeat(121), pattern: false, notes: [{ note: 200, at: 511.9 }], bpm: -20, wave: ["sine"] } },
    { tool: "piano_roll", input: { title: "א".repeat(119) + "😀", pattern: "A4:1e308 B4:1e308 C4", steps: { constructor: "x" } } },
    { tool: "piano_roll", input: {} },
    ...([
      [{ op: "export", roll: "r1", out: "new.MID" }, saved],
      [{ op: "export", roll: "#/s/sound-editor/roll/r1", out: 1 }, saved],
      [{ op: "export", roll: "r1", out: "new.mid" }, { ...saved, "ws/new.mid": "midi" }],
      [{ op: "export", roll: "r1", out: "../new.mid" }, saved],
      [{ op: "export", roll: "r1" }, { [`${store}/roll-r1.json`]: { notes: [] } }],
      [{ op: "export", roll: "r1" }, { [`${store}/roll-r1.json`]: "invalid" }],
      [{ op: "export", roll: "r1" }], [{ op: "export", roll: "גליל" }], [{ op: false }],
      [{ op: "import", midi: "סולם.MIDI" }, midis],
      [{ op: "import", midi: "סולם.MIDI", title: "  " }, midis, "multiple"],
      [{ op: "import", midi: "סולם.MIDI", title: "  שוב  " }, midis],
      ...["../x.mid", "a.txt", "bad.mid", "big.mid", "folder.mid", "missing.mid", 5].map((midi) => [{ op: "import", midi }, midis]),
      [{ op: "import", midi: "a.mid" }, {}, undefined, false],
    ] as [Input, Scenario["files"]?, Scenario["variant"]?, false?][]).map(([input, files, variant, workspace]) =>
      ({ tool: "roll_midi" as const, input, files, variant, workspace })),
    ...([
      [{ file: "הקלטה.wav", ms: "1.5" }, wavs],
      [{ file: "הקלטה.wav", ms: -0.5, out: "חדש.WAV" }, wavs],
      [{ file: "הקלטה.wav", ms: -2 }, wavs],
      [{ file: "הקלטה.wav", ms: 1001 }, wavs],
      [{ file: "הקלטה.wav", ms: 3 }, wavs, "small-shift"],
      [{ file: "הקלטה.wav", ms: 1, out: "old.wav" }, wavs],
      [{ file: "הקלטה.wav", ms: 1, out: "הקלטה.wav" }, wavs],
      [{ file: "הקלטה.wav", ms: 1, out: "../outside.wav" }, wavs],
      [{ file: "הקלטה.wav", ms: true, out: 42 }, wavs],
      ...[0, null, "עברית", {}].map((ms) => [{ file: "הקלטה.wav", ms }, wavs]),
      ...["bad.wav", "big.wav", "folder.wav", "missing.wav", "../x.wav", "a.mp3", 5].map((file) => [{ file, ms: 1 }, wavs]),
      [{ file: "הקלטה.wav", ms: 1 }, wavs, undefined, false], [{}],
    ] as [Input, Scenario["files"]?, Scenario["variant"]?, false?][]).map(([input, files, variant, workspace]) =>
      ({ tool: "sound_align" as const, input, files, variant, workspace })),
  ];

  let files: NonNullable<Scenario["files"]> = {};
  let calls: unknown[][] = [];
  const key = (path: unknown) => relative(root, String(path)).split(sep).join("/");
  const exists = (path: unknown) => Object.hasOwn(files, key(path));
  const missing = () => Object.assign(Error("missing"), { code: "ENOENT" });
  t.mock.method(fs, "realpath", async (path: string) => {
    const k = key(path);
    if (k === "ws" || (k.startsWith("ws/") && (exists(path) || Object.keys(files).some((f) => f.startsWith(`${k}/`))))) return path;
    throw missing();
  });
  t.mock.method(fs, "lstat", async (path: string) => {
    if (exists(path)) return { isSymbolicLink: () => false };
    throw missing();
  });
  t.mock.method(fs, "stat", async (path: string) => {
    const k = key(path);
    calls.push(["stat", k]);
    if (!exists(path)) throw missing();
    const file = files[k];
    return { isFile: () => file !== "dir", size: file === "big" ? 201 * 1024 * 1024 : 4 };
  });
  t.mock.method(fs, "readFile", async (path: string, encoding?: string) => {
    const k = key(path);
    calls.push(["read", k]);
    if (!exists(path)) throw missing();
    const file = files[k];
    if (encoding === "utf8") return file === "invalid" ? "{" : JSON.stringify(file);
    return file === "wav" ? wav : file === "midi" ? midi : invalid;
  });
  t.mock.method(fs, "mkdir", async (path: string, options: { recursive: boolean }) => {
    assert.deepEqual(options, { recursive: true });
    calls.push(["mkdir", key(path)]);
  });
  t.mock.method(fs, "writeFile", async (path: string, content: string | Uint8Array) => {
    calls.push(["write", key(path), typeof content === "string" ? content : [...content]]);
  });
  t.mock.method(crypto, "randomBytes", (n: number) => {
    calls.push(["randomBytes", n]);
    return Buffer.from([1, 2, 3, 4, 5]);
  });
  syncBuiltinESMExports();
  try {
    for (const row of scenarios) {
      calls = [];
      files = row.files ?? {};
      const api: MidiApi = {
        notesToMidi: (notes, options) => { calls.push(["notesToMidi", notes, options]); return midi; },
        midiToNotes: (bytes) => {
          calls.push(["midiToNotes", [...bytes]]);
          if (bytes[0] === 0) return { error: "not MIDI" };
          return { notes: [{ at: 0, len: 1, note: 60, vel: 0.8 }], bpm: 90, tracks: row.variant === "multiple" ? 2 : 1, drums: row.variant === "multiple", dropped: row.variant === "multiple" ? 3 : 0 };
        },
      };
      const tool = row.tool === "piano_roll" ? rollTools(data)[0]!
        : row.tool === "roll_midi" ? rollMidiTool({ pluginDataRoot: data, load: async () => { calls.push(["load", "midi"]); return api; } })
        : soundAlignTool(async () => {
          calls.push(["load", "align"]);
          return {
            MAX_SHIFT_MS: row.variant === "small-shift" ? 2 : 1000,
            moveSound: (channels, samples, rate) => {
              calls.push(["moveSound", channels.map((channel) => [...channel]), samples, rate]);
              return samples <= -2 ? [] : channels;
            },
          };
        });
      const result = await tool.run(row.input, (row.workspace === false ? {} : { workspace }) as never);
      record("run", row, { result, calls });
    }
  } finally {
    t.mock.restoreAll();
    syncBuiltinESMExports();
  }
  if (process.env.KESHER_GOLDEN_WRITE === "1") writeGolden(name, cases);
  assert.deepEqual(readGolden(name).map((row: unknown) => JSON.stringify(row)), cases.map((row) => JSON.stringify(row)));
});
