import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { cleanRollNotes, parsePattern, parsePitch, rollTools } from "./roll-tools.js";
import { groupOfTool } from "./chat-tool-groups.js";

test("pitch names and numbers read as MIDI", () => {
  assert.equal(parsePitch("C4"), 60);
  assert.equal(parsePitch("a4"), 69);
  assert.equal(parsePitch("F#3"), 54);
  assert.equal(parsePitch("Bb2"), 46);
  assert.equal(parsePitch(61.4), 61);
  assert.equal(parsePitch("64"), 64);
  assert.equal(parsePitch("H4"), undefined);
  assert.equal(parsePitch(NaN), undefined);
  assert.equal(parsePitch({}), undefined);
});

test("a pattern lays notes end to end, with rests and chords", () => {
  const n = parsePattern("C4:1 E4 -:1 C4+E4+G4:2 junk:x G4:0");
  assert.deepEqual(n.map((x) => [x.at, x.len, x.note]), [[0, 1, 60], [1, 1, 64], [3, 2, 60], [3, 2, 64], [3, 2, 67]]);
});

test("notes from the model are cleaned like the editor does", () => {
  const out = cleanRollNotes([{ note: "E4", at: 2, len: 1 }, { note: 60, at: -3, len: 0.01, vel: 9 }, { note: 5, at: 0 }, { note: "x", at: 0 }, null, { note: 60, at: 9999 }]);
  assert.deepEqual(out.map((n) => [n.at, n.note]), [[0, 12], [0, 60], [2, 64]]);
  assert.equal(out.find((n) => n.note === 60)!.len, 0.25);
  assert.equal(out.find((n) => n.note === 60)!.vel, 1);
  assert.deepEqual(cleanRollNotes("nope"), []);
  assert.equal(cleanRollNotes(Array.from({ length: 5000 }, (_, i) => ({ note: 60, at: i % 500 }))).length, 4000);
});

test("the tool writes the item the roll surface reads and returns its address", async () => {
  const root = await mkdtemp(join(tmpdir(), "kesher-roll-"));
  try {
    const tool = rollTools(root)[0]!;
    const res = await tool.run({ title: "Scale", pattern: "C4 D4 E4", bpm: 5000, wave: "bogus" }, {} as never);
    const id = /#\/s\/sound-editor\/roll\/(r[0-9a-f]{10})/.exec(res.output)?.[1];
    assert.ok(id, res.output);
    const saved = JSON.parse(await readFile(join(root, "sound-editor", "storage", `roll-${id}.json`), "utf8"));
    assert.equal(saved.notes.length, 3);
    assert.equal(saved.bpm, 300);
    assert.equal(saved.wave, "saw");
    assert.equal(saved.title, "Scale");
  } finally { await rm(root, { recursive: true, force: true }); }
});

test("the tool is in its own group", () => {
  assert.equal(groupOfTool("piano_roll"), "roll");
});
