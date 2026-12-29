/**
 * PC Health's disk manager, part 5: Tier 1 automatic cleaning (WORK_LIST "Tier 1 automatic cleaning"; research
 * docs/research/gemini/gemini-2026-12-01-kesherai-pc-health-a-full-disk.md, "3-tier remediation").
 *
 * When a drive runs low (free space under 15 % or under 30 GB, both settable), KesherAI empties the places its rules
 * call `safe` (caches and temp files that programs make again by themselves) and tells the phone what it freed. It
 * watches the system drive and the drives that hold KesherAI's data and task folders ({@link AutoCleanDrives}). The
 * note says "nearly full" only under {@link isCritical}. Unless the drive is that full, nothing is cleaned when the
 * scan's sizes add up to less than the minimum (500 MB, settable), and a smaller result is not told.
 *
 * Deliberately narrow:
 * - OFF until the person turns it on (Settings on the Health page's disk manager, also from the phone).
 * - Tier 1 only: `safe` rules whose action is `clean` or `delete`. Nothing `check` or `never`, no advice, no Recycle Bin
 *   (it holds the person's own deleted files) and nothing that needs administrator rights (no Windows prompt while
 *   nobody is at the PC).
 * - The never-delete guard of disk-fix.ts still checks every path, and every action goes to the same log as a tap.
 * - At most once every 6 hours per drive, so a drive that stays low is not cleaned in a loop.
 */
import type { DriveInfo } from "./disk-drives.js";
import { PAUSE_BELOW } from "./drive-guard.js";
import { normPath, within, type DiskEnv, type DiskRec } from "./disk-rules.js";
import type { FixResult } from "./disk-fix.js";

/** The person's settings (config `diskAutoClean`). */
export interface AutoCleanSettings {
  /** Off unless true. */
  on?: boolean;
  /** Clean when free space is under this share of the drive (percent, default 15). */
  minPct?: number;
  /** …or under this many GB (default 30). */
  minGB?: number;
  /** Not worth cleaning (or telling) under this many MB, unless the drive is nearly full (default 500). */
  minMB?: number;
}

/** The defaults the research names. */
export const AUTO_CLEAN_DEFAULTS = { minPct: 15, minGB: 30, minMB: 500 } as const;
/** The shortest time between two automatic runs. */
export const AUTO_CLEAN_GAP_MS = 6 * 3_600_000;

const GB = 1024 ** 3;
/** How old a data drive's index may be before it is scanned again (and how often a scan is asked for). */
const INDEX_MAX_AGE_MS = 24 * 3_600_000;

/**
 * The settings with defaults and limits applied.
 *
 * @param s - What the config holds (may be absent).
 * @returns On/off, percent 1–50, GB 1–2000, MB 0–100000.
 */
export function autoCleanSettings(s: AutoCleanSettings | undefined): Required<AutoCleanSettings> {
  const num = (v: unknown, d: number, lo: number, hi: number) => (typeof v === "number" && Number.isFinite(v) ? Math.min(hi, Math.max(lo, Math.round(v))) : d);
  return { on: s?.on === true, minPct: num(s?.minPct, AUTO_CLEAN_DEFAULTS.minPct, 1, 50), minGB: num(s?.minGB, AUTO_CLEAN_DEFAULTS.minGB, 1, 2000), minMB: num(s?.minMB, AUTO_CLEAN_DEFAULTS.minMB, 0, 100_000) };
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
 * Whether the drive really is nearly full: under the free space where agents pause (20 GB), and on a small drive also
 * under a tenth of it.
 *
 * @param free - Free bytes.
 * @param total - The drive's size in bytes.
 */
export function isCritical(free: number, total: number): boolean {
  return total > 0 && free < Math.min(PAUSE_BELOW, total / 10);
}

/**
 * The recommendations Tier 1 may act on alone: `safe`, cleaned or deleted (no advice, no Recycle Bin), no admin rights.
 *
 * @param recs - The disk manager's recommendations.
 */
export function tier1(recs: DiskRec[]): DiskRec[] {
  return recs.filter((r) => r.risk === "safe" && (r.action === "clean" || r.action === "delete") && !r.admin);
}

/**
 * Leaves out KesherAI's work temp (where its agents and tasks write), anything in it and any folder that holds it:
 * running work may have unsaved files there. The temp janitor (temp-janitor.ts) removes its old leftovers.
 *
 * @param recs - The recommendations.
 * @param workTmp - The work temp, when KesherAI moved it off the system drive.
 * @param e - The platform, for comparing paths.
 */
export function outsideWorkTemp(recs: DiskRec[], workTmp: string | undefined, e: Pick<DiskEnv, "plat">): DiskRec[] {
  if (!workTmp) return recs;
  const env = e as DiskEnv;
  const tmp = normPath(workTmp, env);
  return recs.filter((r) => {
    const p = normPath(r.path, env);
    return !within(p, tmp, env) && !within(tmp, p, env);
  });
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
export type AutoCleanSkip = "off" | "no-space-info" | "not-low" | "too-soon" | "nothing-safe" | "too-little" | "busy" | "game";

/**
 * The phone note's text: "nearly full" only when the drive is ({@link isCritical}), else a routine check.
 *
 * @param run - What was done.
 * @param lang - The phone's language.
 * @param drive - The drive's short name ("C:").
 * @param space - The drive's free and total bytes now.
 */
export function autoCleanNote(run: AutoCleanRun, lang: "he" | "en", drive: string, space: { free: number; total: number }): { title: string; body: string } {
  const gb = (b: number) => (b >= GB ? `${(b / GB).toFixed(1)} GB` : `${Math.max(1, Math.round(b / 1024 ** 2))} MB`);
  // Only the last folder name: the one above can be the Windows user name, and the note may go through a push service.
  const base = (p: string) => p.split(/[\\/]/).filter(Boolean).pop() ?? p;
  const top = run.done.slice().sort((a, b) => b.bytes - a.bytes).slice(0, 4).map((d) => `${base(d.path)} ${gb(d.bytes)}`).join(", ");
  const free = gb(space.free);
  const full = isCritical(space.free, space.total);
  if (lang === "he") {
    return full
      ? { title: `🧹 פונו ${gb(run.freed)} ב-${drive}`, body: `הכונן ${drive} כמעט מלא: נשארו ${free} פנויים. KesherAI ניקה רק מטמון וקבצים זמניים שנוצרים מחדש: ${top}.` }
      : { title: `🧹 בדיקה שגרתית: פונו ${gb(run.freed)} ב-${drive}`, body: `KesherAI ניקה רק מטמון וקבצים זמניים שנוצרים מחדש: ${top}. פנויים כעת בכונן ${drive} ${free}.` };
  }
  return full
    ? { title: `🧹 Freed ${gb(run.freed)} on ${drive}`, body: `Drive ${drive} is nearly full: ${free} free. KesherAI cleaned only caches and temp files that come back by themselves: ${top}.` }
    : { title: `🧹 Routine check: freed ${gb(run.freed)} on ${drive}`, body: `KesherAI cleaned only caches and temp files that come back by themselves: ${top}. Now ${free} free on ${drive}.` };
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
      // By the scan's sizes, without reading the drive again. Like a game, this does not start the 6 hour gap.
      const minBytes = s.minMB * 1024 ** 2;
      if (!isCritical(sp.free, sp.total) && chosen.reduce((n, r) => n + r.bytes, 0) < minBytes) return { ran: false, why: "too-little" };
      if (await this.gameOn()) return { ran: false, why: "game" };
      const r = await this.d.fix(chosen);
      const byId = new Map(chosen.map((c) => [c.id, c.path]));
      const run: AutoCleanRun = { at: now, freeBefore: sp.free, freed: r.freed, done: r.done.map((x) => ({ path: byId.get(x.id) ?? x.id, bytes: x.bytes })), failed: r.failed.length };
      this.last = run;
      if (run.freed > 0) {
        const after = (await this.d.space().catch(() => undefined)) ?? { free: sp.free + run.freed, total: sp.total };
        if (run.freed >= minBytes || isCritical(after.free, after.total)) {
          const n = autoCleanNote(run, this.d.lang?.() ?? "he", this.drive.replace(/[\\/]+$/, ""), after);
          await this.d.notify(n.title, n.body).catch(() => undefined);
        }
      }
      return { ran: true, run };
    } finally {
      this.running = false;
    }
  }
}

