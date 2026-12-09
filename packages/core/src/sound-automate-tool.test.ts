import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { readWav, soundAutomateTools, writeWav } from "./sound-automate-tool.js";
import { groupOfTool } from "./chat-tool-groups.js";

const UI = join(import.meta.dirname, "../../../plugins/sound-editor/ui");
const plugins = { fileOf: (id: string, rel: string) => (id === "sound-editor" ? join(UI, rel.replace(/^ui\//, "")) : undefined) };
const tone = (rate: number, secs: number, chs: number) => ({ rate, channels: Array.from({ length: chs }, () => new Float32Array(Math.round(rate * secs)).fill(0.5)) });

test("a WAV is written and read back (16-bit), and other files are refused in words", () => {
  const back = readWav(writeWav(tone(8000, 0.1, 2)));
  assert.ok(!("error" in back));
  if ("error" in back) return;
  assert.equal(back.rate, 8000);
  assert.equal(back.channels.length, 2);
  assert.equal(back.channels[0]!.length, 800);
  assert.ok(Math.abs(back.channels[1]![10]! - 0.5) < 1e-3);
  assert.deepEqual(readWav(new Uint8Array(100)), { error: "not a WAV file" });
});

test("sound_automate fades a stereo file in and pans it, into a new file, the original untouched", async () => {
  const ws = await mkdtemp(join(tmpdir(), "kesher-automate-"));
  try {
    const src = join(ws, "in.wav");
    await writeFile(src, writeWav(tone(1000, 2, 2)));
    const before = await readFile(src);
    const [tool] = soundAutomateTools(plugins);
    assert.ok(tool);
    const r = await tool.run({ file: "in.wav", volume: [{ t: 0, v: 0 }, { t: 1, v: 100 }], pan: [{ t: 0, v: -100 }, { t: 2, v: 100 }] }, { workspace: ws } as never);
    assert.match(String(r.output), /Applied 2 volume points and 2 pan points\. Saved as in\.auto\.wav/);
    assert.deepEqual(await readFile(src), before);
    const out = readWav(await readFile(join(ws, "in.auto.wav")));
    if ("error" in out) throw new Error(out.error);
    const [l, rr] = out.channels as [Float32Array, Float32Array];
    assert.ok(Math.abs(l[0]!) < 1e-3, "silent at the start");
    assert.ok(l[100]! > 0 && l[100]! < 0.5 * 0.1 + 0.05 && l[100]! > rr[100]!, "early: quiet and mostly left");
    assert.ok(rr[1900]! > l[1900]!, "late: mostly right");
    assert.ok(Math.abs(rr[1999]! - 0.5) < 2e-3, "right channel at full by the end");
    // a second run onto the same name is refused (never over a file)
    const again = await tool.run({ file: "in.wav", volume: [{ t: 0, v: 50 }] }, { workspace: ws } as never);
    assert.match(String(again.output), /Could not write/);
  } finally { await rm(ws, { recursive: true, force: true }); }
});

test("sound_automate says what is wrong: no points, pan on a mono file, not a wav", async () => {
  const ws = await mkdtemp(join(tmpdir(), "kesher-automate-"));
  try {
    await writeFile(join(ws, "m.wav"), writeWav(tone(1000, 1, 1)));
    await writeFile(join(ws, "x.wav"), new Uint8Array(60));
    const [tool] = soundAutomateTools(plugins);
    assert.match(String((await tool!.run({ file: "m.wav" }, { workspace: ws } as never)).output), /at least one point/);
    assert.match(String((await tool!.run({ file: "m.wav", pan: [{ t: 0, v: 10 }] }, { workspace: ws } as never)).output), /stereo/);
    assert.match(String((await tool!.run({ file: "x.wav", volume: [{ t: 0, v: 1 }] }, { workspace: ws } as never)).output), /Could not read that WAV/);
    assert.match(String((await tool!.run({ file: "../m.wav", volume: [{ t: 0, v: 1 }] }, { workspace: ws } as never)).output), /Could not find|needs/);
  } finally { await rm(ws, { recursive: true, force: true }); }
});

test("the tool is offered only while the sound editor is active, and sits in the sound group", () => {
  assert.deepEqual(soundAutomateTools({ fileOf: () => undefined }), []);
  assert.equal(groupOfTool("sound_automate"), "audio");
});
