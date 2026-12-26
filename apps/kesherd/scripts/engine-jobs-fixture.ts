/**
 * Golden fixture of model-jobs.ts, fit.ts and starter-models.ts for tests/engine_jobs.rs (K136). Made up.
 * Run: `node --conditions=source --import tsx apps/kesherd/scripts/engine-jobs-fixture.ts`
 */
import { estimateRunFit } from "../../../packages/downloads/src/fit.js";
import { buildModelJobs, chatSuggestion, setupAllPlan, type ModelJobFacts } from "../../../packages/core/src/model-jobs.js";
import { pickStarterModels } from "../../../packages/core/src/starter-models.js";
import { RECOMMENDED_MODELS, ROUTER_MODEL } from "../../../packages/shared/src/index.js";
import { writeGolden } from "../../../tools/identity/golden.mjs";

const GB = 1024 ** 3;
const cases: unknown[] = [];
const add = (fn: string, input: unknown, out: unknown) => cases.push({ fn, in: input, out: out ?? null });
const catalog = RECOMMENDED_MODELS.map((m) => ({ id: m.id, name: m.name, sizeGb: m.sizeGb, memoryGb: m.memoryGb, goodForCode: m.goodForCode }));
const router = { name: ROUTER_MODEL.name, sizeGb: ROUTER_MODEL.sizeGb, memoryGb: ROUTER_MODEL.memoryGb };
/** A made-up image pick, the same on both sides (imagePickFor stays in TypeScript). */
const pickImage = (vramGb: number) => (vramGb >= 12 ? { name: "Big picture model", sizeGb: 12.5 } : vramGb >= 6 ? { name: "Middle picture model", sizeGb: 6.04 } : { name: "Small picture model", sizeGb: 2.6 });

const budgets = [undefined, { vram: 0, ram: 8 * GB, unified: false }, { vram: 6 * GB, ram: 16 * GB, unified: false }, { vram: 12 * GB, ram: 32 * GB, unified: false }, { vram: 24 * GB, ram: 64 * GB, unified: false }, { vram: 24 * GB, ram: 32 * GB, unified: true }, { vram: 1 * GB, ram: 4 * GB, unified: false }];

for (const budget of budgets) for (const kind of ["llm", "diffusion", "audio"] as const) for (const gb of [0, 0.3, 1.3, 2.5, 4.9, 9.5, 14, 30, 70]) {
  if (!budget) continue;
  const r = estimateRunFit(gb * GB, budget, { kind });
  add("fit", { bytes: gb * GB, budget, kind }, [r.fit, r.gpuShare]);
}
for (const budget of budgets) for (const hebrew of [false, true]) for (const roles of [[], ["developer"], ["writer"], ["gamedev", "student"]]) {
  if (!budget) continue;
  add("starter", { budget, hebrew, roles, models: catalog }, pickStarterModels(RECOMMENDED_MODELS, budget, { roles, hebrew }).map((p) => [p.id, p.fit, p.gpuShare, p.why]));
}

const file = (name: string, gb: number) => ({ path: `D:\\Models\\${name}`, name, size: gb * GB });
const chatFiles = [file("Qwen3-8B-Q4_K_M.gguf", 5), file("mmproj-big.gguf", 4), file("tiny.gguf", 1), file("Llama 70B Q4.gguf", 40), file("Gemma-12B.GGUF", 7.5)];
const base = (over: Record<string, unknown>): ModelJobFacts => ({
  active: {}, hebrew: false, local: true, chatFiles: [], engineBusy: false, engineInstalled: true,
  image: { fileMissing: false, busy: false },
  video: { ready: false, busy: false, sizeGb: 9.5, name: "Video model" },
  stt: { ready: false, busy: false, possible: true, label: "Whisper small", sizeGb: 0.5 },
  tts: { ready: false, busy: false, sizeGb: 0.33 },
  embedding: { ready: false, busy: false, name: "Embed", sizeGb: 0.6 },
  translator: "main", vision: "auto", ...over,
}) as ModelJobFacts;

const variants: Array<Record<string, unknown>> = [
  {},
  { active: { chat: "llamacpp/Qwen3-8B-Q4_K_M" }, chatFiles },
  { active: { chat: "llamacpp/gone-model" }, chatFiles },
  { active: { chat: "llamacpp/gone-model" }, chatFiles, engineBusy: true },
  { active: { chat: "cloud/x", image: "flux.safetensors", video: "wan.gguf", embedding: "D:/m/bge.gguf", music: "m.safetensors", "3d": "t.glb" }, image: { fileMissing: true, busy: false }, hebrew: true },
  { image: { fileMissing: false, busy: true }, video: { ready: true, busy: false, model: "LTX", sizeGb: 9.5, name: "Video model" }, stt: { ready: true, busy: false, model: "small", possible: true, label: "W", sizeGb: 0.5 }, tts: { ready: true, busy: false, sizeGb: 0.33 }, routerFile: "C:/m/router-Q4.gguf" },
  { hebrew: true, local: false, engineInstalled: false, translator: "C:/m/translator.gguf", speechUnused: { zonos: ["zonos-v1.gguf"], otherStt: ["whisper-x.bin"] }, hebrewTts: { engine: "system", installed: false, busy: false, sizeGb: 2.1 } },
  { hebrewTts: { engine: "f5", installed: true, busy: false, model: "C:/m/f5-he.pt", sizeGb: 0 }, embedding: { ready: false, busy: false, name: "Embed", sizeGb: 0.6, onComputer: "C:/m/bge-small.gguf" } },
  { hebrewTts: { engine: "f5", installed: false, busy: true, sizeGb: 0 }, stt: { ready: false, busy: false, possible: false, label: "W", sizeGb: 0.5 } },
  { visionState: { found: "Qwen2.5-VL-7B", busy: false, offer: { name: "Qwen VL", sizeGb: 6, installId: "vision-qwen" }, withoutProjector: [] } },
  { visionState: { busy: false, offer: { name: "Qwen VL", sizeGb: 6, installId: "vision-qwen" }, withoutProjector: ["UI-TARS-7B.gguf"] } },
  { visionState: { busy: true, offer: { name: "Qwen VL", sizeGb: 6, installId: "vision-qwen" }, withoutProjector: [] }, embedding: { ready: false, busy: true, name: "Embed", sizeGb: 0.6 } },
];
for (const budget of budgets) for (const v of variants) {
  const facts = base({ ...v, ...(budget ? { budget } : {}) });
  const jobs = buildModelJobs(facts, pickImage);
  add("jobs", { facts, models: catalog, router }, [jobs, setupAllPlan(jobs)]);
  add("chat", { facts, models: catalog }, chatSuggestion(facts) ?? null);
}
writeGolden("engine-jobs", cases);
