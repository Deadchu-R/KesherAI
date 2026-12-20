/**
 * Baseline benchmark report (S1): RAM per process, cold start, RAG search time and bundle size.
 * Pure helpers only; the measuring and the signing live in packages/core/src/server/bench-suite.ts.
 */

/** One measured process: its name, pid and resident memory in bytes. */
export interface BenchProcessRam {
  name: string;
  pid: number;
  rssBytes: number;
}

/** The numbers of one benchmark run. */
export interface BenchMetrics {
  /** Resident memory of every KesherAI process. */
  ram: BenchProcessRam[];
  /** Milliseconds from spawn to the ready line, one entry per cold start. */
  coldStartMs: number[];
  /** Milliseconds of each RAG search. */
  ragSearchMs: number[];
  /** Total bytes of the built bundle. */
  bundleBytes: number;
}

/** The report written by CI and signed. */
export interface BenchReport {
  version: 1;
  platform: string;
  arch: string;
  nodeVersion: string;
  commit: string;
  createdAt: string;
  ram: BenchProcessRam[];
  ramTotalBytes: number;
  coldStart: BenchStats;
  ragSearch: BenchStats;
  bundleBytes: number;
}

/** Summary of a list of timings. */
export interface BenchStats {
  count: number;
  min: number;
  median: number;
  p95: number;
  max: number;
}

/** Nearest-rank percentile of an ascending list; 0 for an empty list. */
function percentile(sorted: number[], p: number): number {
  if (sorted.length === 0) return 0;
  const rank = Math.ceil((p / 100) * sorted.length);
  return sorted[Math.min(sorted.length, Math.max(1, rank)) - 1] ?? 0;
}

/** Min, median, p95 and max of the timings; ignores values that are not finite. */
export function benchStats(values: number[]): BenchStats {
  const sorted = values.filter((v) => Number.isFinite(v)).sort((a, b) => a - b);
  return {
    count: sorted.length,
    min: sorted[0] ?? 0,
    median: percentile(sorted, 50),
    p95: percentile(sorted, 95),
    max: sorted[sorted.length - 1] ?? 0,
  };
}

/** Builds the report from the measured numbers and the machine facts. */
export function buildBenchReport(
  metrics: BenchMetrics,
  env: { platform: string; arch: string; nodeVersion: string; commit: string; createdAt: string },
): BenchReport {
  return {
    version: 1,
    ...env,
    ram: metrics.ram,
    ramTotalBytes: metrics.ram.reduce((sum, p) => sum + p.rssBytes, 0),
    coldStart: benchStats(metrics.coldStartMs),
    ragSearch: benchStats(metrics.ragSearchMs),
    bundleBytes: metrics.bundleBytes,
  };
}

/** Stable JSON (sorted keys) so the same report always gives the same signature. */
export function canonicalBenchJson(report: BenchReport): string {
  const sort = (v: unknown): unknown => {
    if (Array.isArray(v)) return v.map(sort);
    if (v && typeof v === "object") {
      return Object.fromEntries(Object.entries(v as Record<string, unknown>).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)).map(([k, x]) => [k, sort(x)]));
    }
    return v;
  };
  return JSON.stringify(sort(report));
}
