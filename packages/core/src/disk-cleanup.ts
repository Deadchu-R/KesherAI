/**
 * Automatic cleanup when a drive KesherAI uses fills up (Roee, 18.12.2026: agents and checkpoints were paused under
 * 20 GB free and someone had to empty the Recycle Bin by hand; "we need an automation for this").
 *
 * When the free space on the watched drive drops under a threshold (default 25 GB, a bit above the 20 GB
 * {@link PAUSE_BELOW} line in drive-guard.ts), it:
 * 1. empties the Recycle Bin,
 * 2. sweeps KesherAI's own temp items older than 30 minutes (temp-janitor.ts `runTempJanitor`),
 * 3. sweeps the worktrees folder with a low-space sweep (session-worktrees.ts `sweepWorktrees`: finished and pushed
 *    worktrees, plus leftover folders git no longer knows), and
 * 4. cleans the coding checkpoints that are not open or live (checkpoints.ts `cleanup`).
 *
 * The paused agents and checkpoints resume by themselves through the existing low-space guard (drive-guard.ts): when
 * free space is back over its resume line, `update()` lets them start again.
 *
 * Never touched (see the never-delete rules, {@link isNeverDeleteName}): Roee's own files, models in use, the worktrees
 * of open or running tasks (sweepWorktrees removes a finished one only when no task holds it), and anything outside the
 * paths above.
 *
 * Off until the person turns it on (the disk manager on the Health page, also from the phone). At most once every hour;
 * `dry-run` only lists what would be removed.
 */
import { statfs } from "node:fs/promises";
import { tmpdir } from "node:os";

/** Below this many GB free the cleanup starts (a bit above the 20 GB pause line). */
export const CLEANUP_BELOW_GB = 25;
/** At most one cleanup per hour, even when the drive stays under the threshold. */
export const CLEANUP_EVERY_MS = 60 * 60_000;
/** The drive the cleanup watches (the same drive the guard watches: the system temp folder). */
export const CLEANUP_DRIVE = tmpdir().replace(/^([A-Za-z]):.*$/, "$1:");

/** The person's settings (config `diskCleanup`). */
export interface CleanupSettings {
  /** Off unless true. */
  on?: boolean;
  /** Start cleaning when free space is under this many GB (default 25). */
  minGB?: number;
}

/** One item a cleanup (or a dry run) listed. */
export interface CleanupItem {
  /** What it is: `recycle-bin`, `temp`, `worktree` or `checkpoint`. */
  kind: "recycle-bin" | "temp" | "worktree" | "checkpoint";
  /** A short, non-personal description (a count, a folder name under the worktrees root, or the checkpoint count). */
  what: string;
  /** Bytes it takes (0 when unknown). */
  bytes: number;
}

/** What one cleanup did (or would do in a dry run). */
export interface CleanupReport {
  at: number;
  dry: boolean;
  drive: string;
  freeBefore: number;
  freeAfter: number;
  items: CleanupItem[];
  failed: string[];
}

/** The pieces the cleanup runs (all injectable for the tests). */
export interface CleanupDeps {
  /** Free and total bytes of the watched drive. */
  space(): Promise<{ free: number; total: number }>;
  /** The Recycle Bin's size and item count; `empty` returns true when it emptied it. */
  recycleBin(): Promise<{ bytes: number; items: number }>;
  emptyRecycleBin(): Promise<boolean>;
  /** Sweeps KesherAI's own temp items; returns what it freed and what it removed. */
  temp(nowMs: number): Promise<{ bytes: number; removed: string[] }>;
  /** Sweeps the worktrees folder; returns what it removed. */
  worktrees(o: { minFreeGB: number; nowMs: number }): Promise<{ path: string; bytes: number }[]>;
  /** Cleans checkpoints that are not open or live; returns what it freed and the number of checkpoints removed. */
  checkpoints(live: () => Iterable<string>): Promise<{ freed: number; removed: number }>;
  /** Logs one line of what happened. */
  log(line: string): void;
  /** Tells the person (phone and desktop). */
  notify(title: string, body: string): Promise<void>;
}

/**
 * Whether a cleanup should start now.
 *
 * @param freeBytes - Free space on the watched drive in bytes.
 * @param s - The person's settings.
 * @returns True when it is on and the drive is under the threshold (default 25 GB).
 */
export function cleanupDue(freeBytes: number, s: CleanupSettings): boolean {
  if (s.on !== true) return false;
  const minGB = s.minGB ?? CLEANUP_BELOW_GB;
  return freeBytes < minGB * 1024 ** 3;
}

/**
 * The never-delete rule for a folder under the worktrees root: only folders KesherAI itself made (its worktree
 * naming) are ever candidates; the live and busy ones stay (the sweep skips a folder a task holds).
 *
 * @param name - A folder name directly under the worktrees root.
 * @returns True when KesherAI may remove it in a low-space sweep.
 */
