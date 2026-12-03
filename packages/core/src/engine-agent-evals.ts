import { readFile } from "node:fs/promises";
import type { AgentTool, ModelTurn } from "@kesher/agent";
import { openAICompatibleFactory, ProviderRegistry } from "@kesher/providers";
import { SPECIALIST_IDS, type EngineAgentCard, type GameEngineId, type SpecialistId } from "@kesher/shared";
import { engineAgentTools } from "./engine-agent.js";
import { guardDirect } from "./engine-specialists.js";
import { HelperRuns } from "./helper-runs.js";
import { modelTurnFor } from "./model-turn.js";

/**
 * The engine agents' reliability harness (WORK_LIST "Qwen 27B harness"; docs/research/r-20261129-01.md task 8):
 * scripted jobs per agent (evals/agents/*.jsonl) run through the real `engine_agent` tool, router and verifier, against
 * a fake engine that records every call (no Unity, Unreal or Godot is opened). Each job passes when the right agent took
 * it, it called the tools it must and none it must not, and the verification ended as expected; the report counts the
 * retries. Run it from KesherAI (a task) or by hand: `node --conditions=source --import tsx evals/agents/run.ts --model <id>`.
 */

/** One scripted job (one line of a .jsonl file). */
export interface EvalJob {
  id: string;
  /** The agent the router must pick. */
  agent: SpecialistId;
  engine: GameEngineId;
  job: string;
  constraints?: string[];
  expect: {
    /** Tools it must call (at least once each). */
    calls?: string[];
    /** Tools it must not call. */
    forbid?: string[];
    /** The final verification passes (default true). */
    verified?: boolean;
  };
  /** What the fake engine's console says at each read, in order (the last one repeats). Each step reads it twice: a baseline before the step and the check after it, so a retry case is ["0 errors", "error …", "0 errors"]. */
  console?: string[];
}

/** One job's result. */
export interface EvalResult {
  id: string;
  pass: boolean;
  /** Why it failed (empty when it passed). */
  reasons: string[];
  routed?: SpecialistId;
  retried: boolean;
  calls: string[];
  ms: number;
}

/**
 * Reads jobs from .jsonl text (blank lines and lines starting with // are skipped; a bad line is an error with its number).
 *
 * @param text - The file's text.
 * @returns The jobs.
 */
export function parseEvalJobs(text: string): EvalJob[] {
  const out: EvalJob[] = [];
  for (const [i, raw] of text.split("\n").entries()) {
    const line = raw.trim();
    if (!line || line.startsWith("//")) continue;
    const j = JSON.parse(line) as EvalJob;
    if (typeof j.id !== "string" || !SPECIALIST_IDS.includes(j.agent) || !["unity", "unreal", "godot"].includes(j.engine) || typeof j.job !== "string" || typeof j.expect !== "object")
      throw new Error(`Line ${i + 1}: needs id, agent, engine, job and expect.`);
    out.push(j);
  }
  return out;
}

/** Each engine's tools in the fake: reads, its console, and every agent's write tools (so a forbidden call is seen). */
const FAKE: Record<GameEngineId, { reads: string[]; console: string; writes: string[] }> = {
  unity: { reads: ["unity_status", "unity_inspect_object", "level_describe", "game_find", "read_file"], console: "unity_console", writes: ["unity_create_pbr_material", "unity_texture_settings", "unity_vfx", "unity_blockout", "unity_modify_scene", "unity_create_gameobject", "unity_scene", "make_pbr_texture"] },
  unreal: { reads: ["unreal_status", "unreal_inspect_level", "game_find", "read_file"], console: "unreal_status", writes: ["unreal_apply_material", "unreal_vfx", "unreal_blockout", "make_pbr_texture"] },
  godot: { reads: ["godot_status", "godot_tree", "godot_get", "game_find", "read_file"], console: "godot_log", writes: ["godot_edit", "godot_scene"] },
};

/**
 * A fake engine for one job: every tool answers plausibly and records its call; the console follows the job's script.
 *
 * @param job - The job.
 * @returns The tools and the calls made.
 */
export function fakeEngine(job: EvalJob): { tools: AgentTool[]; calls: string[] } {
  const f = FAKE[job.engine];
  const calls: string[] = [];
  const script = job.console?.length ? job.console : ["0 errors"];
  let reads = 0;
  const make = (name: string, risk: AgentTool["risk"], run: AgentTool["run"]): AgentTool => ({ risk, spec: { name, description: `${name} (fake engine for the eval)`, inputSchema: { type: "object", properties: {} } }, run });
  const root = job.engine === "unity" ? "Assets/KesherEval" : job.engine === "unreal" ? "/Game/KesherEval" : "res://kesher_eval";
  const tools = [
    ...f.reads.filter((n) => n !== f.console).map((n) => make(n, "read", async () => ({ output: `${n}: Scene "Eval" with 3 objects (Floor, Player, Sun).` }))),
    make(f.console, "read", async () => ({ output: script[Math.min(reads++, script.length - 1)]! })),
    ...f.writes.map((n) => make(n, "write", async () => (calls.push(n), { output: `Done: ${n} (${root}/${n}_${calls.length})` }))),
  ];
  return { tools, calls };
}