/** What cleaning several drives needs: {@link AutoCleanDeps} with the drive named where it matters. */
export interface DriveCleanDeps extends Omit<AutoCleanDeps, "space" | "recs" | "fix"> {
  /** The drives to watch: the system drive and those KesherAI's folders are on. */
  drives: () => Promise<DriveInfo[]>;
  space: (d: DriveInfo) => Promise<{ free: number; total: number } | undefined>;
  recs: (d: DriveInfo) => Promise<DiskRec[]>;
  fix: (d: DriveInfo, recs: DiskRec[]) => Promise<FixResult>;
  /** When the drive was last indexed (ISO), if ever. */
  indexAt: (d: DriveInfo) => Promise<string | undefined>;
  /** Starts an index of the drive; a check follows it. */
  scan: (d: DriveInfo) => void;
}

/** One {@link DiskAutoClean} for each watched drive, checked one after the other. */
export class AutoCleanDrives {
  private readonly cleaners = new Map<string, DiskAutoClean>();
  private readonly askedAt = new Map<string, number>();
  private queue: Promise<unknown> = Promise.resolve();

  /** @param d - The watched drives and what one cleaner needs. */
  constructor(private readonly d: DriveCleanDeps) {}

  /** The newest run on any drive. */
  lastRun(): AutoCleanRun | undefined {
    return [...this.cleaners.values()].flatMap((c) => c.lastRun() ?? []).sort((a, b) => b.at - a.at)[0];
  }

  /** Checks every watched drive; a second call waits for the first. */
  check(): Promise<void> {
    const next = this.queue.then(async () => {
      if (!autoCleanSettings(this.d.settings()).on) return;
      for (const drive of await this.d.drives()) await this.cleaner(drive).check().catch(() => undefined);
    });
    this.queue = next.catch(() => undefined);
    return next;
  }

  private cleaner(drive: DriveInfo): DiskAutoClean {
    let c = this.cleaners.get(drive.root);
    if (!c) {
      const one: AutoCleanDeps = { ...this.d, space: () => this.d.space(drive), recs: () => this.recsOf(drive), fix: (recs) => this.d.fix(drive, recs) };
      this.cleaners.set(drive.root, (c = new DiskAutoClean(one, drive.root)));
    }
    return c;
  }

  /** A data drive with no fresh index is scanned first: nothing else indexes it by itself. */
  private async recsOf(drive: DriveInfo): Promise<DiskRec[]> {
    const now = this.d.now?.() ?? Date.now();
    const at = drive.system ? undefined : await this.d.indexAt(drive);
    if (drive.system || (at !== undefined && now - Date.parse(at) < INDEX_MAX_AGE_MS)) return this.d.recs(drive);
    if (now - (this.askedAt.get(drive.root) ?? -Infinity) >= INDEX_MAX_AGE_MS) {
      this.askedAt.set(drive.root, now);
      this.d.scan(drive);
    }
    return [];
  }
}
