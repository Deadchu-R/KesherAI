/**
 * The benchmark side of "Tune for this PC" (docs/RESEARCH_LOG.md, 2026-12-08, "Fast local MoE inference", M3):
 * which `--n-cpu-moe` values to try, the llama-bench command for one value, reading its output, and choosing the
 * fastest. All pure or driven through an injected {@link BenchSpawner}, so tests run it without a model. The real
 * spawner is `LlamaCppEngine.benchRaw`; nothing here starts a program by itself.
 */
import type { MoeHardwareKind, MoeMachine } from "@kesher/shared";

const GIB = 1024 ** 3;

/** Runs llama-bench with these arguments and resolves with its standard output; rejects on failure or when stopped. */
export type BenchSpawner = (args: string[], signal?: AbortSignal) => Promise<string>;

/** One measured value of `--n-cpu-moe`. */
export interface MoeBenchRow {
  /** Expert layers kept on the processor. */
  nCpuMoe: number;
  /** Reading the prompt, tokens per second. */
  pp?: number;
  /** Writing the answer, tokens per second. */
  tg?: number;
  /** True when this value did not run (usually: it did not fit in memory). */
  failed?: boolean;
}

/**
 * Reads llama-bench's `-o json` output of one run (a row for reading and a row for writing).
 *
 * @param out - The standard output (log lines before the JSON array are ignored).
 * @returns The speeds, or an empty object when nothing could be read.
 */
export function parseMoeBench(out: string): { pp?: number; tg?: number } {
  const start = out.indexOf("[");
  const end = out.lastIndexOf("]");
  if (start < 0 || end < start) return {};
  let list: Array<{ n_prompt?: number; n_gen?: number; avg_ts?: number }>;
  try {
    const parsed: unknown = JSON.parse(out.slice(start, end + 1));
    if (!Array.isArray(parsed)) return {};
    list = parsed as typeof list;
  } catch {
    return {};
  }
  const res: { pp?: number; tg?: number } = {};
  for (const r of list) {
    if (!r || typeof r.avg_ts !== "number" || !Number.isFinite(r.avg_ts) || r.avg_ts <= 0) continue;
    if ((r.n_gen ?? 0) > 0) res.tg = Math.round(r.avg_ts * 10) / 10;
    else if ((r.n_prompt ?? 0) > 0) res.pp = Math.round(r.avg_ts);
  }
  return res;
}

/**
 * The llama-bench arguments for one `--n-cpu-moe` value: read 512 and write 64 tokens, twice, flash attention on.
 *
 * @param modelPath - The GGUF file.
 * @param nCpuMoe - Expert layers on the processor.
 * @param kv - Context memory type, when the plan chose one.
 */
export function moeBenchArgs(modelPath: string, nCpuMoe: number, kv?: "f16" | "q8_0" | "q4_0"): string[] {
  return ["-m", modelPath, "-p", "512", "-n", "64", "-r", "2", "-fa", "1", "-ncmoe", String(nCpuMoe), ...(kv ? ["-ctk", kv, "-ctv", kv] : []), "-o", "json"];
}

/**
 * The values worth measuring around a plan: the plan itself and steps of 2 and 4 layers on each side, inside
 * 0..layers, at most five (each run takes about a minute, so the sweep stays short).
 *
 * @param planned - The planned layer count.
 * @param layers - The model's layer count.
 */
export function sweepValues(planned: number, layers: number): number[] {
  const top = Math.max(0, Math.floor(layers));
  const set = new Set<number>();
  for (const d of [0, -2, 2, -4, 4]) {
    const v = Math.min(top, Math.max(0, Math.round(planned))) + d;
    if (v >= 0 && v <= top) set.add(v);
    if (set.size >= 5) break;
  }
  return [...set].sort((a, b) => a - b);
}

/**
 * The fastest row by writing speed; on a tie the one with fewer layers on the processor (more on the card).
 *
 * @param rows - The measured rows.
 * @returns The best row, or undefined when none wrote anything.
 */
export function bestRow(rows: readonly MoeBenchRow[]): MoeBenchRow | undefined {
  let best: MoeBenchRow | undefined;
  for (const r of rows) {
    if (r.failed || !r.tg) continue;
    if (!best || r.tg > best.tg! || (r.tg === best.tg && r.nCpuMoe < best.nCpuMoe)) best = r;
  }
  return best;
}

/** Progress of a sweep. */
export interface SweepStep {
  /** Steps done. */
  done: number;
  /** Steps in all. */
  total: number;
  /** The row just measured. */
  row: MoeBenchRow;
}

/**
 * Measures each value one after the other. A value that fails (not enough memory) is marked and skipped; stopping
 * (the signal) ends the sweep with a rejection. `allowed` is asked before each run, so a game that starts in the
 * middle ends the sweep with the rows measured so far.
 *
 * @param o.spawn - Runs llama-bench.
 * @param o.modelPath - The GGUF file.
 * @param o.values - The `--n-cpu-moe` values.
 * @param o.kv - Context memory type for every run.
 * @param o.signal - Stops it.
 * @param o.allowed - False ends the sweep early (a game started).
 * @param o.onStep - Called after each value.
 * @returns The rows, the best one and whether the sweep ended early.
 */
export async function runMoeSweep(o: {
  spawn: BenchSpawner;
  modelPath: string;
  values: readonly number[];
  kv?: "f16" | "q8_0" | "q4_0";
  signal?: AbortSignal;
  allowed?: () => Promise<boolean>;
  onStep?: (s: SweepStep) => void;
}): Promise<{ rows: MoeBenchRow[]; best?: MoeBenchRow; stoppedEarly: boolean }> {
  const rows: MoeBenchRow[] = [];
  let stoppedEarly = false;
  for (const [i, v] of o.values.entries()) {
    if (o.signal?.aborted) throw new Error("Stopped.");
    if (o.allowed && !(await o.allowed())) {
      stoppedEarly = true;
      break;
    }
    let row: MoeBenchRow;
    try {
      const sp = parseMoeBench(await o.spawn(moeBenchArgs(o.modelPath, v, o.kv), o.signal));
      row = sp.tg ? { nCpuMoe: v, ...sp } : { nCpuMoe: v, ...sp, failed: true };
    } catch (e) {
      if (o.signal?.aborted) throw e;
      row = { nCpuMoe: v, failed: true };
    }
    rows.push(row);
    o.onStep?.({ done: i + 1, total: o.values.length, row });
  }
  const best = bestRow(rows);
  return { rows, ...(best ? { best } : {}), stoppedEarly };
}

/**
 * The machine for `planMoeOffload` from what hardware detection reports.
 *
 * @param hw - Detected hardware (free memory in bytes).
 * @param threads - Logical processor threads.
 */
export function machineFromHardware(
  hw: { ramFree: number; unifiedMemory: boolean; gpus: ReadonlyArray<{ vramFree: number; vendor?: "nvidia" | "amd" | "intel" }> },
  threads: number,
): MoeMachine {
  const gpu = [...hw.gpus].sort((a, b) => b.vramFree - a.vramFree)[0];
  const kind: MoeHardwareKind = hw.unifiedMemory ? "apple" : !gpu ? "cpu" : gpu.vendor === "nvidia" ? "nvidia" : "amd";
  return { kind, vramGb: gpu ? Math.round((gpu.vramFree / GIB) * 10) / 10 : 0, ramGb: Math.round((hw.ramFree / GIB) * 10) / 10, cpuThreads: Math.max(1, Math.floor(threads)) };
}
