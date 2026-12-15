import { serialize } from "node:v8";

const IPC_LIMIT_BYTES = 64 * 1024;
const SAMPLE_MS = 30_000;
const IDLE_CPU_LIMIT = 0.5;

/**
 * Flags large structured-clone payloads by V8 serialized size.
 * @param channel - The IPC channel or bridge operation.
 * @param direction - The message direction.
 * @param payload - The data sent. Only metadata is written to the log.
 * @param log - The diagnostic log sink.
 */
export function logIpcPayload(channel: string, direction: string, payload: unknown, log: (line: string) => void): void {
  if (process.env.KESHER_IPC_LOG !== "1") return;
  try {
    const bytes = serialize(payload).byteLength;
    if (bytes > IPC_LIMIT_BYTES) log(`[ipc] ${direction} ${channel} ${bytes} bytes exceeds ${IPC_LIMIT_BYTES} bytes`);
  } catch {
    // A diagnostic must never change the outcome of the underlying IPC call.
  }
}

type CpuMetric = { pid: number; cpu: { cumulativeCPUUsage?: number } };

/**
 * Verifies idle CPU from cumulative CPU seconds across Electron's app processes.
 * @param source - Electron metrics and system input idle time.
 * @param log - The diagnostic log sink.
 * @returns A function that stops sampling.
 */
export function startIdleCpuWatchdog(
  source: { getAppMetrics(): CpuMetric[]; getSystemIdleTime(): number },
  log: (line: string) => void,
): () => void {
  let baseline: { at: number; metrics: CpuMetric[] } | undefined;
  const timer = setInterval(() => {
    if (source.getSystemIdleTime() < SAMPLE_MS / 1000) {
      baseline = undefined;
      return;
    }
    const sample = { at: performance.now(), metrics: source.getAppMetrics() };
    const previous = baseline;
    baseline = sample;
    if (!previous) return;
    const elapsedSeconds = (sample.at - previous.at) / 1000;
    // A delayed sample can span suspension, and recent input invalidates the interval.
    if (elapsedSeconds > SAMPLE_MS * 1.5 / 1000 || source.getSystemIdleTime() < Math.ceil(elapsedSeconds)) return;
    const earlier = new Map(previous.metrics.map(({ pid, cpu }) => [pid, cpu.cumulativeCPUUsage]));
    if (!sample.metrics.length || sample.metrics.length !== earlier.size) return;
    let cpuSeconds = 0;
    for (const { pid, cpu } of sample.metrics) {
      const before = earlier.get(pid);
      const after = cpu.cumulativeCPUUsage;
      if (before === undefined || after === undefined) {
        if (earlier.has(pid)) log("[idle-cpu] skipped: cumulative CPU counters unavailable");
        return;
      }
      if (!Number.isFinite(after - before) || after < before) return;
      cpuSeconds += after - before;
    }
    const percent = 100 * cpuSeconds / elapsedSeconds;
    const status = percent < IDLE_CPU_LIMIT ? "PASS" : "FAIL";
    log(`[idle-cpu] ${status} ${percent.toFixed(3)}% (target <${IDLE_CPU_LIMIT}%, ${elapsedSeconds.toFixed(1)} s, ${earlier.size} processes)`);
  }, SAMPLE_MS);
  timer.unref();
  return () => clearInterval(timer);
}
