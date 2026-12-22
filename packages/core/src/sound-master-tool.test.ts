import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { readWav, writeWav } from "./sound-automate-tool.js";
import { soundMasterTools } from "./sound-master-tool.js";
import { groupOfTool } from "./chat-tool-groups.js";

const UI = join(import.meta.dirname, "../../../plugins/sound-editor/ui");
const plugins = { fileOf: (id: string, rel: string) => (id === "sound-editor" ? join(UI, rel.replace(/^ui\//, "")) : undefined) };
const tone = (rate: number, secs: number, l: number, r: number) => ({ rate, channels: [new Float32Array(Math.round(rate * secs)).fill(l), new Float32Array(Math.round(rate * secs)).fill(r)] });
const run = async (ws: string, input: Record<string, unknown>) => {
  const [tool] = soundMasterTools(plugins);
  assert.ok(tool);
  return String((await tool.run(input, { workspace: ws } as never)).output);
};
const read = async (p: string) => { const w = readWav(await readFile(p)); if ("error" in w) throw new Error(w.error); return w.channels as [Float32Array, Float32Array]; };

test("sound_master fades the master out, limits, and narrows, into a new file; the original is untouched", async () => {
  const ws = await mkdtemp(join(tmpdir(), "kesher-master-"));
  try {
    const src = join(ws, "in.wav");
    await writeFile(src, writeWav(tone(1000, 2, 0.9, 0.3)));
    const before = await readFile(src);
    const said = await run(ws, { file: "in.wav", master: [{ t: 1, v: 100 }, { t: 2, v: 0 }], ceiling: [{ t: 0, v: -6 }], widthPct: 0 });
    assert.match(said, /Applied 2 master points, 1 ceiling point \(limiter on\)\. Saved as in\.master\.wav/);
    assert.deepEqual(await readFile(src), before);
    const [l, r] = await read(join(ws, "in.master.wav"));
    assert.ok(Math.abs(l[200]! - r[200]!) < 2e-3, "width 0: both channels the same");
    assert.ok(Math.max(...l.subarray(0, 900)) <= Math.pow(10, -6 / 20) + 2e-3, "held under -6 dB");
    assert.ok(Math.abs(l[1999]!) < 0.01 && Math.abs(r[1999]!) < 0.01, "faded to silence at the end");
    assert.match(await run(ws, { file: "in.wav", chorusPct: 50 }), /Could not write/, "a second run onto the same name is refused");
  } finally { await rm(ws, { recursive: true, force: true }); }
});

test("sound_master releaseMs turns the limiter on and sets how fast it lets go", async () => {
  const ws = await mkdtemp(join(tmpdir(), "kesher-master-"));
  try {
    const loud = new Float32Array(1000).fill(0.2);
    loud.fill(1, 100, 110); // a short peak, then quiet
    await writeFile(join(ws, "in.wav"), writeWav({ rate: 1000, channels: [loud] }));
    const after = async (releaseMs: number, out: string) => {
      assert.match(await run(ws, { file: "in.wav", releaseMs, out }), /limiter on/);
      const w = readWav(await readFile(join(ws, out)));
      if ("error" in w) throw new Error(w.error);
      return w.channels[0]![200]!;
    };
    const fast = await after(10, "fast.wav"), slow = await after(500, "slow.wav");
    assert.ok(fast > slow + 0.01, `a short release has recovered more (${fast} vs ${slow})`);
    assert.ok(Math.abs((await after(1, "clamped.wav")) - fast) < 1e-4, "under 10 ms counts as 10");
  } finally { await rm(ws, { recursive: true, force: true }); }
});

test("sound_master says what is wrong: nothing to do, width on a mono file, not a wav", async () => {
  const ws = await mkdtemp(join(tmpdir(), "kesher-master-"));
  try {
    await writeFile(join(ws, "in.wav"), writeWav(tone(1000, 1, 0.5, 0.5)));
    assert.match(await run(ws, { file: "in.wav" }), /give at least one lane/);
    assert.match(await run(ws, { file: "in.wav", master: [{ t: 0, v: "x" }] }), /give at least one lane/);
    await writeFile(join(ws, "mono.wav"), writeWav({ rate: 1000, channels: [new Float32Array(1000).fill(0.5)] }));
    assert.match(await run(ws, { file: "mono.wav", widthPct: 150 }), /width needs a stereo/);
    assert.match(await run(ws, { file: "notes.txt", master: [{ t: 0, v: 50 }] }), /needs a \.wav/);
  } finally { await rm(ws, { recursive: true, force: true }); }
});

test("sound_master is offered only with the Sound editor, and sits in the audio group", () => {
  assert.deepEqual(soundMasterTools({ fileOf: () => undefined }), []);
  assert.equal(groupOfTool("sound_master"), "audio");
});
