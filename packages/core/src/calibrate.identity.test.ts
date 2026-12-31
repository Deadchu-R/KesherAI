import { test } from "node:test";
import assert from "node:assert/strict";
// @ts-expect-error: a plain .mjs helper without types
import { readGolden, writeGolden } from "../../../tools/identity/golden.mjs";
import { advise, parseBench, type CalRow } from "./calibrate.js";
import { pickCodeModel, type CandidateModel, type Fit } from "./code-model.js";
import { flowRunKind } from "./local-runs.js";

/** One llama-bench row (made-up numbers). */
const b = (type_k: string, n_depth: unknown, avg_ts: unknown, kind: "read" | "write") => ({ type_k, n_depth, ...(kind === "read" ? { n_prompt: 512, n_gen: 0 } : { n_prompt: 0, n_gen: 128 }), avg_ts });

const benches: string[] = [
  "",
  "no rows here",
  "[",
  "] [",
  "[not json]",
  "[]",
  JSON.stringify([b("f16", 0, 1234.5, "read"), b("f16", 0, 45.25, "write"), b("q8_0", 0, 1100.4, "read"), b("q8_0", 0, 44.04, "write")]),
  `llama-bench: done\n${JSON.stringify([b("q8_0", 16000, 800, "write"), b("f16", 16000, 40.05, "write"), b("f16", 16000, 900.5, "read"), b("q8_0", 0, 1, "read")])}\nbye ]`,
  JSON.stringify([b("q4_0", 0, 10, "write"), b("f16", 0, "12", "write"), b("f16", 0, null, "write"), b("", 0, 3, "read"), {}, 5, "x"]),
  JSON.stringify([{ type_k: "f16", avg_ts: 7.77 }, { type_k: "f16", n_gen: 0, n_prompt: 0, avg_ts: 7 }, { type_k: "q8_0", n_gen: "3", avg_ts: 0.05 }]),
  JSON.stringify([{ type_k: "f16", n_depth: "48000", n_prompt: 1, avg_ts: 2.5 }, { type_k: "f16", n_depth: null, n_prompt: 1, avg_ts: 3.5 }, { type_k: "f16", n_depth: true, n_gen: 1, avg_ts: -2.5 }, { type_k: "f16", n_depth: " 7 ", n_gen: 1, avg_ts: 0.04 }]),
  JSON.stringify([b("f16", 8000, 5, "write"), b("f16", 8000, 6, "write"), b("f16", 8000, 100, "read"), b("f16", 8000, 101, "read")]),
  JSON.stringify([b("q8_0", 32000, 1, "write"), b("f16", 16000, 1, "write"), b("q8_0", 0, 1, "write"), b("f16", 32000, 1, "write")]),
  JSON.stringify([{ type_k: "f16", n_depth: 0, n_prompt: 5, n_gen: 5, avg_ts: 9.99 }]),
];

const row = (kv: string, depth: number, write?: number, read?: number): CalRow => {
  const r: CalRow = { kv: kv as CalRow["kv"], depth };
  if (read !== undefined) r.read = read;
  if (write !== undefined) r.write = write;
  return r;
};

const advices: CalRow[][] = [
  [],
  [row("f16", 0, 50), row("q8_0", 0, 40)],
  [row("f16", 0, 44), row("q8_0", 0, 40)],
  [row("f16", 0, 40), row("q8_0", 0, 40)],
  [row("f16", 0, 30), row("q8_0", 0, 40)],
  [row("f16", 0, 44), row("q8_0", 0, 40), row("f16", 16000, 20), row("q8_0", 16000, 30)],
  [row("f16", 0, 60), row("q8_0", 0, 40), row("f16", 48000), row("q8_0", 48000, 10)],
  [row("f16", 0, 60), row("q8_0", 0, 40), row("f16", 48000, 0), row("q8_0", 48000, 10)],
  [row("f16", 500, 44), row("q8_0", 500, 40)],
  [row("f16", 1500, 45), row("q8_0", 1500, 40)],
  [row("f16", 1000, 40.4, 900), row("q8_0", 1000, 40, 800), row("q4_0", 1000, 99)],
  [row("q8_0", 0, 40)],
  [row("f16", 0, 40)],
  [row("q4_0", 0, 40), row("q4_0", 0, 50)],
  [row("f16", 100000, 80), row("q8_0", 100000, 40)],
];

