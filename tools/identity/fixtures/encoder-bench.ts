/** Golden cases for encoder_bench.rs (MD4.2): encoder-bench.ts. Made-up data only. */
import { benchLines, benchRow, benchSource, cpuPercent } from "../../../packages/core/src/encoder-bench.js";
import { writeGolden } from "../golden.mjs";

const cases: unknown[] = [];
const add = (fn: string, input: unknown, out: unknown) => cases.push({ fn, in: input, out: out ?? null });

const t = (user: number, nice: number, sys: number, idle: number, irq: number) => ({ user, nice, sys, idle, irq });
const a = t(100, 0, 50, 1000, 1);
for (const [before, after] of [[[], []], [[a], []], [[a], [a]], [[a], [t(200, 5, 70, 1500, 4)]], [[a, a], [t(1100, 0, 50, 1000, 1), t(100, 0, 50, 2000, 1)]], [[a], [t(101, 0, 50, 1199, 1)]], [[t(9, 9, 9, 9, 9)], [a]], [[a], [t(100, 0, 50, 1100, 1)]]]) add("cpu", { before, after }, cpuPercent(before!, after!));

for (const s of [10, 0, 2.5, 1e21]) add("source", s, benchSource(s));

const rows = [];
for (const [clip, ms, cpu] of [[10, 2100, 9], [10, 0, 0], [10, 50, 100], [10, 149, 3], [5, 3333, 41], [10, 250, 7], [1.5, 7, 12], [10, -100, 1]] as const) {
  const row = benchRow("h264_made_up", clip, ms, cpu);
  rows.push(row);
  add("row", { clip, ms, cpu }, row);
}
const all = [...rows, { encoder: "h264_nvenc", error: "no such device" }, { encoder: "libx264", error: "" }];
for (const clip of [10, 2.5]) add("lines", { rows: all, clip }, benchLines(all, clip, (id) => (id === "h264_nvenc" ? "NVIDIA (NVENC)" : id)));

writeGolden("encoder-bench", cases);
