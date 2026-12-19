/**
 * Speed watch lines for main.log: big IPC payloads and CPU use while idle (no Electron here, so it is tested under
 * plain Node; main.ts feeds it Electron's numbers).
 */

/** An IPC payload above this size (bytes) is written to the log: big copies between processes stall both sides. */
export const IPC_PAYLOAD_WARN_BYTES = 64 * 1024;

/** The most CPU (percent of one core, all of KesherAI's processes together) KesherAI may use while idle. */
export const IDLE_CPU_LIMIT_PERCENT = 0.5;

/** How often the idle-CPU watchdog samples. */
export const IDLE_CPU_EVERY_MS = 60_000;

/**
 * About how many bytes a payload takes when copied to the other process (strings as UTF-16, binary as its length).
 * Stops counting once it passes `stopAt`, so a huge payload costs no more than a small one to measure.
 *
 * @param value - The payload.
 * @param stopAt - Counting stops past this many bytes (the result is then just above it).
 * @returns The estimated size in bytes.
 */
export function payloadBytes(value: unknown, stopAt = Number.POSITIVE_INFINITY): number {
  let total = 0;
  const seen = new Set<object>();
  const stack: unknown[] = [value];
  while (stack.length > 0 && total <= stopAt) {
    const v = stack.pop();
    if (typeof v === "string") total += v.length * 2;
    else if (typeof v === "number" || typeof v === "bigint") total += 8;
    else if (typeof v === "boolean") total += 4;
    else if (v && typeof v === "object") {
      if (seen.has(v)) continue;
      seen.add(v);
      if (ArrayBuffer.isView(v)) total += v.byteLength;
      else if (v instanceof ArrayBuffer) total += v.byteLength;
      else if (Array.isArray(v)) for (const item of v) stack.push(item);
      else
        for (const [k, item] of Object.entries(v)) {
          total += k.length * 2;
          stack.push(item);
        }
    }
  }
  return total;
}

/**
 * The log line for a payload over {@link IPC_PAYLOAD_WARN_BYTES}, or undefined when it is small enough.
 *
 * @param direction - `"send"` or `"receive"`.
 * @param type - The message type (request, answer or event name).
 * @param payload - The payload.
 * @returns `[perf] ipc big send "type" >64 KB (~N KB counted)`, or undefined.
 */
export function bigPayloadLine(direction: "send" | "receive", type: string, payload: unknown): string | undefined {
  const bytes = payloadBytes(payload, IPC_PAYLOAD_WARN_BYTES);
  if (bytes <= IPC_PAYLOAD_WARN_BYTES) return undefined;
  return `[perf] ipc big ${direction} "${type}" >${Math.round(IPC_PAYLOAD_WARN_BYTES / 1024)} KB (~${Math.round(bytes / 1024)} KB counted)`;
}

/**
 * Whether the idle CPU use is within {@link IDLE_CPU_LIMIT_PERCENT}, and its log line.
 *
 * @param percents - Each process's CPU use since the last sample (percent of one core, e.g. Electron's
 *   `app.getAppMetrics()[i].cpu.percentCPUUsage`).
 * @returns The total, whether it is within the limit, and `[perf] idle cpu=N% ok|over (limit 0.5%)`.
 */
export function idleCpuCheck(percents: number[]): { total: number; ok: boolean; line: string } {
  const total = percents.reduce((sum, p) => sum + (Number.isFinite(p) && p > 0 ? p : 0), 0);
  const ok = total < IDLE_CPU_LIMIT_PERCENT;
  return { total, ok, line: `[perf] idle cpu=${total.toFixed(2)}% ${ok ? "ok" : "over"} (limit ${IDLE_CPU_LIMIT_PERCENT}%)` };
}

/**
 * Samples CPU use every {@link IDLE_CPU_EVERY_MS} and writes a line while the computer is idle; a sample over the limit
 * is always written, one within it only once per idle stretch (so a quiet app leaves a quiet log).
 *
 * @param o.cpu - Each process's CPU percent since the last call.
 * @param o.idle - Whether the user is away and no window is in use.
 * @param o.write - Writes one log line.
 * @param o.everyMs - The sampling interval (tests pass a short one).
 * @returns A function that stops the watchdog.
 */
export function watchIdleCpu(o: { cpu: () => number[]; idle: () => boolean; write: (line: string) => void; everyMs?: number }): () => void {
  o.cpu(); // the first call only sets the starting point
  let toldOk = false;
  const timer = setInterval(() => {
    const percents = o.cpu();
    if (!o.idle()) {
      toldOk = false;
      return;
    }
    const check = idleCpuCheck(percents);
    if (check.ok && toldOk) return;
    toldOk = check.ok;
    o.write(check.line);
  }, o.everyMs ?? IDLE_CPU_EVERY_MS);
  timer.unref?.();
  return () => clearInterval(timer);
}
