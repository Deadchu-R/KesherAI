import assert from "node:assert/strict";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { test } from "node:test";
import { readGolden, writeGolden } from "../../../tools/identity/golden.mjs";
import { readWav, writeWav, type Pcm } from "./sound-automate-tool.js";
import { masterPcm, soundMasterTool, soundMasterTools, type MasterApi } from "./sound-master-tool.js";

function fakeMaster(calls: unknown[]): MasterApi {
  return {
    fromUser(list, kind, rate, len) {
      calls.push(["fromUser", list ?? null, kind, rate, len]);
      if (!Array.isArray(list)) return [];
      return list.flatMap((point) => {
        if (typeof point?.t !== "number" || typeof point?.v !== "number") return [];
        return [{ t: point.t, v: point.v, ...(point.ease === true ? { e: "ease" as const } : {}) }];
      });
    },
    mix(base, limit) {
      calls.push(["mix", base.map((channel) => Array.from(channel)), limit]);
      base[0]![0] = 0.25;
      return base;
    },
  };
}

function pcmJson(pcm: Pcm) {
  return { rate: pcm.rate, channels: pcm.channels.map((channel) => Array.from(channel)) };
}

test("sound master matches the Rust golden cases", async () => {
  const cases: unknown[] = [];
  const stereo = { rate: 1000, channels: [[0.5, 0], [-0.5, 0]] };
  const mono = { rate: 1000, channels: [[0.5, 0]] };
  const empty = { rate: 1000, channels: [[]] };
  const lanes = {
    chorus: [{ t: 0, v: 50 }],
    width: [{ t: 0, v: 0 }],
    ceiling: [{ t: 0, v: -6 }],
    master: [{ t: 0, v: 100, ease: true }, { t: 1, v: 0 }],
  };
  const pcmCases = [
    { pcm: stereo, input: lanes },
    { pcm: stereo, input: { ceilingDb: -3, releaseMs: 900, widthPct: 0, chorusPct: 35 } },
    { pcm: mono, input: { releaseMs: 1 } },
    { pcm: mono, input: { releaseMs: 80 } },
    { pcm: mono, input: { chorusPct: 0 } },
    { pcm: mono, input: { widthPct: 150 } },
    { pcm: mono, input: { width: lanes.width } },
    { pcm: stereo, input: {} },
    { pcm: stereo, input: { master: [{ t: 0, v: "x" }], ceilingDb: "-6", widthPct: false, chorus: {} } },
    { pcm: empty, input: { releaseMs: 80 } },
    { pcm: { rate: 1000, channels: [] }, input: {} },
  ];
  for (const { pcm, input } of pcmCases) {
    const calls: unknown[] = [];
    const source = { rate: pcm.rate, channels: pcm.channels.map((channel) => Float32Array.from(channel)) };
    const mastered = masterPcm(fakeMaster(calls), source, input);
    const result = "error" in mastered ? mastered : { pcm: pcmJson(mastered.pcm), counts: mastered.counts, limiter: mastered.limiter };
    assert.deepEqual(pcmJson(source), pcm);
    cases.push({ kind: "pcm", pcm, input, result, calls });
  }

  const calls: unknown[] = [];
  const tool = soundMasterTool({
    load: async () => {
      calls.push(["load"]);
      return fakeMaster(calls);
    },
  });
  cases.push({ kind: "spec", result: { risk: tool.risk, spec: tool.spec } });
  for (const input of [{}, { file: null }, { file: "צליל.WAV" }, { file: [3, null, { wrong: true }] }]) {
    cases.push({ kind: "preview", input, result: await tool.preview?.(input, {} as never) });
  }
  for (const paths of [[], ["ui/mixer.js"], ["ui/automation.js"], ["ui/mixer.js", "ui/automation.js"]]) {
    const lookups: string[][] = [];
    const tools = soundMasterTools({
      fileOf: (id, rel) => {
        lookups.push([id, rel]);
        return paths.includes(rel) ? rel : undefined;
      },
    });
    cases.push({ kind: "plugins", paths, result: tools.map((found) => found.spec.name), lookups });
  }

  const scratch = join(import.meta.dirname, "../../../.kesher-tmp");
  await mkdir(scratch, { recursive: true });
  const workspace = await mkdtemp(join(scratch, "sound-master-"));
  try {
    const initial = [
      ["צליל.WAV", stereo], ["mono.wav", mono], ["empty.wav", empty], ["taken.wav", mono], [".wav", mono],
    ] as const;
    const originals = initial.map(([name, pcm]) => [
      name, writeWav({ rate: pcm.rate, channels: pcm.channels.map((channel) => Float32Array.from(channel)) }),
    ] as const);
    for (const [name, bytes] of originals) await writeFile(join(workspace, name), bytes);
    await writeFile(join(workspace, "broken.wav"), "not a WAV");
    await mkdir(join(workspace, "folder.wav"));

    const runs = [
      { input: { file: "צליל.WAV", ...lanes, out: "not-a-wav" }, saved: "צליל.master.wav" },
      { input: { file: "צליל.WAV", chorusPct: 50 } },
      { input: { file: "mono.wav", releaseMs: 500, out: "new/released.WAV" }, saved: "new/released.WAV" },
      { input: { file: ".wav", releaseMs: 10 }, saved: ".wav.master.wav" },
      { input: { file: "mono.wav", releaseMs: 10, out: "taken.wav" } },
      { input: { file: "mono.wav", releaseMs: 10, out: "mono.wav" } },
      { input: { file: "mono.wav", releaseMs: 10, out: "../outside.wav" } },
      { input: { file: "mono.wav", widthPct: 150 } },
      { input: { file: "צליל.WAV" } },
      { input: { file: "empty.wav", releaseMs: 80 } },
      { input: { file: "broken.wav", releaseMs: 80 } },
      { input: { file: "missing.wav", releaseMs: 80 } },
      { input: { file: "folder.wav", releaseMs: 80 } },
      { input: { file: "../outside.wav", releaseMs: 80 } },
      { input: { file: "notes.txt", releaseMs: 80 } },
      { input: { file: "mono.wav\n", releaseMs: 80 } },
      { input: { file: 42, releaseMs: 80 } },
      { input: { file: "mono.wav", releaseMs: 80 }, noWorkspace: true },
    ];
    for (const { input, noWorkspace = false, saved = null } of runs) {
      calls.length = 0;
      const result = await tool.run(input, { workspace: noWorkspace ? undefined : workspace } as never);
      let written = null;
      if (saved) {
        const pcm = readWav(await readFile(join(workspace, saved)));
        assert.ok(!("error" in pcm));
        written = pcmJson(pcm);
      }
      cases.push({ kind: "run", input, noWorkspace, saved, result, written, calls: [...calls] });
    }
    for (const [name, bytes] of originals) assert.deepEqual(await readFile(join(workspace, name)), Buffer.from(bytes));
  } finally {
    await rm(workspace, { recursive: true, force: true });
  }

  if (process.env.KESHER_GOLDEN_WRITE === "1") writeGolden("sound_master_tool", cases);
  const lines = (entries: unknown[]) => entries.map((entry) => JSON.stringify(entry));
  assert.deepEqual(lines(readGolden("sound_master_tool")), lines(cases));
});