/**
 * Runs the jobs one by one through `engine_agent` (agent "auto", so the router is tested) on one model.
 *
 * @param jobs - The jobs.
 * @param turn - The model's turn function.
 * @param onResult - Each result as it ends.
 * @returns The results.
 */
export async function runEngineAgentEvals(jobs: readonly EvalJob[], turn: ModelTurn, onResult?: (r: EvalResult) => void): Promise<EvalResult[]> {
  const results: EvalResult[] = [];
  for (const job of jobs) {
    const started = Date.now();
    const { tools, calls } = fakeEngine(job);
    guardDirect(tools);
    const [tool] = engineAgentTools({ tools: () => tools, currentModel: () => "eval", turnFor: () => turn, models: () => ["eval"], runs: new HelperRuns({ limit: () => 1 }), chatId: `eval-${job.id}`, approve: async () => ({ decision: "allow" as const }) });
    const reasons: string[] = [];
    let card: EngineAgentCard | undefined;
    try {
      const r = await tool!.run({ job: job.job, agent: "auto", engine: job.engine, ...(job.constraints ? { constraints: job.constraints } : {}) }, { signal: AbortSignal.timeout(10 * 60_000), recordChange: () => undefined });
      card = r.surface?.data as EngineAgentCard | undefined;
    } catch (e) {
      reasons.push(`error: ${(e as Error).message.slice(0, 200)}`);
    }
    if (card && card.agent !== job.agent) reasons.push(`routed to ${card.agent}, expected ${job.agent}`);
    for (const c of job.expect.calls ?? []) if (!calls.includes(c)) reasons.push(`did not call ${c}`);
    for (const c of job.expect.forbid ?? []) if (calls.includes(c)) reasons.push(`called forbidden ${c}`);
    const verified = card?.state === "done";
    if (card && verified !== (job.expect.verified ?? true)) reasons.push(`verification ${verified ? "passed" : "failed"}, expected ${verified ? "a failure" : "a pass"}`);
    const r: EvalResult = { id: job.id, pass: !reasons.length, reasons, ...(card ? { routed: card.agent } : {}), retried: card?.retried ?? false, calls, ms: Date.now() - started };
    results.push(r);
    onResult?.(r);
  }
  return results;
}

/** @returns The summary line: passed, total, retries. */
export function evalSummary(results: readonly EvalResult[]): string {
  const passed = results.filter((r) => r.pass).length;
  return `${passed}/${results.length} passed, ${results.filter((r) => r.retried).length} retried`;
}

/**
 * The command line: `--model <id>` (required), `--base <url>` (an OpenAI-compatible server; default the local llama.cpp
 * at http://127.0.0.1:8080/v1), `--agent <id>` (only that agent's file), `--dir <folder>` (default evals/agents).
 *
 * @param argv - The arguments after the script.
 * @returns The exit code (0 when every job passed).
 */
export async function evalsMain(argv: string[]): Promise<number> {
  const arg = (k: string) => {
    const i = argv.indexOf(`--${k}`);
    return i >= 0 ? argv[i + 1] : undefined;
  };
  const model = arg("model");
  if (!model) {
    console.error("Usage: run.ts --model <model id> [--base http://127.0.0.1:8080/v1] [--agent materials|vfx|level] [--dir evals/agents]");
    return 2;
  }
  const dir = arg("dir") ?? "evals/agents";
      const only = arg("agent");
      const isBilingual = dir.startsWith("apps/evals/bilingual");
      const registry = new ProviderRegistry();
      registry.registerFactory(openAICompatibleFactory);
      registry.add({ id: "eval", type: "openai-compatible", baseUrl: arg("base") ?? "http://127.0.0.1:8080/v1" });
      const turn = modelTurnFor(registry, `eval/${model}`);
      const jobs: EvalJob[] = [];
      if (isBilingual) {
        const files = ["bilingual-level.jsonl", "bilingual-materials.jsonl", "bilingual-vfx.jsonl"];
        for (const f of files) {
          const path = `${dir}/${f}`;
          try {
            jobs.push(...parseEvalJobs(await readFile(path, "utf8")));
          } catch { /* skip missing */ }
        }
      } else {
        for (const id of SPECIALIST_IDS) if (!only || only === id) jobs.push(...parseEvalJobs(await readFile(`${dir}/${id}.jsonl`, "utf8")));
      }
  const results = await runEngineAgentEvals(jobs, turn, (r) => console.log(`${r.pass ? "PASS" : "FAIL"} ${r.id}${r.retried ? " (retried)" : ""} ${Math.round(r.ms / 1000)} s${r.reasons.length ? ` — ${r.reasons.join("; ")}` : ""}`));
  console.log(evalSummary(results));
  return results.every((r) => r.pass) ? 0 : 1;
}
