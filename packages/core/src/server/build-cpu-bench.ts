/**
 * Wires the CPU-models benchmark (cpu-bench.ts) to this computer: the pool's conductor (gate, or the chat role when it
 * shares that copy), translator and task-watch (watchdog, which the dispatcher shares) roles, and the main GPU model
 * through its own llama-server. One run at a time; the last result is kept in memory for the card.
 */
import { freemem } from "node:os";
import { CPU_ROLES, type CpuRole } from "../cpu-pool.js";
import { runCpuBench, type BenchCall, type BenchResult } from "../cpu-bench.js";
import type { LlamaEngine } from "../llamacpp.js";
import type { CpuModels } from "./build-cpu-pool.js";

/** The benchmark as the routes use it. */
export interface CpuBench {
  /** Runs it (refused while one runs or while a game holds the CPU models). */
  run(): Promise<BenchResult>;
  /** The last result, and whether one runs now. */
  last(): { running: boolean; result?: BenchResult };
}

/** The roles measured, in order, and their names in the card. */
const LABELS: Partial<Record<CpuRole, string>> = { gate: "conductor", chat: "conductor", translator: "translator", watchdog: "task-watch" };

/**
 * @param p.cpu - The pool (undefined in the worker or before it is built).
 * @param p.engine - The main engine (its loaded model is the "GPU model").
 */
export function buildCpuBench(p: { cpu: () => CpuModels | undefined; engine: LlamaEngine }): CpuBench {
  let running = false;
  let result: BenchResult | undefined;
  const gpuCall = async (prompt: string, maxTokens: number, signal: AbortSignal): Promise<BenchCall> => {
    const t = Date.now();
    const res = await fetch(`${p.engine.baseUrl}/chat/completions`, {
      method: "POST",
      headers: { "content-type": "application/json", authorization: `Bearer ${p.engine.apiKey}` },
      body: JSON.stringify({ messages: [{ role: "user", content: prompt }], max_tokens: maxTokens, temperature: 0.2, chat_template_kwargs: { enable_thinking: false } }),
      signal,
    });
    if (!res.ok) throw new Error(`The GPU model answered ${res.status}`);
    const j = (await res.json()) as { usage?: { completion_tokens?: number }; timings?: { predicted_per_second?: number } };
    return { tokens: j.usage?.completion_tokens ?? 0, ms: Date.now() - t, ...(j.timings?.predicted_per_second ? { perSecond: j.timings.predicted_per_second } : {}) };
  };
  return {
    last: () => ({ running, ...(result ? { result } : {}) }),
    async run() {
      const cpu = p.cpu();
      if (!cpu?.enabled()) throw new Error("The CPU models are off (Settings › Computer › CPU models).");
      if (running) throw new Error("The benchmark is running already.");
      running = true;
      try {
        const gate = await cpu.gateRole();
        const st = cpu.pool.status();
        const has = (r: CpuRole) => !!st.roles.find((x) => x.role === r)?.model;
        const picked = [gate, "translator", "watchdog"].filter((r): r is CpuRole => !!r && (CPU_ROLES as readonly string[]).includes(r) && (r === gate || has(r as CpuRole)));
        const roles = [...new Set(picked)].map((role) => ({ role, label: LABELS[role] ?? role }));
        const eng = p.engine.status();
        result = await runCpuBench({
          roles,
          cpu: async (role, prompt, maxTokens, signal) => {
            const t = Date.now();
            const r = await cpu.completeUsage(role as CpuRole, [{ role: "user", content: prompt }], { maxTokens, temperature: 0.2 }, signal);
            return { tokens: r.tokens, ms: Date.now() - t, ...(r.perSecond ? { perSecond: r.perSecond } : {}) };
          },
          ...(eng.running && eng.modelPath && !eng.job ? { gpu: gpuCall } : {}),
          freeMb: () => Math.round(freemem() / 1024 ** 2),
          poolMb: () => cpu.pool.status().ramUsedMb,
          held: () => {
            const s = cpu.pool.status();
            return s.playing || s.stopped;
          },
        });
        return result;
      } finally {
        running = false;
      }
    },
  };
}
