/** Golden fixtures of gpus.ts and gpu-watch.ts for kesher-core's tests/engine_gpus.rs (K127). Made-up cards. */
import { GpuReader, parsePmon, parseTypeperfGpu } from "../../../packages/core/src/gpu-watch.js";
import { planGpus } from "../../../packages/core/src/gpus.js";
import { writeGolden } from "../golden.mjs";

const cases: unknown[] = [];
const add = (fn: string, input: unknown, out: unknown) => cases.push({ fn, in: input, out: out ?? null });
const G = 1024 ** 3;
const a = { index: 1, name: "NVIDIA GeForce RTX 3090", vramTotal: 24 * G, vramFree: 23 * G };
const b = { index: 0, name: "NVIDIA GeForce RTX 4070", vramTotal: 12 * G, vramFree: 11 * G };
for (const gpus of [[], [a], [a, b]]) for (const mode of ["auto", "fastest", "all"] as const) for (const modelBytes of [0, 5 * G, 30 * G]) for (const extra of [{}, { use: [1] }, { main: 1 }, { split: [1, 2] }, { split: [0, 2] }]) {
  add("planGpus", { gpus, mode, modelBytes, ...extra }, planGpus(gpus, { mode, ...extra }, modelBytes));
}

const pmon = "# gpu        pid  type    sm   mem   enc   dec     fb    command\n# Idx          #   C/G     %     %     %     %     MB    name\n    0       1234     G    45    12     -     -    800    game.exe\r\n    0       4321   C+G     -     -     -     -      -    Some App.exe\n    0          -     -     -     -     -     -      -    -\n    0        999     C    10     1     -     -    300    llama-server\n";
for (const out of [pmon, "", "junk\n1 2 3", "# gpu pid command\n0 7 a b"]) add("parsePmon", { out }, parsePmon(out));
const head = ['"(PDH-CSV 4.0)"', '"\\\\PC\\GPU Process Memory(pid_10_luid_1)\\Dedicated Usage"', '"\\\\PC\\GPU Engine(pid_10_engtype_3D)\\Utilization Percentage"', '"\\\\PC\\GPU Engine(pid_11_engtype_3D)\\Utilization Percentage"', '"\\\\PC\\GPU Process Memory(pid_12_x)\\Dedicated Usage"'].join(",");
const csv = `${head}\r\n"t1","1","1","1","1"\r\n"t2","2097152","33.5"," ","1048576"\r\n`;
for (const out of [csv, head, "junk"]) add("parseTypeperfGpu", { out, own: [12] }, parseTypeperfGpu(out, new Map([[10, "game"]]), new Set([12])));

// The reader on a fake nvidia-smi: what each look answers, or ENOENT / a failure.
const apps = "1234, C:\\Games\\Big.exe, 900\n55, /usr/bin/a,b, 100\nx, y, 1\n77, own.exe, 50";
for (const script of [
  { pmon },
  { pmon: "!fail", apps, total: "64\n" },
  { pmon: "!missing" },
  { pmon: "!fail", apps: "!missing" },
]) {
  const reader = new GpuReader({
    smi: async (args) => {
      const got = args[0] === "pmon" ? script.pmon : args[0]!.startsWith("--query-compute") ? script.apps : script.total;
      if (got === undefined || got.startsWith("!")) throw Object.assign(new Error("x"), got === "!missing" ? { code: "ENOENT" } : {});
      return got;
    },
    ownPids: () => [77, 999],
    names: () => new Map([[1234, "named"]]),
    now: () => 0,
  });
  add("read", script, await reader.read());
}
writeGolden("engine-gpus", cases);
