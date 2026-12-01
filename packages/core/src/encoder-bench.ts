/**
 * Encoder benchmark (WORK_LIST category 3/10 "measure on device: encoders, proxy/export seconds, CPU % in a game"):
 * encodes the same synthetic 1080p clip with every encoder that works on this computer and reports, for each, how
 * long it took, how many times faster than real time that is, and how busy the whole processor was meanwhile (the
 * computer-wide CPU use, so a game running beside it shows up in the numbers). Pure helpers here; the route
 * (`POST /api/media/encoders/bench`) runs FFmpeg. Nothing is written: the encode goes to FFmpeg's null output.
 */

/** One processor core's counters, as `os.cpus()[i].times` gives them (ms). */
export interface CpuTimes {
  user: number;
  nice: number;
  sys: number;
  idle: number;
  irq: number;
}

/**
 * The whole processor's busy share between two readings of `os.cpus()`.
 *
 * @param before - The cores' counters before.
 * @param after - The cores' counters after (same cores, same order).
 * @returns 0-100, whole percent; 0 when no time passed or the readings do not match.
 */
export function cpuPercent(before: readonly CpuTimes[], after: readonly CpuTimes[]): number {
  if (!before.length || before.length !== after.length) return 0;
  let busy = 0;
  let total = 0;
  for (let i = 0; i < before.length; i++) {
    const b = before[i]!;
    const a = after[i]!;
    const idle = a.idle - b.idle;
    const all = a.user - b.user + (a.nice - b.nice) + (a.sys - b.sys) + (a.irq - b.irq) + idle;
    total += all;
    busy += all - idle;
  }
  return total > 0 ? Math.round((100 * busy) / total) : 0;
}

/** The FFmpeg arguments' input for the test clip (1080p30, moving test pattern). */
export function benchSource(seconds: number): string[] {
  return ["-f", "lavfi", "-i", `testsrc2=size=1920x1080:rate=30:duration=${seconds}`];
}

/** One encoder's result. */
export interface EncoderBenchRow {
  encoder: string;
  /** Wall time of the encode (s); absent when it failed. */
  seconds?: number;
  /** Times faster than real time (clip seconds / encode seconds). */
  speed?: number;
  /** The whole processor's busy share while it ran (0-100). */
  cpuPercent?: number;
  /** Why it did not run, when it did not. */
  error?: string;
}

/**
 * Builds one row.
 *
 * @param encoder - The encoder's id.
 * @param clipSeconds - The clip's length.
 * @param ms - How long the encode took (ms).
 * @param cpu - The processor's busy share during it.
 */
export function benchRow(encoder: string, clipSeconds: number, ms: number, cpu: number): EncoderBenchRow {
  const seconds = Math.round(ms / 100) / 10;
  return { encoder, seconds, speed: ms > 0 ? Math.round((clipSeconds * 1000 * 10) / ms) / 10 : 0, cpuPercent: cpu };
}

/**
 * One line per encoder for the card: "NVIDIA (NVENC): 2.1 s for 10 s of 1080p (4.8x real time), CPU 9 %".
 *
 * @param rows - The results.
 * @param clipSeconds - The clip's length.
 * @param name - Maps an encoder id to its shown name.
 */
export function benchLines(rows: readonly EncoderBenchRow[], clipSeconds: number, name: (id: string) => string = (id) => id): string[] {
  return rows.map((r) => (r.error ? `${name(r.encoder)}: ${r.error}` : `${name(r.encoder)}: ${r.seconds} s for ${clipSeconds} s of 1080p (${r.speed}x real time), CPU ${r.cpuPercent} %`));
}
