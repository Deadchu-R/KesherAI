/**
 * Processor and memory use per program for the "what counts as a game" rules (heavy-app.ts `Thresholds`). It adds no
 * process of its own: the numbers come from the process list the game watch already reads every 30 seconds (Windows:
 * the same Get-Process call; Linux and macOS: the same `ps`), which carries each process's total processor time and
 * memory. The processor share is the change of that total between two reads.
 */
import { programKey, type ProgramUsage } from "./heavy-app.js";

/** One program's totals from one read of the process list. */
export interface UsageSample {
  name: string;
  /** Total processor time used so far, seconds (all of the program's processes). */
  cpuSec: number;
  /** Memory held, MB. */
  ramMb: number;
}

/**
 * Parses `ps` processor time: `[[DD-]HH:]MM:SS` (Linux) or `[HH:]MM:SS.cc` (macOS).
 *
 * @param t - The time text.
 * @returns Seconds, or undefined when the text is not a time.
 */
export function parseCpuTime(t: string): number | undefined {
  const m = /^(?:(\d+)-)?(?:(\d+):)?(\d+):(\d+(?:\.\d+)?)$/.exec(t.trim());
  if (!m) return undefined;
  return Number(m[1] ?? 0) * 86400 + Number(m[2] ?? 0) * 3600 + Number(m[3]) * 60 + Number(m[4]);
}

/**
 * Parses one line of `ps -eo rss=,time=,args=` (resident memory in KB, processor time, command line).
 *
 * @param line - One line.
 * @returns Memory in MB, processor seconds and the command line's first word, or undefined for a line that does not fit.
 */
export function parsePsLine(line: string): { ramMb: number; cpuSec: number; first: string; rest: string } | undefined {
  const m = /^\s*(\d+)\s+(\S+)\s+(\S+)(.*)$/.exec(line);
  const cpuSec = m ? parseCpuTime(m[2]!) : undefined;
  if (!m || cpuSec === undefined) return undefined;
  return { ramMb: Number(m[1]) / 1024, cpuSec, first: m[3]!, rest: m[4] ?? "" };
}

/**
 * Adds up the samples of one program (a game has many processes): total processor time and memory per program name.
 *
 * @param list - One sample per process.
 * @returns One sample per program key.
 */
export function sumByProgram(list: Array<{ name: string; cpuSec?: number; ramMb?: number }>): UsageSample[] {
  const by = new Map<string, UsageSample>();
  for (const p of list) {
    const k = programKey(p.name);
    if (!k || (p.cpuSec === undefined && p.ramMb === undefined)) continue;
    const cur = by.get(k) ?? { name: p.name.replace(/\.exe$/i, ""), cpuSec: 0, ramMb: 0 };
    cur.cpuSec += p.cpuSec ?? 0;
    cur.ramMb += p.ramMb ?? 0;
    by.set(k, cur);
  }
  return [...by.values()];
}

/** Turns the totals of each read into a processor share and "for how long" per program. */
export class UsageTracker {
  private prev = new Map<string, { cpuSec: number; at: number }>();
  /** Since when each program has been at or above the processor limit (ms). */
  private since = new Map<string, number>();
  private lastAt = -Infinity;
  private last: ProgramUsage[] = [];

  /** @param cores - How many logical processors the shares are of (the whole processor is 100 %). */
  constructor(private readonly cores: number) {}

  /**
   * Takes one read. The same read twice (the list is cached, the light profile looks more often) changes nothing.
   *
   * @param samples - The totals per program ({@link sumByProgram}).
   * @param at - When the list was read (ms).
   * @param limitPct - The processor limit (percent) that "for how long" counts against.
   * @returns The use per program since the previous read (empty on the first read: there is nothing to compare yet).
   */
  update(samples: UsageSample[], at: number, limitPct: number): ProgramUsage[] {
    if (at === this.lastAt) return this.last;
    this.lastAt = at;
    const next = new Map<string, { cpuSec: number; at: number }>();
    const out: ProgramUsage[] = [];
    const seen = new Set<string>();
    for (const s of samples) {
      const k = programKey(s.name);
      seen.add(k);
      next.set(k, { cpuSec: s.cpuSec, at });
      const p = this.prev.get(k);
      if (!p || at <= p.at) continue;
      // A program that lost a process shows less total time than before: that gap is read as no use, not a negative one.
      const cpuPct = Math.min(100, (Math.max(0, s.cpuSec - p.cpuSec) / ((at - p.at) / 1000) / Math.max(1, this.cores)) * 100);
      if (cpuPct >= limitPct) this.since.set(k, this.since.get(k) ?? p.at);
      else this.since.delete(k);
      out.push({ name: s.name, cpuPct, cpuForS: this.since.has(k) ? (at - this.since.get(k)!) / 1000 : 0, ramMb: s.ramMb });
    }
    for (const k of this.since.keys()) if (!seen.has(k)) this.since.delete(k);
    this.prev = next;
    // The first read has no earlier one: memory is known at once, the processor share from the second read on.
    this.last = out.length || this.prev.size === 0 ? out : samples.map((s) => ({ name: s.name, cpuPct: 0, cpuForS: 0, ramMb: s.ramMb }));
    return this.last;
  }
}
