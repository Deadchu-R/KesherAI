/** Golden fixtures of llamacpp.ts's argument and log functions for tests/engine_llama.rs (K124, K125). Made up. */
import { LlamaEngine as L } from "../../../packages/core/src/llamacpp.js";
import { withModelArgs } from "../../../packages/shared/src/index.js";
import { loadAllowed, refusalText } from "../../../packages/core/src/load-rules.js";
import { writeGolden } from "../golden.mjs";

const cases: unknown[] = [];
const add = (fn: string, input: unknown, out: unknown) => cases.push({ fn, in: input, out: out ?? null });

const lists = [
  [], ["-ngl", "99"], ["-ngl", "20"], ["--jinja", "-np", "4"], ["--parallel", "2", "-c", "8192"], ["-c", "8192", "-np", "3", "-kvu"], ["-c", "x"], ["--ctx-size", "0"], ["-np", "0"], ["-np"],
  ["-fitt", "512"], ["--fit-target", "1", "-np", "2"], ["--cache-type-k", "f16"], ["-ctv", "f16"], ["--temp", "0.9"], ["--temperature", "1", "--top-p", "0.5"], ["--grammar", "g"], ["-cms", "5", "-x"], ["--checkpoint-min-step", "9"],
  ["--spec-type", "x"], ["-md", "d.gguf"], ["--cache-ram", "1"], ["--no-cache-idle-slots"], ["--cache-reuse", "1"], ["--no-kv-unified"],
];
const versions = [undefined, "b100", "b5000", "b6730", "b7400", "b9000", "b12001", "v1"];
for (const args of lists) {
  add("args", { args }, [L.slotFromArgs(args) ?? null, L.slotsIn(args), L.fitArgs(args), L.specHints(args).temp ?? null, L.specHints(args).strictJson]);
  for (const version of versions) add("build", { args, version, model: "Qwen3.6-27B.gguf" }, [L.gpuArgs(args, version), L.hybridArgs("/m/Qwen3.6-27B.gguf", args, version), L.kindSlotArgs(args, Number(version?.slice(1)) || 0, true), L.fits(version)]);
  for (const parallel of [1, 3]) for (const fits of [true, false]) add("server", { args, parallel, fits }, L.serverArgs(args, true, parallel, fits, 2048, "q8_0"));
  for (const model of ["Qwen3.8-27B.gguf", "qwen3.5-9b", "Qwen3-Coder-30B", "Qwen3-Next-80B", "llama.gguf"]) add("sampling", { model, args }, L.samplingArgs(`/m/${model}`, args));
}
for (const args of [[], ["--cache-ram", "1"], ["--spec-type", "x"], ["--no-cache-idle-slots"], ["--cache-reuse", "1"]]) for (const version of ["b5000", "b7000", "b9000", "b12500"]) {
  for (const o of [{ ramGiB: 64 }, { ramGiB: 16, vision: true }, { ramGiB: 64, ramCache: false, lookup: false }, { ramGiB: 64, draftModel: "/m/small.gguf" }, { ramGiB: 64, draftModel: "/m/small.gguf", temp: 1, kindSlots: true }, { ramGiB: 8, strictJson: true, temp: 0.2 }]) {
    const r = L.speedArgs(args, version, o);
    add("speed", { args, version, ...o }, [r.args, r.features]);
  }
}
for (const line of ["new slot n_ctx_slot = 49152", "new slot, n_ctx = 4096", "new slot n_ctx = 12", "llama_context: n_ctx_seq   = 2048", "n_ctx_seq (100) < n_ctx_train", "n_ctx_slot = x", "prompt processing done, 1234.56 tokens per second", "prompt eval time = 10 ms / 5 tokens ( 2 ms per token, 512.04 tokens per second)", "Prompt Eval Time = 3. tokens per second", "eval time = 1 tokens per second", ""]) {
  const s = L.slotFromLog(line);
  add("log", { line }, [s ? [s.tokens, s.slot] : null, L.promptSpeed(line) ?? null]);
}
for (const engine of lists) for (const model of [[], ["-c", "4096", "--temp", "1"], ["-ngl", "3"], ["--jinja"], ["-fa", "on", "-kvu"], ["--mine", "-np", "2"]]) add("modelArgs", { engine, model }, withModelArgs(engine, model));
for (const bytes of [0, 2 * 1024 ** 3, 17.4 * 1024 ** 3, 60e9]) add("timeout", { bytes }, L.loadTimeout(bytes));
for (const userArgs of [[], ["-c", "8192"], ["-c", "200000"], ["-ctk", "f16"], ["-fa", "1"]]) for (const [budgetGb, weightsGb] of [[24, 17], [24, 10], [22, 18], [48, 17], [0, 17]]) for (const parallel of [1, 3]) for (const fits of [true, false]) {
  const input = { userArgs, budgetGb: budgetGb!, weightsGb: weightsGb!, parallel, fits };
  const r = L.kvAutoChoice(input);
  add("kvAuto", input, r.kvType ? [r.extraArgs, r.why] : null);
}
for (const kind of ["chosen", "chat", "request", "startup", "settings", "update", "calibration", "setup", "benchmark", "helper"] as const) for (const byUser of [false, true]) for (const hour of [3, 8, 22, 23]) for (const gameRunning of [false, true]) {
  const v = loadAllowed({ kind, byUser }, new Date(2026, 0, 1, hour), { noDayLoads: true, gameRunning });
  add("load", { kind, byUser, hour, gameRunning }, v.ok ? null : refusalText("m.gguf", { kind }, v.why));
}
// status(): an engine with its private state set, never started.
const states: Array<Record<string, unknown>> = [
  {}, { installed: true, version: "b9000", modelPath: "/m/a.gguf", process: "running", loadedFor: { kind: "chat" }, job: { phase: "loading", message: "Loading a…" } },
  { installed: true, process: "exited", modelPath: "/m/a.gguf", promptTps: 12.5, slotTokens: 4096, runningParallel: 2, parallel: 3 },
  { process: "running", argSlotTokens: 2048, gpus: "two cards", kvAutoWhy: "why", mtpDraft: 0, lookup: false, ramCache: false, kindSlots: true },
  { version: "", process: "running", slotTokens: 0, argSlotTokens: 9, loadedFor: { kind: "chat" }, lines: 75, lastRefusal: { at: 5, text: "not now" } },
];
for (const state of states) {
  const binaryPath = state.installed ? process.execPath : "/nowhere/llama-server";
  const e = new L({ dir: "/e", binaryPath, port: 1, args: [], ...(state.version !== undefined ? { version: String(state.version) } : {}), ...(state.parallel ? { parallel: Number(state.parallel) } : {}), ...(state.mtpDraft !== undefined ? { mtpDraft: Number(state.mtpDraft) } : {}), ...(state.lookup !== undefined ? { lookup: Boolean(state.lookup) } : {}), ...(state.ramCache !== undefined ? { ramCache: Boolean(state.ramCache) } : {}), ...(state.kindSlots ? { kindSlots: true } : {}) });
  const x = e as unknown as Record<string, unknown>;
  if (state.process) x.proc = { exitCode: state.process === "running" ? null : 1 };
  for (const key of ["modelPath", "loadedFor", "job", "promptTps", "slotTokens", "argSlotTokens", "runningParallel"]) if (state[key] !== undefined) x[key] = state[key];
  x.gpuSummary = state.gpus ?? "";
  x.kvAutoWhy = state.kvAutoWhy ?? "";
  L.lastRefusal = state.lastRefusal as typeof L.lastRefusal;
  const lines = Array.from({ length: Number(state.lines ?? 2) }, (_, n) => `line ${n}`);
  for (const line of lines) e.note(line);
  const got = e.status();
  if (state.installed) got.binaryPath = "/bin/llama-server";
  add("status", { ...state, lines }, got);
}
writeGolden("engine-llama", cases);
