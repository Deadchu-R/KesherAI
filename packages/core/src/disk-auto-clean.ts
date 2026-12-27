/**
 * PC Health's disk manager, part 5: Tier 1 automatic cleaning (WORK_LIST "Tier 1 automatic cleaning"; research
 * docs/research/gemini/gemini-2026-12-01-kesherai-pc-health-a-full-disk.md, "3-tier remediation").
 *
 * When the drive runs low (free space under 15 % or under 30 GB, both settable), KesherAI empties the places its rules
 * call `safe` (caches and temp files that programs make again by themselves) and tells the phone what it freed.
 *
 * Deliberately narrow:
 * - OFF until the person turns it on (Settings on the Health page's disk manager, also from the phone).
 * - Tier 1 only: `safe` rules whose action is `clean` or `delete`. Nothing `check` or `never`, no advice, no Recycle Bin
 *   (it holds the person's own deleted files) and nothing that needs administrator rights (no Windows prompt while
 *   nobody is at the PC).
 * - The never-delete guard of disk-fix.ts still checks every path, and every action goes to the same log as a tap.
 * - At most once every 6 hours, so a drive that stays low is not cleaned in a loop.
 */
import type { DiskRec } from "./disk-rules.js";
import type { FixResult } from "./disk-fix.js";

/** The person's settings (config `diskAutoClean`). */
export interface AutoCleanSettings {
  /** Off unless true. */
  on?: boolean;
  /** Clean when free space is under this share of the drive (percent, default 15). */
  minPct?: number;
  /** …or under this many GB (default 30). */
  minGB?: number;
}

/** The defaults the research names. */
export const AUTO_CLEAN_DEFAULTS = { minPct: 15, minGB: 30 } as const;
/** The shortest time between two automatic runs. */
export const AUTO_CLEAN_GAP_MS = 6 * 3_600_000;

const GB = 1024 ** 3;

/**
 * The settings with defaults and limits applied.
 *
 * @param s - What the config holds (may be absent).
 * @returns On/off, percent 1–50, GB 1–2000.
 */
export function autoCleanSettings(s: AutoCleanSettings | undefined): Required<AutoCleanSettings> {
  const num = (v: unknown, d: number, lo: number, hi: number) => (typeof v === "number" && Number.isFinite(v) ? Math.min(hi, Math.max(lo, Math.round(v))) : d);
  return { on: s?.on === true, minPct: num(s?.minPct, AUTO_CLEAN_DEFAULTS.minPct, 1, 50), minGB: num(s?.minGB, AUTO_CLEAN_DEFAULTS.minGB, 1, 2000) };
}

/**
 * Whether the drive is low enough to clean.
 *
 * @param free - Free bytes.
 * @param total - The drive's size in bytes.
 * @param s - The settings (with defaults applied).
 */
export function isLow(free: number, total: number, s: Pick<Required<AutoCleanSettings>, "minPct" | "minGB">): boolean {
  if (!(total > 0)) return false;
  return free / total < s.minPct / 100 || free < s.minGB * GB;
}

/**
 * The recommendations Tier 1 may act on alone: `safe`, cleaned or deleted (no advice, no Recycle Bin), no admin rights.
 *
 * @param recs - The disk manager's recommendations.
 */
export function tier1(recs: DiskRec[]): DiskRec[] {
  return recs.filter((r) => r.risk === "safe" && (r.action === "clean" || r.action === "delete") && !r.admin);
}

/** What the last automatic run did (shown on the disk manager). */
export interface AutoCleanRun {
  at: number;
  /** Free bytes before. */
  freeBefore: number;
  freed: number;
  /** The places cleaned, with what each freed. */
  done: Array<{ path: string; bytes: number }>;
  failed: number;
}

/** What the cleaner needs. */
export interface AutoCleanDeps {
  settings: () => AutoCleanSettings | undefined;
  /** The managed drive's free and total bytes. */
  space: () => Promise<{ free: number; total: number } | undefined>;
  /** The current recommendations (from the drive index). */
  recs: () => Promise<DiskRec[]>;
  /** Runs fixes as `auto` (disk-fix.ts `runDiskFixes(…, false, deps, "auto")`). */
  fix: (recs: DiskRec[]) => Promise<FixResult>;
  /** Sends the phone note. */
  notify: (title: string, body: string) => Promise<void>;
  /** The phone's language. */
  lang?: () => "he" | "en";
  now?: () => number;
  /** Whether a game runs now (the app's game signal). True or a throw: nothing is cleaned (the shader caches are in use). */
  gameRunning?: () => boolean | Promise<boolean>;
}

