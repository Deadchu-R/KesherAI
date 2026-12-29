import assert from "node:assert/strict";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import test from "node:test";
import { readGolden, writeGolden } from "../../../tools/identity/golden.mjs";
import {
  MAX_BYTES, automatePcm, readWav, soundAutomateTool, soundAutomateTools, writeWav, type AutomateApi, type Pcm,
} from "./sound-automate-tool.js";
import { effectPcm, soundEffectTool, soundEffectTools, type EffectsApi } from "./sound-effect-tool.js";

type Input = Record<string, unknown>;
type Case = { id: string; op: string; args: unknown; result: unknown };
const names = ["lowCut", "highCut", "bass", "treble", "voice", "compress", "reverb", "gate", "deess", "limiter", "chorus", "widen"];
const stereo = { rate: 1000, channels: [[0.5, -0.5, 0, 1], [-0.25, 0.25, 0.125, -1]] };
const mono = { rate: stereo.rate, channels: stereo.channels.slice(0, 1) };
const pcm = (p: typeof stereo) => ({ rate: p.rate, channels: p.channels.map((c) => Float32Array.from(c)) });
const samples = (p: Pcm) => ({ rate: p.rate, channels: p.channels.map((c) => Array.from(c)) });
const volume = [{ t: 0, v: 0 }, { t: 1, v: 100, ease: true }];
const pan = [{ t: 0, v: -100 }, { t: 2, v: 100 }];

function automation(calls: unknown[]): AutomateApi {
  return {
    fromUser(list, kind, rate, len) {
      calls.push(["points", list, kind, rate, len]);
      return Array.isArray(list) ? list.filter((point) => typeof point?.t === "number" && typeof point?.v === "number") : [];
    },
    mix(base, track) {
      calls.push(["mix", base.map((c) => Array.from(c)), { samples: track.samples.map((c) => Array.from(c)), at: track.at, auto: track.auto }]);
      return track.samples.map((c) => Float32Array.from(c, (v, i) => i === 0 ? v + 0.25 : v));
    },
  };
}

function effects(calls: unknown[]): EffectsApi {
  return {
    EFFECTS: names,
    applyEffect(name, channels, a, b, rate, opts) {
      calls.push(["effect", name, a, b, rate, opts]);
      for (const c of channels) for (let i = a; i < b && i < c.length; i++) c[i] = -c[i]!;
      return false;
    },
  };
}

function decode(bytes: Uint8Array) {
  try {
    const result = readWav(bytes);
    return "error" in result ? result : samples(result);
  } catch (error) {
    return { thrown: (error as Error).message };
  }
}

function wavOf(format: number, bits: number, channels: number, rate: number, data: number[], extensible?: number) {
  const extra = extensible === undefined ? 0 : 10;
  const bytes = new Uint8Array(44 + extra + data.length);
  bytes.set(writeWav(pcm({ rate, channels: [] })).subarray(0, 36));
  const view = new DataView(bytes.buffer);
  view.setUint32(4, bytes.length - 8, true);
  view.setUint32(16, 16 + extra, true);
  view.setUint16(20, format, true);
  view.setUint16(22, channels, true);
  view.setUint16(34, bits, true);
  if (extensible !== undefined) view.setUint16(36 + 8, extensible, true);
  bytes.set([100, 97, 116, 97], 36 + extra);
  view.setUint32(40 + extra, data.length, true);
  bytes.set(data, 44 + extra);
  return bytes;
}

