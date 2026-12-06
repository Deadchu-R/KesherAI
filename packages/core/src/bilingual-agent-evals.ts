import { readFile } from "node:fs/promises";
import type { ModelTurn } from "@kesher/agent";
import { openAICompatibleFactory, ProviderRegistry } from "@kesher/providers";
import { SPECIALIST_IDS, type SpecialistId } from "@kesher/shared";
import { evalSummary, parseEvalJobs, runEngineAgentEvals, type EvalJob, type EvalResult } from "./engine-agent-evals.js";
import { modelTurnFor } from "./model-turn.js";

/**
 * Bilingual agent eval harness: runs Hebrew and English tool-call evals through the same engine-agent pipeline.
 * Each job in apps/evals/bilingual-*.jsonl is a bilingual prompt (Hebrew or English) that must route to the right
 * specialist and call the expected tools. The runner is deterministic: same jobs, same fake engine, same scripted
 * console output. Used in CI to verify bilingual routing and tool selection across both languages.
 *
 * Run: `node --conditions=source --import tsx packages/core/src/bilingual-agent-evals.ts --model <id> [--dir apps/evals]`
 */

/** Loads all bilingual-*.jsonl files from a directory and returns their jobs. */
export async function loadBilingualJobs(dir: string): Promise<EvalJob[]> {
  const jobs: EvalJob[] = [];
  for (const id of SPECIALIST_IDS) {
    try {
      const text = await readFile(`${dir}/bilingual-${id}.jsonl`, "utf8");
      jobs.push(...parseEvalJobs(text));
    } catch {
      // Skip missing files; the summary will show fewer than 50 if incomplete.
    }
  }
  return jobs;
}

/**
 * CLI entry point for bilingual evals. Mirrors engine-agent-evals.ts but loads bilingual-*.jsonl files.
 *
 * @param argv - Arguments after the script name.
 * @returns Exit code (0 when every job passed).
 */
export async function bilingualEvalsMain(argv: string[]): Promise<number> {
  const arg = (k: string) => {
    const i = argv.indexOf(`--${k}`);
    return i >= 0 ? argv[i + 1] : undefined;
  };
  const model = arg("model");
  if (!model) {
    console.error("Usage: bilingual-agent-evals.ts --model <model id> [--base http://127.0.0.1:8080/v1] [--dir apps/evals]");
    return 2;
  }
  const dir = arg("dir") ?? "apps/evals";
  const registry = new ProviderRegistry();
  registry.registerFactory(openAICompatibleFactory);
  registry.add({ id: "eval", type: "openai-compatible", baseUrl: arg("base") ?? "http://127.0.0.1:8080/v1" });
  const turn = modelTurnFor(registry, `eval/${model}`);
  const jobs = await loadBilingualJobs(dir);
  if (!jobs.length) {
    console.error(`No bilingual-*.jsonl files found in ${dir}`);
    return 2;
  }
  const results = await runEngineAgentEvals(jobs, turn, (r) =>
    console.log(`${r.pass ? "PASS" : "FAIL"} ${r.id}${r.retried ? " (retried)" : ""} ${Math.round(r.ms / 1000)} s${r.reasons.length ? ` — ${r.reasons.join("; ")}` : ""}`),
  );
  console.log(evalSummary(results));
  return results.every((r) => r.pass) ? 0 : 1;
}

// Allow direct execution: node --conditions=source --import tsx packages/core/src/bilingual-agent-evals.ts ...
if (process.argv[1]?.endsWith("bilingual-agent-evals.ts")) {
  bilingualEvalsMain(process.argv.slice(2)).then((code) => process.exit(code));
}