const m = (id: string, name: string, extra: Partial<CandidateModel> = {}): CandidateModel => ({ id, name, category: "chat", location: "local", ...extra });

const picks: Array<{ models: CandidateModel[]; fits?: Record<string, Fit> }> = [
  { models: [] },
  { models: [m("a", "Some model")] },
  { models: [m("a", "Some model"), m("b", "My Coder 3B")] },
  { models: [m("q", "Qwen3-Coder-30B-A3B-Instruct"), m("g", "gpt-oss-120b")] },
  { models: [m("q", "Qwen3-Coder-30B-A3B-Instruct"), m("g", "GPT OSS 120B")], fits: { q: "slow" } },
  { models: [m("q", "Qwen3-Coder-30B-A3B"), m("d", "Devstral Small 24B")], fits: { q: "too-big", d: "ok" } },
  { models: [m("q", "Qwen3 Coder 480B", { location: "cloud" }), m("d", "devstral")] },
  { models: [m("q", "Qwen3 Coder 480B", { category: "image" })] },
  { models: [m("s", "devstral", { location: "server" }), m("l", "devstral")] },
  { models: [m("l", "devstral"), m("s", "devstral", { location: "server" })] },
  { models: [m("a", "Qwen3 8B", { details: { contextLength: 8000 } }), m("b", "Qwen3 8B", { details: { context_length: "32000" } })] },
  { models: [m("a", "Qwen3 8B", { details: { contextLength: "x" } }), m("b", "Qwen3 8B", { details: { contextLength: 0, context_length: 4 } })] },
  { models: [m("x", "Qwen3.6-27B"), m("y", "Qwen3.8 27B coder"), m("z", "GLM-4.7-Air"), m("w", "GLM 4.7 Flash")] },
  { models: [m("x", "QWEN2.5-CODER-32B"), m("y", "Qwen3-32B"), m("z", "Llama-3.3-70B"), m("w", "Qwen3-14B"), m("v", "Qwen2.5 Coder 14B")] },
  { models: [m("x", "Qwen2.5-Coder-7B"), m("y", "gpt-oss-20b")] },
  { models: [m("x", "מודל קוד עברי"), m("y", "מודל coder")] },
  { models: [m("a", "devstral"), m("b", "devstral")] },
  { models: [m("a", "Some model"), m("b", "Other")], fits: { a: "good", b: "slow" } },
  { models: [m("a", "Some model")], fits: { a: "too-big" } },
  { models: [m("a", "Qwen3-Coder-480B")], fits: { a: "too-big" } },
];

const flows: Array<string | null> = ["music-ace-step-15-xl", "sfx-stable-audio-3-small", "sound-x", "audio-y", "video-wan22-ti2v", "3d-trellis2", "styled-frame", null, "", "MUSIC-Upper", "Video-Up", "3D-Up", "musicx", "my-music-1", " video-a", "מוזיקה-1"];

/** The cases: made-up data, built by calling the TypeScript. */
function cases(): unknown[] {
  const out: unknown[] = [];
  for (const json of benches) out.push({ fn: "parseBench", in: { json }, out: parseBench(json) });
  for (const rows of advices) out.push({ fn: "advise", in: { rows }, out: advise(rows) });
  for (const p of picks) {
    const fits = p.fits ?? {};
    const got = pickCodeModel(p.models, (x) => fits[x.id]);
    out.push({ fn: "pickCodeModel", in: { models: p.models, fits }, out: got ?? null });
  }
  for (const id of flows) out.push({ fn: "flowRunKind", in: { id }, out: flowRunKind(id ?? undefined) });
  return out;
}

test("calibrate: the cases the Rust port reads are what the TypeScript gives", () => {
  const made = cases();
  if (process.env.KESHER_GOLDEN_WRITE === "1") writeGolden("calibrate", made);
  const read = readGolden("calibrate") as unknown[];
  assert.equal(read.length, made.length);
  made.forEach((c, i) => assert.equal(JSON.stringify(read[i]), JSON.stringify(c), `case ${i}`));
});
