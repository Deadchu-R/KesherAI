/**
 * Capture benchmark for the live scene view (WORK_LIST category 4, S6): how fast KesherAI gets a picture of an engine's
 * view (Unity through the Pipeline CLI, Godot through the bridge). The route (`POST /api/games/screenshot-bench`) runs
 * the same capture the live view polls, N times in a row, and this file turns the timings into the numbers the research
 * asked for: frames per second, latency (median, 95th percentile, worst), picture size, the core process's own CPU, and
 * the graphics card's load when `nvidia-smi` answers. Pure (no I/O, no timers); the route measures.
 */

/** One attempt at a frame. */
export interface BenchSample {
  /** How long it took (ms). */
  ms: number;
  /** The picture's bytes; 0 when no picture came. */
  bytes: number;
}

/** What the benchmark reports. */
export interface BenchResult {
  /** Frames asked for, and frames that came back. */
  frames: number;
  ok: number;
  /** Frames per second over the whole run (successful frames / wall time). */
  fps: number;
  /** Latency of the successful frames (ms). */
  p50: number;
  p95: number;
  worst: number;
  /** Average picture size (KB). */
  avgKb: number;
  /** The core process's CPU use over the run, as a share of one core (0-1+ ; the engine's own cost is not in it). */
  cpuShare: number;
  /** The card's load in percent, sampled during the run (NVIDIA only; absent elsewhere). */
  gpuPercent?: { avg: number; max: number };
  /** Why the run stopped early or got no picture, when it did. */
  note?: string;
}

/**
 * The value at a percentile of a sorted list (nearest rank).
 *
 * @param sorted - Ascending numbers (not empty).
 * @param p - 0-100.
 */
export function percentile(sorted: readonly number[], p: number): number {
  if (!sorted.length) return 0;
  const i = Math.min(sorted.length - 1, Math.max(0, Math.ceil((p / 100) * sorted.length) - 1));
  return sorted[i]!;
}

/**
 * Turns the run's samples into the report.
 *
 * @param samples - Every attempt, in order.
 * @param wallMs - The run's whole time (ms).
 * @param cpuMs - CPU time the core process used during the run (user + system, ms).
 * @param gpu - Load samples (percent), when there were any.
 * @param note - A reason to carry along.
 */
export function summarizeBench(samples: readonly BenchSample[], wallMs: number, cpuMs: number, gpu: readonly number[] = [], note?: string): BenchResult {
  const good = samples.filter((s) => s.bytes > 0);
  const ms = good.map((s) => s.ms).sort((a, b) => a - b);
  const round = (n: number, d = 1) => Math.round(n * 10 ** d) / 10 ** d;
  return {
    frames: samples.length,
    ok: good.length,
    fps: wallMs > 0 ? round((good.length / wallMs) * 1000) : 0,
    p50: round(percentile(ms, 50)),
    p95: round(percentile(ms, 95)),
    worst: round(ms.at(-1) ?? 0),
    avgKb: good.length ? round(good.reduce((a, s) => a + s.bytes, 0) / good.length / 1024) : 0,
    cpuShare: wallMs > 0 ? round(cpuMs / wallMs, 2) : 0,
    ...(gpu.length ? { gpuPercent: { avg: round(gpu.reduce((a, b) => a + b, 0) / gpu.length), max: Math.max(...gpu) } } : {}),
    ...(note ? { note } : {}),
  };
}

/**
 * One line for the chat / the work list: "Unity 720p: 4.2 fps, 238 ms median (p95 310), 96 KB, CPU 0.12 core, GPU 31 %".
 *
 * @param engine - The engine's name.
 * @param width - The frame width asked for (0 = full size).
 * @param r - The result.
 */
export function benchLine(engine: string, width: number, r: BenchResult): string {
  if (!r.ok) return `${engine}: no picture${r.note ? ` (${r.note})` : ""}`;
  const size = width ? `${width} px` : "full size";
  return `${engine} ${size}: ${r.fps} fps, ${r.p50} ms median (p95 ${r.p95}), ${r.avgKb} KB, CPU ${r.cpuShare} core${r.gpuPercent ? `, GPU ${r.gpuPercent.avg} % (max ${r.gpuPercent.max})` : ""}`;
}
