import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
// @ts-expect-error plain browser module, no types
import { alignTake, latencySamples, micChoices, micConstraints, MAX_SHIFT_MS, MAX_TAKE_SECONDS, moveSound, overdubStart, takeFits } from "../../../plugins/sound-editor/ui/overdub.js";
import { readWav, writeWav } from "./sound-automate-tool.js";
import { soundAlignTools } from "./sound-align-tool.js";
import { groupOfTool } from "./chat-tool-groups.js";

test("latencySamples adds the browser's delays and the hand-set extra, ignores junk, and is capped", () => {
  assert.equal(latencySamples(0.01, 0.04, 48000), 2400);
  assert.equal(latencySamples(0.01, 0.04, 48000, 20), 3360);
  assert.equal(latencySamples(undefined, NaN, 48000), 0, "a browser without the values: no fix");
  assert.equal(latencySamples(0.01, 0.01, 48000, -500), 0, "never negative");
  assert.equal(latencySamples(5, 5, 1000), MAX_SHIFT_MS, "capped at a second");
  assert.equal(latencySamples(0.1, 0.1, 0), 0);
});

test("moveSound moves later with silence or earlier by dropping the start; limits and junk are refused", () => {
  const a = new Float32Array([1, 2, 3, 4]);
  const later = moveSound([a], 2, 1000);
  assert.deepEqual([...later[0]!], [0, 0, 1, 2, 3, 4]);
  assert.deepEqual([...moveSound([a], -3, 1000)[0]!], [4]);
  assert.equal(moveSound([a], -9, 1000)[0]!.length, 0, "more than there is: empty");
  assert.deepEqual([...a], [1, 2, 3, 4], "the input is untouched");
  assert.throws(() => moveSound([a], 5000, 1000), /over/);
  assert.throws(() => moveSound([a], NaN, 1000), /not a number/);
  const st = moveSound([a, new Float32Array([9, 9, 9, 9])], 1, 1000);
  assert.equal(st.length, 2);
  assert.equal(st[1]!.length, 5);
});

test("alignTake drops the late start of a take; a take that is only delay comes back empty", () => {
  const take = [Float32Array.from({ length: 100 }, (_, i) => i)];
  assert.equal(alignTake(take, 10, 1000)[0]![0], 10);
  assert.equal(alignTake(take, 10, 1000)[0]!.length, 90);
  assert.equal(alignTake(take, -5, 1000)[0]!.length, 100, "a negative delay is no delay");
  assert.equal(alignTake(take, 500, 1000)[0]!.length, 0);
});

test("overdubStart: the playhead, or the beginning when it is at the end; takeFits caps a take", () => {
  assert.equal(overdubStart(500, 1000), 500);
  assert.equal(overdubStart(995, 1000), 0);
  assert.equal(overdubStart(-4, 1000), 0);
  assert.equal(overdubStart(NaN, 1000), 0);
  assert.ok(takeFits(0, 4096, 48000));
  assert.ok(!takeFits(MAX_TAKE_SECONDS * 48000 - 100, 4096, 48000));
});

const UI = join(import.meta.dirname, "../../../plugins/sound-editor/ui");
const plugins = { fileOf: (id: string, rel: string) => (id === "sound-editor" ? join(UI, rel.replace(/^ui\//, "")) : undefined) };

test("sound_align writes a new file moved later or earlier and says what is wrong; the original is untouched", async () => {
  const ws = await mkdtemp(join(tmpdir(), "kesher-align-"));
  try {
    const src = join(ws, "take.wav");
    await writeFile(src, writeWav({ rate: 1000, channels: [new Float32Array(1000).fill(0.5)] }));
    const before = await readFile(src);
    const [tool] = soundAlignTools(plugins);
    assert.ok(tool);
    const run = async (i: Record<string, unknown>) => String((await tool.run(i, { workspace: ws } as never)).output);
    assert.match(await run({ file: "take.wav", ms: -40 }), /40 ms earlier\. Saved as take\.aligned\.wav/);
    const out = readWav(await readFile(join(ws, "take.aligned.wav")));
    assert.ok(!("error" in out) && out.channels[0]!.length === 960);
    assert.match(await run({ file: "take.wav", ms: 25, out: "later.wav" }), /25 ms later/);
    const later = readWav(await readFile(join(ws, "later.wav")));
    assert.ok(!("error" in later) && later.channels[0]!.length === 1025 && later.channels[0]![0] === 0);
    assert.deepEqual(await readFile(src), before);
    assert.match(await run({ file: "take.wav", ms: -40 }), /Could not write/, "an existing file is not overwritten");
    assert.match(await run({ file: "take.wav", ms: 0 }), /Nothing to do/);
    assert.match(await run({ file: "take.wav", ms: 5000 }), /from -1000 to 1000/);
    assert.match(await run({ file: "take.wav", ms: -5000 }), /from -1000 to 1000/);
    assert.match(await run({ file: "nope.wav", ms: 5 }), /Could not find/);
    assert.match(await run({ file: "take.mp3", ms: 5 }), /needs a \.wav/);
    assert.match(await run({ file: "../x.wav", ms: 5 }), /Could not find|needs/);
    await writeFile(join(ws, "tiny.wav"), writeWav({ rate: 1000, channels: [new Float32Array(10)] }));
    assert.match(await run({ file: "tiny.wav", ms: -50 }), /Nothing would be left/);
  } finally { await rm(ws, { recursive: true, force: true }); }
});

test("sound_align is offered only with the Sound editor, and sits in the audio group", () => {
  assert.deepEqual(soundAlignTools({ fileOf: () => undefined }), []);
  assert.equal(groupOfTool("sound_align"), "audio");
});

test("the microphone picker: the raw sound from the chosen input, and a list with the default first", () => {
  assert.deepEqual(micConstraints(""), { echoCancellation: false, noiseSuppression: false, autoGainControl: false });
  assert.deepEqual(micConstraints("default"), micConstraints(""));
  assert.deepEqual(micConstraints("abc").deviceId, { exact: "abc" });
  const devices = [
    { kind: "audioinput", deviceId: "default", label: "Default" },
    { kind: "audioinput", deviceId: "usb1", label: "USB interface" },
    { kind: "audiooutput", deviceId: "spk", label: "Speakers" },
    { kind: "audioinput", deviceId: "head2", label: "" },
    { kind: "audioinput", deviceId: "usb1", label: "USB interface" },
  ];
  assert.deepEqual(micChoices(devices, "usb1"), [
    { id: "", label: "The system's default", on: false },
    { id: "usb1", label: "USB interface", on: true },
    { id: "head2", label: "Microphone 2", on: false },
  ]);
  // A saved input that is gone: the default is the one in use.
  assert.equal(micChoices(devices, "gone")[0]!.on, true);
  assert.equal(micChoices(null, "", true)[0]!.label, "ברירת המחדל של המערכת");
});
