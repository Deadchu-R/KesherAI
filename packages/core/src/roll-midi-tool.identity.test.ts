import assert from "node:assert/strict";
import { mkdir, mkdtemp, readFile, rm, truncate, writeFile } from "node:fs/promises";
import { join, relative, resolve, sep } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { readGolden, writeGolden } from "../../../tools/identity/golden.mjs";
import { rollIdOf, rollMidiTool, rollMidiTools, type MidiApi } from "./roll-midi-tool.js";
import { cleanRollNotes, DRUM_NAMES, parsePattern, parsePitch, parseSteps, ROLL_LIMITS, ROLL_WAVES, rollTools } from "./roll-tools.js";
import { soundAlignTool, soundAlignTools, type AlignApi } from "./sound-align-tool.js";
import { writeWav } from "./sound-automate-tool.js";

type Input = Record<string, unknown>;

test("R37 roll and alignment identity", async () => {
  const cases: unknown[] = [];
  const record = (kind: string, input: unknown, expected: unknown) => cases.push({ kind, input, expected });
  record("limits", null, ROLL_LIMITS);
  record("waves", null, ROLL_WAVES);
  record("drum_names", null, DRUM_NAMES);
  for (const input of ["#/s/sound-editor/roll/r0123456789", "abc", " r-1_ ", "r1/..", "r1/", "a".repeat(41), 5, "", "שלום"]) {
    record("id", input, rollIdOf(input) ?? null);
  }
  for (const input of ["C4", "a4", "F#3", "Bb2", " C♯-1 ", "D♭0", 61.4, -1.5, "64", "H4", "C10", {}, null, "", "דו"]) {
    record("pitch", input, parsePitch(input) ?? null);
  }
  assert.equal(parsePitch(NaN), undefined);
  for (const input of ["C4:1 E4 -:1 C4+E4+G4:2 junk:x G4:0", "", "שלום:2 C4:0x2\uFEFFE4:1:ignored", "C4:1e308 -:1e308 E4"]) {
    record("pattern", input, parsePattern(input));
  }
  for (const input of [{ kick: "x...X...", "Open Hat": "..o.", 44: "x", cowbell: 5, banjo: "xxxx", 99: "x" },
    "x", null, {}, { "מקל": "x", kick: "😀X", "closed_hat": "o" }]) {
    record("steps", input, parseSteps(input));
  }
  for (const input of [[{ note: "E4", at: 2, len: 1 }, { note: 60, at: -3, len: 0.01, vel: 9 }, { note: 5, at: 0 },
    { note: "x", at: 0 }, null, { note: 60, at: 9999 }], "nope", [], [{ note: 60, at: "511.99", len: null, vel: null },
    { note: 130, at: [], len: false, vel: "שלום" }, { note: 61 }, { note: 62, at: true, len: "Infinity" }]]) {
    record("clean", input, cleanRollNotes(input));
  }
  record("clean_limit", 5000, cleanRollNotes(Array.from({ length: 5000 }, (_, i) => ({ note: 60, at: i % 500 }))).length);
  record("step_limit", 500, parseSteps({ kick: "x".repeat(500) }).length);
  record("pattern_limit", 2010, parsePattern("C4 ".repeat(2010)).length);

  const temp = fileURLToPath(new URL("../../../.kesher-tmp/", import.meta.url));
  await mkdir(temp, { recursive: true });
  const root = await mkdtemp(join(temp, "roll-identity-"));
  try {
    const ws = join(root, "workspace");
    const store = join(root, "sound-editor", "storage");
    await mkdir(ws);
    const ctx = { workspace: ws } as never;
    const noWorkspace = {} as never;
    const piano = rollTools(root)[0]!;
    record("piano_spec", null, { risk: piano.risk, spec: piano.spec });
    const captureRoll = async (result: { output: string }) => {
      const id = /\/roll\/(r[0-9a-f]{10})/.exec(result.output)?.[1];
      if (!id) return { result };
      const saved = await readFile(join(store, `roll-${id}.json`), "utf8");
      return { result: { ...result, output: result.output.replace(id, "r0123456789") }, saved };
    };
    for (const input of [
      { title: "Scale", pattern: "C4 D4 E4", bpm: 5000, wave: "bogus" },
      { steps: { kick: "x...x...", snare: "....x..." }, bpm: 110 },
      { steps: { kick: "x" }, wave: "saw" },
      { title: "  תופים  ", pattern: "C4:2 -:2", steps: { hat: "Xo" }, notes: [{ note: "D4", at: 1 }], bpm: "89.5", wave: ["triangle"] },
      { title: "א".repeat(119) + "😀", pattern: "C4:1e308 -:1e308 E4" },
      { pattern: 77, notes: "bad", title: false, bpm: 0 }, {},
    ]) {
      record("piano", input, await captureRoll(await piano.run(input, noWorkspace)));
    }

    for (const available of [false, true]) {
      for (const [kind, make] of [
        ["midi_plugins", (plugins: { fileOf: (id: string, rel: string) => string | undefined }) => rollMidiTools(plugins, root)],
        ["align_plugins", soundAlignTools],
      ] as const) {
        const lookups: string[][] = [];
        const tools = make({ fileOf: (id, rel) => {
          lookups.push([id, rel]);
          return available ? "plugin.mjs" : undefined;
        } });
        record(kind, available, { names: tools.map((tool) => tool.spec.name), lookups });
      }
    }

    const savedRoll = { notes: parsePattern("C4 D4 E4:2"), bpm: 90, wave: "drums", title: "סולם" };
    const decoded = { notes: savedRoll.notes, bpm: 90, tracks: 2, drums: false, dropped: 1 };
    const midiBytes = Uint8Array.of(77, 84, 104, 100);
    let midiCalls: unknown[] = [];
    const midi: MidiApi = {
      notesToMidi(notes, options) {
        midiCalls.push({ notes, options });
        return midiBytes;
      },
      midiToNotes(bytes) {
        midiCalls.push([...bytes]);
        if (bytes[0] !== midiBytes[0]) return { error: "bad header" };
        return bytes[1] === 0 ? { ...decoded, tracks: 1, drums: true, dropped: 0 } : decoded;
      },
    };
    const midiTool = rollMidiTool({ pluginDataRoot: root, load: async () => {
      midiCalls.push("load");
      return midi;
    } });
    record("midi_spec", null, { risk: midiTool.risk, spec: midiTool.spec });
    await writeFile(join(store, "roll-demo.json"), JSON.stringify(savedRoll));
    await writeFile(join(store, "roll-empty.json"), "{}");
    await writeFile(join(store, "roll-invalid.json"), "{");
    await writeFile(join(ws, "bad.mid"), Uint8Array.of(0));
    await writeFile(join(ws, "one.MIDI"), Uint8Array.of(77, 0));
    await writeFile(join(ws, "huge.mid"), "");
    await truncate(join(ws, "huge.mid"), 4 * 1024 * 1024 + 1);
    const midiCase = async (input: Input, workspace = true, written?: string) => {
      midiCalls = [];
      const preview = await midiTool.preview!(input, workspace ? ctx : noWorkspace);
      const result = await captureRoll(await midiTool.run(input, workspace ? ctx : noWorkspace));
      const bytes = written ? [...await readFile(join(ws, written))] : undefined;
      record("midi", { args: input, workspace, written, savedRoll, decoded }, { preview, ...result, calls: midiCalls, bytes });
    };
    await midiCase({ op: "import", midi: "a.mid" }, false);
    await midiCase({ op: "export", roll: "#/s/sound-editor/roll/demo", out: "scale.mid" }, true, "scale.mid");
    await midiCase({ op: "export", roll: "demo", out: "scale.mid" });
    await midiCase({ op: "export", roll: "demo", out: "../outside.mid" });
    await midiCase({ op: "export", roll: "demo", out: 5 }, true, "roll.mid");
    await midiCase({ op: "export", roll: "missing" });
    await midiCase({ op: "export", roll: "invalid" });
    await midiCase({ op: "export", roll: "empty" });
    await midiCase({ op: "export", roll: "עברית" });
    await midiCase({ op: "import", midi: "scale.mid", title: "  שוב  " });
    await midiCase({ op: "import", midi: "one.MIDI" });
    await midiCase({ op: "import", midi: "a.txt" });
    await midiCase({ op: "import", midi: "../x.mid" });
    await midiCase({ op: "import", midi: "חסר.mid" });
    await midiCase({ op: "import", midi: "bad.mid" });
    await midiCase({ op: "import", midi: "huge.mid" });
    await midiCase({ op: "import", midi: [1, 2] });
    await midiCase({ op: false });
    await midiCase({});

    let alignCalls: unknown[] = [];
    const alignApi: AlignApi = {
      MAX_SHIFT_MS: 1000,
      moveSound(channels, samples, rate) {
        alignCalls.push({ samples, rate });
        return channels.map((channel) => {
          if (samples <= 0) return channel.slice(-samples);
          const shifted = new Float32Array(channel.length + samples);
          shifted.set(channel, samples);
          return shifted;
        });
      },
    };
    const align = soundAlignTool(async () => {
      alignCalls.push("load");
      return alignApi;
    });
    record("align_spec", null, { risk: align.risk, spec: align.spec });
    await writeFile(join(ws, "take.WAV"), writeWav({ rate: 1000, channels: [Float32Array.of(0, 0.5, -0.5, 0)] }));
    await writeFile(join(ws, "bad.wav"), "");
    const alignCase = async (input: Input, workspace = true, written?: string) => {
      alignCalls = [];
      const preview = await align.preview!(input, workspace ? ctx : noWorkspace);
      const result = await align.run(input, workspace ? ctx : noWorkspace);
      const bytes = written ? [...await readFile(join(ws, written))] : undefined;
      record("align", { args: input, workspace, written }, { preview, result, calls: alignCalls, bytes });
    };
    await alignCase({ file: "take.WAV", ms: 1 }, false);
    await alignCase({ file: "take.WAV", ms: "1.5" }, true, "take.aligned.wav");
    await alignCase({ file: "take.WAV", ms: -1.5, out: "מוקדם.wav" }, true, "מוקדם.wav");
    await alignCase({ file: "take.WAV", ms: 2 });
    await alignCase({ file: "take.WAV", ms: 2, out: "take.WAV" });
    await alignCase({ file: "take.WAV", ms: 2, out: "../outside.wav" });
    await alignCase({ file: "take.WAV", ms: 1001 });
    await alignCase({ file: "take.WAV", ms: -4 });
    await alignCase({ file: "take.WAV", ms: 0 });
    await alignCase({ file: "take.WAV", ms: "שלום" });
    await alignCase({ file: "חסר.wav", ms: 1 });
    await alignCase({ file: "bad.wav", ms: 1 });
    await alignCase({ file: 5, ms: 1 });
    await alignCase({});
  } finally {
    const child = relative(resolve(temp), resolve(root));
    assert.ok(/^roll-identity-[^/\\]+$/.test(child) && !child.includes(sep));
    await rm(root, { recursive: true, force: true });
  }
  if (process.env.KESHER_GOLDEN_WRITE === "1") writeGolden("roll_midi_tool", cases);
  assert.deepEqual(readGolden("roll_midi_tool").map((entry) => JSON.stringify(entry)), cases.map((entry) => JSON.stringify(entry)));
});
