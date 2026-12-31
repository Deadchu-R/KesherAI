import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, relative, sep } from "node:path";
import { readGolden, writeGolden } from "../../../tools/identity/golden.mjs";
import { slug } from "./training.js";
import { KIND_SPECS, LOG_LINES, TrainingRunner, supportFor, type Hardware, type RunKindId, type RunRequest, type TrainRunner } from "./training-runner.js";

/** A made-up run of the runner: a request, the computer, and what the (fake) trainer does. */
interface Scenario {
  req: RunRequest;
  hw: { vramGb: number; gameRunning: boolean; engines?: Partial<Record<RunKindId, boolean>> };
  /** Null: no trainer for the kind. `make`: where the result file is, or "throw" / "stop". */
  runner: null | { make: "inside" | "outside" | "badext" | "throw" | "stop"; ext?: string; lines?: number; long?: boolean };
  /** Files already in the category folder. */
  existing?: string[];
}

const ok: Scenario["hw"] = { vramGb: 24, gameRunning: false, engines: {} };
const image = (over: Partial<RunRequest> = {}): RunRequest => ({ kind: "image-lora", name: "My Model", dataset: "ds/a.txt", ...over });
const inside = (ext = ".safetensors", lines = 0): Scenario["runner"] => ({ make: "inside", ext, lines });

const SCENARIOS: Scenario[] = [
  { req: image({ dryRun: true }), hw: ok, runner: inside() },
  { req: image({ dryRun: true }), hw: { vramGb: 6, gameRunning: true, engines: {} }, runner: null },
  { req: image({ dryRun: true, name: "    " }), hw: ok, runner: inside() },
  { req: image({ dryRun: true, name: "שלום" }), hw: ok, runner: inside() },
  { req: image({ dryRun: true, dataset: "ds/none.txt" }), hw: ok, runner: inside() },
  { req: image({ dryRun: true, dataset: "ds/../outside.txt" }), hw: ok, runner: inside() },
  { req: image({ dryRun: true, kind: "chat-lora", name: "--A  b__C--" + "x".repeat(60) }), hw: ok, runner: inside(".gguf") },
  { req: image({ dryRun: true, kind: "music-lora" }), hw: { vramGb: 12, gameRunning: false, engines: { "music-lora": false } }, runner: inside() },
  { req: image({ kind: "constructor" }), hw: ok, runner: inside() },
  { req: image({ kind: "__proto__" }), hw: ok, runner: inside() },
  { req: image({ kind: "" }), hw: ok, runner: inside() },
  { req: image({ name: " " }), hw: ok, runner: inside() },
  { req: image({ name: " ", dataset: "ds/none.txt" }), hw: ok, runner: inside() },
  { req: image(), hw: { vramGb: 4, gameRunning: true, engines: {} }, runner: null },
  { req: image(), hw: ok, runner: inside() },
  { req: image({ steps: 5 }), hw: ok, runner: inside() },
  { req: image({ steps: 25000 }), hw: ok, runner: inside() },
  { req: image({ steps: 12.5 }), hw: ok, runner: inside() },
  { req: image({ steps: 600.4 }), hw: ok, runner: inside() },
  { req: image(), hw: ok, runner: inside(".safetensors", 45) },
  { req: image(), hw: ok, runner: { make: "inside", ext: ".safetensors", lines: 3, long: true } },
  { req: image(), hw: ok, runner: inside(".SafeTensors") },
  { req: image({ kind: "embeddings" }), hw: ok, runner: inside(".gguf") },
  { req: image({ kind: "embeddings" }), hw: ok, runner: inside(".safetensors") },
  { req: image({ kind: "chat-lora" }), hw: ok, runner: inside(".safetensors") },
  { req: image(), hw: ok, runner: inside(), existing: ["my-model.safetensors", "my-model-2.safetensors"] },
  { req: image(), hw: ok, runner: { make: "outside", ext: ".safetensors" } },
  { req: image(), hw: ok, runner: { make: "badext" } },
  { req: image(), hw: ok, runner: { make: "throw", lines: 2 } },
  { req: image(), hw: ok, runner: { make: "stop", lines: 1 } },
];