export function isKesherWorktreeName(name: string): boolean {
  // Session and task worktrees are named `gcli-…`, `codex-r-…`, `claude-…`, `kesher-…` (session-worktrees.ts).
  return /^(?:g?cli|codex|claude|antigravity|opencode|ghostcli|gemini|local|opus|kesher)[-/]/.test(name) || name.startsWith("kesher-");
}

/** The cleanup itself: checks the threshold, then runs the steps in order, logging everything it frees. */
export class DiskCleanup {
  private lastAt = 0;
  private running: Promise<CleanupReport> | undefined;

  constructor(private readonly d: CleanupDeps) {}

  /**
   * Runs the cleanup when it is due. One run at a time and at most once an hour.
   *
   * @param o.dry - List what would be removed and remove nothing.
   * @returns The report, or why nothing ran (`"off"`, `"not-low"`, `"too-soon"`).
   */
  async run(o: { dry?: boolean; now?: number } = {}): Promise<{ report?: CleanupReport; why?: string }> {
    if (this.running) return { why: "busy" };
    const now = o.now ?? Date.now();
    if (!o.dry && !cleanupDue((await this.d.space().catch(() => ({ free: 0, total: 1 }))).free, this.settings())) return { why: "off" };
    if (!o.dry && now - this.lastAt < CLEANUP_EVERY_MS) return { why: "too-soon" };
    this.running = this.runAll(!!o.dry, now).finally(() => {
      this.running = undefined;
    });
    const report = await this.running;
    if (!o.dry) this.lastAt = now;
    return { report };
  }

  /** The settings the running server passes (the tests use `withSettings`). */
  settings(): CleanupSettings {
    return {};
  }

  /** Replaces the settings the cleanup checks. */
  withSettings(s: CleanupSettings): this {
    this.settingsFn = () => s;
    return this;
  }

  private settingsFn: () => CleanupSettings = () => this.settings();

  private async runAll(dry: boolean, now: number): Promise<CleanupReport> {
    const items: CleanupItem[] = [];
    const failed: string[] = [];
    const spaceBefore = await this.d.space().catch(() => undefined);
    // 1. The Recycle Bin (the manual step Roee did on 18.12).
    try {
      const bin = await this.d.recycleBin();
      if (bin.bytes > 0 || bin.items > 0) {
        items.push({ kind: "recycle-bin", what: `${bin.items} items in the Recycle Bin`, bytes: bin.bytes });
        if (!dry && !(await this.d.emptyRecycleBin())) failed.push("recycle-bin");
      }
    } catch {
      failed.push("recycle-bin");
    }
    // 2. KesherAI's own temp items older than 30 minutes.
    try {
      const t = await this.d.temp(now);
      if (t.removed.length) items.push({ kind: "temp", what: `${t.removed.length} KesherAI temp items over 30 minutes old`, bytes: t.bytes });
    } catch {
      failed.push("temp");
    }
    // 3. The worktrees folder: finished and pushed worktrees and leftovers git no longer knows.
    try {
      const gone = await this.d.worktrees({ minFreeGB: 0, nowMs: now });
      for (const w of gone) items.push({ kind: "worktree", what: w.path, bytes: w.bytes });
    } catch {
      failed.push("worktrees");
    }
    // 4. Checkpoints that are not open or live.
    try {
      const c = await this.d.checkpoints(() => []);
      if (c.removed) items.push({ kind: "checkpoint", what: `${c.removed} checkpoints not open in a chat`, bytes: c.freed });
    } catch {
      failed.push("checkpoints");
    }
    const spaceAfter = dry ? spaceBefore : await this.d.space().catch(() => undefined);
    const report: CleanupReport = { at: now, dry, drive: CLEANUP_DRIVE, freeBefore: spaceBefore?.free ?? 0, freeAfter: spaceAfter?.free ?? 0, items, failed };
    this.d.log(`[disk-cleanup] ${dry ? "dry run" : "cleanup"}: ${items.length} items, freed about ${mb(report.freeBefore - report.freeAfter) || `${items.length} listed`}${failed.length ? `; failed: ${failed.join(", ")}` : ""}`);
    if (items.length) await this.d.notify(dry ? "🧹 ניקוי אוטומטי: בדיקה בלבד" : "🧹 ניקוי אוטומטי", items.map((x) => `${x.what} (${mb(x.bytes) || "?"})`).join("\n").slice(0, 400)).catch(() => undefined);
    return report;
  }
}

const mb = (bytes: number): string => (bytes > 0 ? `${(bytes / 1048576).toFixed(0)} MB` : "");

/** The default space reader: the free and total bytes of one drive (Windows: by its letter). */
export function driveSpace(letter: string): Promise<{ free: number; total: number }> {
  return (async () => {
    const st = await statfs(`${letter}\\`);
    return { free: st.bavail * st.bsize, total: st.blocks * st.bsize };
  })();
}