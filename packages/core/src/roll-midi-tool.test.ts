import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { rollIdOf, rollMidiTool, rollMidiTools, type MidiApi } from "./roll-midi-tool.js";
import { rollTools } from "./roll-tools.js";
import { groupOfTool } from "./chat-tool-groups.js";

const MIDI = join(import.meta.dirname, "../../../plugins/sound-editor/ui/midi.js");
const load = async () => (await import(pathToFileURL(MIDI).href)) as MidiApi;

test("ids are read from an id or an address, nothing else", () => {
  assert.equal(rollIdOf("#/s/sound-editor/roll/r0123456789"), "r0123456789");
  assert.equal(rollIdOf("abc"), "abc");
  assert.equal(rollIdOf("r1/.."), undefined);
  assert.equal(rollIdOf(5), undefined);
});

test("a roll goes out to a .mid file and comes back as a new roll", async () => {
  const root = await mkdtemp(join(tmpdir(), "kesher-rollmidi-")), ws = join(root, "ws");
  try {
    await mkdir(ws);
    const made = await rollTools(root)[0]!.run({ title: "Scale", pattern: "C4 D4 E4:2", bpm: 90 }, {} as never);
    const id = /roll\/(r[0-9a-f]{10})/.exec(made.output)![1]!;
    const tool = rollMidiTool({ load, pluginDataRoot: root });
    const ctx = { workspace: ws } as never;
    const out = await tool.run({ op: "export", roll: id, out: "scale.mid" }, ctx);
    assert.match(out.output, /Wrote 3 notes/);
    assert.equal((await readFile(join(ws, "scale.mid"))).subarray(0, 4).toString(), "MThd");
    assert.match((await tool.run({ op: "export", roll: id, out: "scale.mid" }, ctx)).output, /does not exist yet/); // never over a file
    const back = await tool.run({ op: "import", midi: "scale.mid", title: "Again" }, ctx);
    const id2 = /roll\/(r[0-9a-f]{10})/.exec(back.output)![1]!;
    const saved = JSON.parse(await readFile(join(root, "sound-editor", "storage", `roll-${id2}.json`), "utf8"));
    assert.equal(saved.bpm, 90);
    assert.deepEqual(saved.notes.map((n: { at: number; note: number }) => [n.at, n.note]), [[0, 60], [1, 62], [2, 64]]);
  } finally { await rm(root, { recursive: true, force: true }); }
});

test("refusals: no folder, outside the folder, not midi, missing roll", async () => {
  const root = await mkdtemp(join(tmpdir(), "kesher-rollmidi-"));
  try {
    const tool = rollMidiTool({ load, pluginDataRoot: root });
    assert.match((await tool.run({ op: "import", midi: "a.mid" }, {} as never)).output, /needs this chat's folder/);
    const ctx = { workspace: root } as never;
    assert.match((await tool.run({ op: "import", midi: "a.txt" }, ctx)).output, /needs a \.mid/);
    assert.match((await tool.run({ op: "import", midi: "../x.mid" }, ctx)).output, /Could not find/);
    assert.match((await tool.run({ op: "export", roll: "r000" }, ctx)).output, /Could not find the piano roll/);
    await writeFile(join(root, "bad.mid"), "nope");
    assert.match((await tool.run({ op: "import", midi: "bad.mid" }, ctx)).output, /Could not read that MIDI file/);
  } finally { await rm(root, { recursive: true, force: true }); }
});

test("offered only while the sound editor is active, in the roll group", () => {
  assert.deepEqual(rollMidiTools({ fileOf: () => undefined }, "x"), []);
  assert.equal(rollMidiTools({ fileOf: () => MIDI }, "x")[0]!.spec.name, "roll_midi");
  assert.equal(groupOfTool("roll_midi"), "roll");
});
