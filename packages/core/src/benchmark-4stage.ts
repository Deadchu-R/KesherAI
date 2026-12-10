/**
 * Reproducible 4-stage local benchmark runner (WORK_LIST category "benchmark"): measures prompt-processing (PP) and
 * text-generation (TG) speed at three context sizes (512, 8K, 32K), time-to-first-visible-token (TTFVT), JSON
 * tool-call pass rate, Hebrew quality score, and peak VRAM with nvidia-smi spill detection. Pure logic with injected
 * calls; server/benchmark-runner.ts wires it to the engine. Nothing the model writes is kept: only counts and times.
 */

import { HARNESS_CONTEXTS, HEBREW_ITEMS, JSON_CHECKS, extractJson, judgeSpill, SPILL_LIMIT_GB, type HarnessChat, type SpillCheck } from "./model-harness.js";

/** One measured speed row at a context size. */
export interface BenchSpeedRow {
 /** Context size in tokens. */
 contextTokens: number;
 /** Prompt-processing tokens per second. */
 ppTps: number;
 /** Text-generation tokens per second. */
 tgTps: number;
 /** Time to first visible token (ms). */
 firstVisibleMs: number;
 /** Total wall time for this stage (ms). */
 totalMs: number;
}

/** The whole 4-stage benchmark result. */
export interface BenchmarkResult {
  /** Model name or path. */
  model: string;
  /** Speed rows at 512, 8K and 32K tokens. */
  speed: BenchSpeedRow[];
  /** JSON tool-call checks passed out of the total run. */
  json: { passed: number; total: number };
  /** Hebrew checks passed per axis. */
  hebrew: Array<{ axis: typeof HEBREW_ITEMS[number]["axis"]; ok: boolean }>;
  /** Video-memory spill check, present only when a reader was given. */
  spill?: SpillCheck;
  /** Peak VRAM seen during the run (GB), present only when a reader was given. */
  peakVramGb?: number;
}

/** Filler text of about `tokens` tokens (4 characters each), distinct per seed so no cache can answer it. */
function filler(tokens: number, seed: number): string {
  const words = ["alpha", "bravo", "delta", "echo", "gamma", "sigma", "omega", "kappa"];
  let s = `Seed ${seed}. `;
  for (let i = 0; s.length < tokens * 4; i++) s += `${words[(i + seed) % words.length]}${i} `;
  return s;
}

/**
 * Runs the 4-stage benchmark on one loaded model.
 *
 * Stage 1: Speed at three context sizes (PP, TG, TTFVT).
 * Stage 2: JSON tool-call suite (20 checks).
 * Stage 3: Hebrew quality suite (4 axes).
 * Stage 4: VRAM spill detection (sampled throughout).
 *
 * @param model - The model's name for the result.
 * @param chat - The call into the loaded model.
 * @param now - Clock in ms (injectable for tests).
 * @param readVramGb - Optional reader of used video memory (GB); when given it is sampled after every call and the result carries `spill` and `peakVramGb`.
 * @param spillLimitGb - The failing video-memory level (default SPILL_LIMIT_GB; the caller scales it for a card that is not 24 GB).
 * @returns The benchmark result.
 */
export async function runBenchmark4Stage(
  model: string,
  chat: HarnessChat,
  now: () => number = () => performance.now(),
  readVramGb?: () => Promise<number | undefined>,
  spillLimitGb?: number,
): Promise<BenchmarkResult> {
  const vram: number[] = [];
  /** Takes one video-memory reading when a reader was given (a failing reader is ignored, never fatal). */
  const sample = async (): Promise<void> => {
    if (!readVramGb) return;
    try {
      const v = await readVramGb();
      if (v !== undefined) vram.push(v);
    } catch {
      /* no reading this time */
    }
  };

  // One failing call loses only its own row or check; when no call worked at all the engine is the problem.
  let worked = 0;
  let lastError: unknown;
  const call = async (req: Parameters<HarnessChat>[0], onFirst: () => void): Promise<Awaited<ReturnType<HarnessChat>> | undefined> => {
    try {
      const r = await chat(req, onFirst);
      worked++;
      return r;
    } catch (e) {
      lastError = e;
      return undefined;
    }
  };

  // Stage 1: Speed at three context sizes (PP, TG, TTFVT).
  const speed: BenchSpeedRow[] = [];
  for (const contextTokens of HARNESS_CONTEXTS) {
    const start = now();
    let firstVisible = 0;
    const r = await call(
      {
        prompt: `${filler(contextTokens, contextTokens)}\nSummarise the text above in two sentences.`,
        maxTokens: 128,
        temperature: 0.2,
        seed: 42,
      },
      () => {
        if (!firstVisible) firstVisible = now();
      },
    );
    if (!r) continue;
    const end = now();
    const firstVisibleMs = Math.round((firstVisible || end) - start);
     const totalMs = Math.round(end - start);
     const promptTokens = r.promptTokens ?? contextTokens;
     const outputTokens = r.outputTokens ?? Math.ceil(r.text.length / 4);
     // PP: the prompt over the time before the first visible token; TG: the output over the rest.
     speed.push({
     contextTokens,
     ppTps: Math.round((promptTokens / Math.max(1, firstVisibleMs)) * 1000),
     tgTps: Math.round((outputTokens / Math.max(1, totalMs - firstVisibleMs)) * 1000),
     firstVisibleMs,
     totalMs,
     });
    await sample();
  }

  // Stage 2: JSON tool-call suite (20 checks).
  let jsonPassed = 0;
  for (const c of JSON_CHECKS) {
    const r = await call({ prompt: c.prompt, maxTokens: 200, temperature: 0.2, seed: 42 }, () => undefined);
    const j = r ? extractJson(r.text) : undefined;
    if (j && c.keys.every((k) => k in j)) jsonPassed++;
    await sample();
  }

  // Stage 3: Hebrew quality suite (4 axes).
  const hebrew: BenchmarkResult["hebrew"] = [];
  for (const h of HEBREW_ITEMS) {
    const r = await call({ prompt: h.prompt, maxTokens: 200, temperature: 0.2, seed: 42 }, () => undefined);
    hebrew.push({ axis: h.axis, ok: !!r && h.expect.test(r.text) && !(h.forbid && h.forbid.test(r.text)) });
    await sample();
  }

  // Stage 4: VRAM spill detection.
  await sample();
  if (!worked) throw lastError instanceof Error ? lastError : new Error("The engine did not answer.");

  const spill = vram.length ? judgeSpill(vram, spillLimitGb) : undefined;
   const peakVramGb = vram.length ? Math.round(Math.max(...vram.filter(Number.isFinite)) * 100) / 100 : undefined;

   return {
   model,
   speed,
   json: { passed: jsonPassed, total: JSON_CHECKS.length },
   hebrew,
   ...(spill ? { spill } : {}),
   ...(peakVramGb !== undefined ? { peakVramGb } : {}),
   };
}