/** Why a check did not clean. */
export type AutoCleanSkip = "off" | "no-space-info" | "not-low" | "too-soon" | "nothing-safe" | "busy" | "game";

/**
 * The phone note's text.
 *
 * @param run - What was done.
 * @param lang - The phone's language.
 * @param drive - The drive's short name ("C:").
 */
export function autoCleanNote(run: AutoCleanRun, lang: "he" | "en", drive: string): { title: string; body: string } {
  const gb = (b: number) => (b >= GB ? `${(b / GB).toFixed(1)} GB` : `${Math.max(1, Math.round(b / 1024 ** 2))} MB`);
  // Only the last folder name: the one above can be the Windows user name, and the note may go through a push service.
  const base = (p: string) => p.split(/[\\/]/).filter(Boolean).pop() ?? p;
  const top = run.done.slice().sort((a, b) => b.bytes - a.bytes).slice(0, 4).map((d) => `${base(d.path)} ${gb(d.bytes)}`).join(", ");
  return lang === "he"
    ? { title: `🧹 פונו ${gb(run.freed)} ב-${drive}`, body: `הכונן היה כמעט מלא, אז KesherAI ניקה רק מטמון וקבצים זמניים שנוצרים מחדש: ${top}.` }
    : { title: `🧹 Freed ${gb(run.freed)} on ${drive}`, body: `The drive was nearly full, so KesherAI cleaned only caches and temp files that come back by themselves: ${top}.` };
}

/** Tier 1 automatic cleaning: call {@link check} on a timer and after each scan. */
export class DiskAutoClean {
  private last: AutoCleanRun | undefined;
  private running = false;

  /**
   * @param d - Settings, free space, recommendations, the fix runner and the phone note.
   * @param drive - The managed drive's root (`C:\\`), for the note.
   */
  constructor(
    private readonly d: AutoCleanDeps,
    private readonly drive: string,
  ) {}

  /** A game runs, or the signal cannot say (then it is safer to wait). */
  private async gameOn(): Promise<boolean> {
    if (!this.d.gameRunning) return false;
    try {
      return (await this.d.gameRunning()) === true;
    } catch {
      return true;
    }
  }

  /** The last run, if any. */
  lastRun(): AutoCleanRun | undefined {
    return this.last;
  }

  /**
   * Cleans when it is on, the drive is low and the last run is 6 hours back.
   *
   * @returns The run, or why it did not run.
   */
  async check(): Promise<{ ran: true; run: AutoCleanRun } | { ran: false; why: AutoCleanSkip }> {
    const s = autoCleanSettings(this.d.settings());
    if (!s.on) return { ran: false, why: "off" };
    if (this.running) return { ran: false, why: "busy" };
    const now = this.d.now?.() ?? Date.now();
    if (this.last && now - this.last.at < AUTO_CLEAN_GAP_MS) return { ran: false, why: "too-soon" };
    this.running = true;
    try {
      const sp = await this.d.space().catch(() => undefined);
      if (!sp) return { ran: false, why: "no-space-info" };
      if (!isLow(sp.free, sp.total, s)) return { ran: false, why: "not-low" };
      // A game skip is not a run: `last` stays unset, so the 6 hour gap does not start and the next timer tick tries again.
      if (await this.gameOn()) return { ran: false, why: "game" };
      const chosen = tier1(await this.d.recs());
      if (!chosen.length) return { ran: false, why: "nothing-safe" };
      if (await this.gameOn()) return { ran: false, why: "game" };
      const r = await this.d.fix(chosen);
      const byId = new Map(chosen.map((c) => [c.id, c.path]));
      const run: AutoCleanRun = { at: now, freeBefore: sp.free, freed: r.freed, done: r.done.map((x) => ({ path: byId.get(x.id) ?? x.id, bytes: x.bytes })), failed: r.failed.length };
      this.last = run;
      if (run.freed > 0) {
        const n = autoCleanNote(run, this.d.lang?.() ?? "he", this.drive.replace(/[\\/]+$/, ""));
        await this.d.notify(n.title, n.body).catch(() => undefined);
      }
      return { ran: true, run };
    } finally {
      this.running = false;
    }
  }
}
