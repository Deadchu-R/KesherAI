import { pathToFileURL } from "node:url";
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { readWav, writeWav } from "./sound-automate-tool.js";
import { effectPcm, soundEffectTools } from "./sound-effect-tool.js";
import { groupOfTool } from "./chat-tool-groups.js";

const UI = join(import.meta.dirname, "../../../plugins/sound-editor/ui");
const plugins = { fileOf: (id: string, rel: string) => (id === "sound-editor" ? join(UI, rel.replace(/^ui\//, "")) : undefined) };
const loud = (rate: number, secs: number, chs: number) => ({ rate, channels: Array.from({ length: chs }, () => Float32Array.from({ length: Math.round(rate * secs) }, (_, i) => 1.0 * Math.sin((2 * Math.PI * 200 * i) / rate))) });

test("sound_effect limits a file into a new one, the original untouched, and says what ran", async () => {
  const ws = await mkdtemp(join(tmpdir(), "kesher-fx-"));
  try {
    const src = join(ws, "in.wav");
    await writeFile(src, writeWav(loud(8000, 1, 2)));
    const before = await readFile(src);
    const [tool] = soundEffectTools(plugins);
    assert.ok(tool);
    assert.equal(groupOfTool("sound_effect"), "audio");
    const r = await tool.run({ file: "in.wav", effects: ["limiter", "chorus", "limiter"] }, { workspace: ws } as never);
    assert.match(String(r.output), /Applied limiter, chorus\. Saved as in\.fx\.wav/);
    assert.deepEqual(await readFile(src), before);
    const out = readWav(await readFile(join(ws, "in.fx.wav")));
    if ("error" in out) throw new Error(out.error);
    assert.equal(out.channels.length, 2);
    // the chorus after the limiter may add copies, so the ceiling is checked with the limiter alone
    const lim = await tool.run({ file: "in.wav", effects: "limiter", out: "lim.wav" }, { workspace: ws } as never);
    assert.match(String(lim.output), /Saved as lim\.wav/);
    const l = readWav(await readFile(join(ws, "lim.wav")));
    if ("error" in l) throw new Error(l.error);
    assert.ok(l.channels[1]!.every((v) => Math.abs(v) <= 0.8913 + 1e-3));
    const again = await tool.run({ file: "in.wav", effects: ["widen"], out: "lim.wav" }, { workspace: ws } as never);
    assert.match(String(again.output), /Could not write the new file/, "never overwrites");
  } finally { await rm(ws, { recursive: true, force: true }); }
});

test("effectPcm refuses bad input in plain words, limits a stretch, and skips widen on mono", async () => {
  const [tool] = soundEffectTools(plugins);
  assert.ok(tool);
  const api = await import(pathToFileURL(join(UI, "effects.js")).href) as never;
  const pcm = loud(8000, 1, 1);
  assert.deepEqual(effectPcm(api, pcm, {}), { error: "give at least one effect in `effects` (lowCut, highCut, bass, treble, voice, compress, reverb, gate, deess, limiter, chorus, widen)" });
  assert.match((effectPcm(api, pcm, { effects: ["boom"] }) as { error: string }).error, /unknown effect boom/);
  assert.match((effectPcm(api, pcm, { effects: ["limiter"], start: 2, end: 1 }) as { error: string }).error, /stretch is empty/);
  const r = effectPcm(api, pcm, { effects: ["widen", "limiter"], start: 0.5, end: 1 });
  assert.ok(!("error" in r));
  if ("error" in r) return;
  assert.deepEqual(r.applied, ["limiter"]);
  assert.match(r.notes[0]!, /widen needs a stereo/);
  assert.equal(r.pcm.channels[0]![100], pcm.channels[0]![100], "before the stretch: untouched");
  assert.ok(Math.abs(r.pcm.channels[0]![6040]!) <= 0.8913 + 1e-3);
  assert.equal(pcm.channels[0]![6040], loud(8000, 1, 1).channels[0]![6040], "input not changed");
  assert.deepEqual(soundEffectTools({ fileOf: () => undefined }), []);
});