test("sound automation and effects agree with the Rust port fixture", async () => {
  const cases: Case[] = [];
  const add = (id: string, op: string, args: unknown, result: unknown) => cases.push({ id, op, args, result });
  add("byte cap", "MAX_BYTES", null, MAX_BYTES);
  for (const [id, p] of [
    ["stereo", stereo],
    ["empty", { rate: 8000, channels: [] }],
    ["clipped and uneven", { rate: 8000, channels: [[-2, 2, -1 / 65536, 0.5], [-1, 1]] }],
  ] as const) {
    const bytes = writeWav(pcm(p));
    add(id, "writeWav", p, Array.from(bytes));
    add(id, "readWav", Array.from(bytes), decode(bytes));
  }
  const oddChunk = Array.from(writeWav(pcm(mono)));
  oddChunk.splice(12, 0, 74, 85, 78, 75, 1, 0, 0, 0, 42, 0);
  for (const [id, bytes] of [
    ["empty bytes", new Uint8Array()],
    ["bad magic", new Uint8Array(60)],
    ["no data", writeWav(pcm(stereo)).map((v, i) => i === 36 ? 0 : v)],
    ["odd padded chunk", Uint8Array.from(oddChunk)],
    ["truncated data", writeWav(pcm(stereo)).subarray(0, 51)],
    ["8-bit", wavOf(1, 8, 1, 1000, [0, 128, 255])],
    ["24-bit extended stereo", wavOf(65534, 24, 2, 1000, [0, 0, 128, 255, 255, 127], 1)],
    ["32-bit", wavOf(1, 32, 1, 1000, [0, 0, 0, 128, 255, 255, 255, 127])],
    ["32-bit float", wavOf(3, 32, 1, 1000, [0, 0, 0xc0, 0x3f, 0, 0, 0xc0, 0x7f])],
    ["64-bit float", wavOf(3, 64, 1, 1000, [0, 0, 0, 0, 0, 0, 0xe0, 0xbf])],
    ["unsupported type", wavOf(7, 8, 1, 1000, [])],
    ["unsupported PCM bits", wavOf(1, 12, 1, 1000, [])],
    ["unsupported float bits", wavOf(3, 16, 1, 1000, [])],
    ["unusual channel count", wavOf(1, 8, 9, 1000, [])],
    ["unusual rate", wavOf(1, 8, 1, 999, [])],
    ["truncated extended format", wavOf(65534, 24, 2, 1000, [], 1).subarray(0, 44)],
  ] as const) add(id, "readWav", Array.from(bytes), decode(bytes));

  const automationCases: [string, typeof stereo, Input][] = [
    ["fade and pan", stereo, { volume, pan }],
    ["volume only", mono, { volume: [{ t: 0, v: 50 }, "עברית", null] }],
    ["pan only", stereo, { pan }],
    ["mono pan", mono, { pan }],
    ["no points", mono, {}],
    ["wrong types", mono, { volume: "עברית", pan: {} }],
    ["empty sound", { rate: 1000, channels: [[]] }, { volume }],
  ];
  for (const [id, p, input] of automationCases) {
    const calls: unknown[] = [];
    const result = automatePcm(automation(calls), pcm(p), input);
    add(id, "automatePcm", { pcm: p, input }, { value: "error" in result ? result : { ...result, pcm: samples(result.pcm) }, calls });
  }
  const effectCases: [string, typeof stereo, Input][] = [
    ["options and duplicates", stereo, { effects: ["limiter", "chorus", "limiter", "widen", 8], start: 0.0005, end: 10,
      gate_threshold: -45, deess_threshold: -30, limiter_ceiling: -6, chorus_mix: 0, chorus_rate: 0.8, chorus_depth: 4, width: 180 }],
    ["mono skip and stretch", mono, { effects: ["widen", "limiter"], start: 0.002, end: 0.004 }],
    ["single and wrong options", mono, { effects: "limiter", start: -1, end: "2", limiter_ceiling: "-3", width: null }],
    ["empty stretch", mono, { effects: ["limiter"], start: 2, end: 1 }],
    ["no effects", mono, {}],
    ["wrong effects type", mono, { effects: 4 }],
    ["unknown Hebrew and cap", mono, { effects: ["עברית", "boom", "bad", "four", "עברית"] }],
    ["empty sound", { rate: 1000, channels: [] }, { effects: "limiter" }],
  ];
  for (const [id, p, input] of effectCases) {
    const calls: unknown[] = [];
    const result = effectPcm(effects(calls), pcm(p), input);
    add(id, "effectPcm", { pcm: p, input }, { value: "error" in result ? result : { ...result, pcm: samples(result.pcm) }, calls });
  }

  const scratch = join(import.meta.dirname, "../../../.kesher-tmp");
  await mkdir(scratch, { recursive: true });
  const top = await mkdtemp(join(scratch, "sound-identity-"));
  try {
    for (const [op, toolsOf, paths] of [
      ["soundAutomateTool", soundAutomateTools, ["ui/mixer.js", "ui/automation.js"]],
      ["soundEffectTool", soundEffectTools, ["ui/effects.js"]],
    ] as const) {
      const auto = op === "soundAutomateTool";
      for (const [id, available] of [["inactive", []], ["partial", ["ui/mixer.js"]], ["active", paths]] as const) {
        const calls: string[][] = [];
        const tools = toolsOf({ fileOf: (id, rel) => {
          calls.push([id, rel]);
          return (available as readonly string[]).includes(rel) ? `plugin/${rel}` : undefined;
        } });
        add(id, `${op}s`, available, { tools: tools.map(({ risk, spec }) => ({ risk, spec })), calls });
      }
      const inputs: [string, Input, boolean?][] = [
        ["missing workspace", { file: "a.wav" }, false],
        ["empty", {}],
        ["wrong type", { file: ["עברית", null], effects: ["limiter", null, {}, ["עברית", 7], "extra"] }],
        ["line ending", { file: "a.wav\n" }],
        ["missing file", { file: "חסר.WAV" }],
        ["outside workspace", { file: "../a.wav" }],
        ["directory input", { file: "folder.wav" }],
        ["invalid WAV", { file: "x.wav" }],
        ["empty PCM", { file: "empty.wav" }],
        ["invalid operation", { file: "a.wav", pan, effects: ["עברית"] }],
        ["same target", { file: "a.wav", out: "a.wav", volume, effects: "limiter" }],
        ["existing target", { file: "a.wav", out: "exists.wav", volume, effects: ["limiter", "chorus", "limiter"] }],
        ["unsafe target", { file: "a.wav", out: "../outside.wav", volume, effects: "limiter" }],
        ["default target", { file: "a.wav", out: {}, volume, effects: ["limiter", "chorus", "limiter"] }],
        ["normalized default target", { file: "./sub/../a.wav", volume, effects: "limiter" }],
        ["dotfile default target", { file: ".wav", volume, effects: "limiter" }],
        ["custom Hebrew target", { file: "a.wav", out: "חדש/שלום.WAV", volume: volume.slice(0, 1), effects: "limiter" }],
        ["pan or widen", { file: auto ? "b.WAV" : "a.wav", pan, effects: "widen" }],
        ["both curves or stretch", { file: "b.WAV", volume, pan, effects: ["widen", "limiter"], start: 0.001 }],
      ];
      for (const [index, [id, input, workspace = true]] of inputs.entries()) {
        const dir = join(top, `${op}-${index}`);
        await mkdir(join(dir, "folder.wav"), { recursive: true });
        const files = {
          "a.wav": writeWav(pcm(mono)), "b.WAV": writeWav(pcm(stereo)), ".wav": writeWav(pcm(mono)),
          "x.wav": new Uint8Array(60), "empty.wav": writeWav(pcm({ rate: 1000, channels: [[]] })),
          "exists.wav": new Uint8Array([42]),
        };
        for (const [name, bytes] of Object.entries(files)) await writeFile(join(dir, name), bytes);
        const calls: unknown[] = [];
        const tool = auto
          ? soundAutomateTool({ load: async () => { calls.push(["load"]); return automation(calls); } })
          : soundEffectTool({ load: async () => { calls.push(["load"]); return effects(calls); } });
        const ctx = (workspace ? { workspace: dir } : {}) as never;
        const { output } = await tool.run(input, ctx);
        for (const [name, bytes] of Object.entries(files)) assert.deepEqual(new Uint8Array(await readFile(join(dir, name))), bytes);
        const target = / Saved as (.+\.wav)\.(?: Note:|$)/iu.exec(String(output))?.[1];
        const written = target ? Array.from(await readFile(join(dir, target))) : null;
        add(id, op, { input, workspace }, { preview: await tool.preview!(input, ctx), output, written, calls });
      }
    }
  } finally {
    await rm(top, { recursive: true, force: true });
  }
  if (process.env.KESHER_GOLDEN_WRITE === "1") writeGolden("sound_automate_tool", cases);
  assert.deepEqual(readGolden("sound_automate_tool").map((c: unknown) => JSON.stringify(c)), cases.map((c) => JSON.stringify(c)));
});