/** Runs one scenario for real on a scratch folder, with a trainer that only writes a file. */
async function run(s: Scenario): Promise<unknown> {
  const tmp = mkdtempSync(join(tmpdir(), "kesher-id-"));
  try {
    for (const d of ["ds", "work", "out/images", "out/chat", "out/knowledge", "out/audio"]) mkdirSync(join(tmp, d), { recursive: true });
    writeFileSync(join(tmp, "ds", "a.txt"), "x");
    writeFileSync(join(tmp, "outside.txt"), "x");
    const rel = (p: string) => relative(tmp, p).split(sep).join("/");
    const seen: { dataset?: string; steps?: number; name?: string } = {};
    const made: { tr?: TrainingRunner } = {};
    const runners: Partial<Record<RunKindId, TrainRunner>> = {};
    const spec = Object.hasOwn(KIND_SPECS, s.req.kind) ? KIND_SPECS[s.req.kind as RunKindId] : undefined;
    const r = s.runner;
    if (r && spec) {
      runners[spec.id] = {
        async run(ctx) {
          Object.assign(seen, { dataset: rel(ctx.dataset), steps: ctx.steps, name: ctx.name });
          for (let i = 0; i < (r.lines ?? 0); i++) ctx.log(r.long && i === (r.lines ?? 0) - 1 ? "ab".repeat(200) : `line ${i}`);
          if (r.make === "throw") throw new Error("boom");
          if (r.make === "stop") {
            made.tr?.stop();
            throw new Error("stopped by user");
          }
          const file = r.make === "outside" ? join(tmp, "outside-made.safetensors") : join(ctx.workDir, `made${r.make === "badext" ? ".txt" : (r.ext ?? ".safetensors")}`);
          writeFileSync(file, "x");
          return file;
        },
      };
    }
    for (const f of s.existing ?? []) writeFileSync(join(tmp, "out/images", f), "x");
    const hw: Hardware = { vramGb: s.hw.vramGb, gameRunning: s.hw.gameRunning, engines: s.hw.engines ?? {} };
    const tr = (made.tr = new TrainingRunner({ hardware: async () => hw, categoryDir: (c) => join(tmp, "out", c), datasetRoot: () => join(tmp, "ds"), workRoot: () => join(tmp, "work"), runners }));
    const req = { ...s.req, dataset: join(tmp, s.req.dataset) };
    let got;
    try {
      got = await tr.start(req);
    } catch (e) {
      return { error: (e as Error).message };
    }
    if ("support" in got) return { plan: { ...got, destination: rel(got.destination) } };
    for (let i = 0; i < 500 && tr.list()[0]!.status === "running"; i++) await new Promise((res) => setTimeout(res, 5));
    const j = tr.list()[0]!;
    return { job: { kind: j.kind, name: j.name, category: j.category, status: j.status, file: j.file, message: j.message, log: j.log }, seen };
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
}

async function build(): Promise<unknown[]> {
  const cases: unknown[] = [];
  cases.push({ fn: "specs", in: null, out: KIND_SPECS });
  cases.push({ fn: "logLines", in: null, out: LOG_LINES });
  const hws: Hardware[] = [
    { vramGb: 24, gameRunning: false, engines: { "image-lora": true, "chat-lora": true, embeddings: true, "music-lora": true } },
    { vramGb: 0, gameRunning: false, engines: {} },
    { vramGb: 8, gameRunning: true, engines: { "image-lora": true, "chat-lora": false } },
    { vramGb: 7.9, gameRunning: false, engines: { embeddings: true } },
    { vramGb: 6, gameRunning: false, engines: { embeddings: true } },
    { vramGb: 12, gameRunning: true, engines: {} },
  ];
  for (const kind of Object.keys(KIND_SPECS) as RunKindId[]) for (const hw of hws) cases.push({ fn: "support", in: { kind, hw }, out: supportFor(KIND_SPECS[kind], hw) });
  for (const text of ["My Model", "", "   ", "שלום", "שלום world 2", "--a--", "a_b c", "İstanbul", "KKelvin", "x".repeat(50), "ab-".repeat(20), "a" + "-".repeat(39) + "b", "A".repeat(39) + "!b"]) cases.push({ fn: "slug", in: text, out: slug(text) });
  const catalogHw: Hardware = { vramGb: 8, gameRunning: false, engines: { "chat-lora": false } };
  const have = ["image-lora", "chat-lora", "music-lora"];
  const tr = new TrainingRunner({
    hardware: async () => catalogHw,
    categoryDir: (c) => `/cat/${c}`,
    datasetRoot: () => "/ds",
    workRoot: () => "/work",
    runners: Object.fromEntries(have.map((k) => [k, { run: async () => "" }])),
  });
  cases.push({ fn: "catalog", in: { vramGb: 8, gameRunning: false, engines: { "chat-lora": false }, trainers: have }, out: await tr.catalog() });
  for (const s of SCENARIOS) cases.push({ fn: "run", in: s, out: await run(s) });
  return cases;
}

test("training runner: Rust golden cases", async () => {
  const cases = await build();
  if (process.env.KESHER_GOLDEN_WRITE === "1") writeGolden("training_runner", cases);
  const want = readGolden("training_runner");
  assert.equal(want.length, cases.length);
  cases.forEach((c, i) => assert.equal(JSON.stringify(want[i]), JSON.stringify(c), `case ${i}`));
});
