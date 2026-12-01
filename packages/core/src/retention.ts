/**
 * The retention policy, in one place: how long and how much of each kind of KesherAI-made data stays. The janitor
 * ({@link runRetention}) applies it at start and then every hour (temp) / every day (the rest), and PC Health shows
 * what it freed. Added after drive C filled up with temp leftovers and checkpoints (2026-12).
 *
 * The coding checkpoints keep their own cleanup (checkpoints.ts: git stores are not safe to delete file by file); the
 * rule here is the default for its settings (`config.checkpoints`). Research and chat test leftovers keep the rules of
 * their own modules (they are listed in {@link RETENTION} for the record).
 */
import { lstat, readdir, rm } from "node:fs/promises";
import { join } from "node:path";
import { runHeavy } from "./heavy-jobs.js";
import { mapLimit, removeTree, SWEEP_CONCURRENCY, sweepTemp, walk, type SweepResult } from "./temp-janitor.js";
import type { DataLayout } from "./data-drive.js";
import { systemTempDir } from "./data-drive.js";

const HOUR = 3600_000;
const DAY = 24 * HOUR;
const GB = 1024 ** 3;
const MB = 1024 ** 2;

/** The kinds of data and their limits. `maxAgeMs`: older than this goes; `maxBytes`: above this the oldest go first. */
export const RETENTION = {
  /** Agent, task and worker temp. */
  temp: { maxAgeMs: 2 * HOUR },
  /** A test run's temp folder: gone when the run ends (tools/test-tmp.mjs); a killed run's folder goes at the next sweep. */
  testTemp: { maxAgeMs: 0 },
  /** Coding checkpoints: the defaults of `config.checkpoints` (cleaned by checkpoints.ts). */
  checkpoints: { maxAgeMs: 7 * DAY, maxBytes: 5 * GB },
  /** Download cache. */
  downloads: { maxAgeMs: 30 * DAY },
  /** Logs and archives. */
  logs: { maxAgeMs: 14 * DAY, maxBytes: 500 * MB },
  /** Update installers: deleted once the update succeeded (a day's grace for a failed one to be retried). */
  installers: { maxAgeMs: DAY },
} as const;

/** A kind {@link runRetention} cleans itself. */
export type RetentionKind = "temp" | "testTemp" | "downloads" | "logs" | "installers";

/**
 * Whether a name is a test run's temp folder (`kesher-test-<pid>-…`), and whose.
 *
 * @param name - A top-level name in a temp folder.
 * @returns The process id, or undefined for another name.
 */
export function testFolderPid(name: string): number | undefined {
  const m = /^kesher-test-(\d+)-/.exec(name);
  return m ? Number(m[1]) : undefined;
}

/** Whether a process is alive (signal 0 only checks). */
export function pidAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (e) {
    return (e as { code?: string }).code === "EPERM";
  }
}

/** What {@link sweepOldest} did. */
export type Swept = Pick<SweepResult, "removed" | "bytes" | "failed">;

/**
 * Applies an age and size rule to the top-level items of a folder: items not changed for `maxAgeMs` go, then, while
 * the rest is above `maxBytes`, the oldest go. Links are never followed or deleted.
 *
 * @param dir - The folder.
 * @param rule - The limits.
 * @param o.now - The time now (tests give their own).
 * @param o.rmFn - The delete (tests give their own).
 */
export async function sweepOldest(dir: string, rule: { maxAgeMs?: number; maxBytes?: number }, o: { now?: number; rmFn?: (p: string) => Promise<void> } = {}): Promise<Swept> {
  const now = o.now ?? Date.now();
  const out: Swept = { removed: [], bytes: 0, failed: [] };
  const items: Array<{ name: string; path: string; newest: number; bytes: number }> = [];
  for (const name of await readdir(dir).catch(() => [] as string[])) {
    const path = join(dir, name);
    const st = await lstat(path).catch(() => undefined);
    if (!st || st.isSymbolicLink() || !(st.isFile() || st.isDirectory())) continue;
    const w = await walk(path, st.mtimeMs, st.isFile() ? st.size : 0);
    items.push({ name, path, newest: w.newest, bytes: w.bytes });
  }
  items.sort((a, b) => a.newest - b.newest);
  let total = items.reduce((n, i) => n + i.bytes, 0);
  for (const i of items) {
    const tooOld = rule.maxAgeMs !== undefined && now - i.newest >= rule.maxAgeMs;
    const tooBig = rule.maxBytes !== undefined && total > rule.maxBytes;
    if (!tooOld && !tooBig) continue;
    try {
      await removeTree(i.path, o.rmFn ? { rmFn: o.rmFn } : {});
      out.removed.push(i.name);
      out.bytes += i.bytes;
      total -= i.bytes;
    } catch {
      out.failed.push(i.name);
    }
  }
  return out;
}

/** What the janitor freed, by kind, since this app started (PC Health shows it). */
export interface RetentionStatus {
  at?: string;
  freed: Record<RetentionKind, number>;
}

const status: RetentionStatus = { freed: { temp: 0, testTemp: 0, downloads: 0, logs: 0, installers: 0 } };

/** What retention freed so far. */
export function retentionStatus(): RetentionStatus {
  return { ...(status.at ? { at: status.at } : {}), freed: { ...status.freed } };
}

/**
 * One retention run.
 *
 * @param layout - The data layout (its folders are cleaned; on another drive the system's temp is cleaned too).
 * @param o.kinds - Which kinds (default: all; the hourly run asks for the temp kinds only).
 * @param o.now - The time now (tests).
 * @param o.alive - Whether a process is alive (tests).
 * @returns Bytes freed per kind in this run.
 */
export async function runRetention(layout: DataLayout | undefined, o: { kinds?: RetentionKind[]; now?: number; alive?: (pid: number) => boolean } = {}): Promise<Record<RetentionKind, number>> {
  const want = new Set<RetentionKind>(o.kinds ?? ["temp", "testTemp", "downloads", "logs", "installers"]);
  const freed: Record<RetentionKind, number> = { temp: 0, testTemp: 0, downloads: 0, logs: 0, installers: 0 };
  const now = o.now ?? Date.now();
  const alive = o.alive ?? pidAlive;
  const own = layout && !layout.onSystemDrive ? layout.tmp : undefined;
  if (want.has("testTemp")) {
    for (const dir of new Set([own, systemTempDir()].filter((d): d is string => !!d))) {
      const dead = (await readdir(dir).catch(() => [] as string[])).filter((name) => {
        const pid = testFolderPid(name);
        return pid !== undefined && pid !== process.pid && !alive(pid);
      });
      // A few at a time: a killed test run can leave thousands.
      await mapLimit(dead, SWEEP_CONCURRENCY, async (name) => {
        const w = await walk(join(dir, name), 0, 0).catch(() => undefined);
        await rm(join(dir, name), { recursive: true, force: true }).then(() => (freed.testTemp += w?.bytes ?? 0), () => undefined);
      });
    }
  }
  if (want.has("temp")) {
    // KesherAI's own temp folder: everything old goes. The system's temp: only KesherAI's own names (other programs'
    // files are never touched).
    if (own) freed.temp += (await sweepTemp({ dir: own, now, maxAgeMs: RETENTION.temp.maxAgeMs, anyName: true })).bytes;
    freed.temp += (await sweepTemp({ dir: systemTempDir(), now, maxAgeMs: RETENTION.temp.maxAgeMs })).bytes;
  }
  if (layout) {
    if (want.has("downloads")) freed.downloads += (await sweepOldest(layout.downloads, RETENTION.downloads, { now })).bytes;
    if (want.has("logs")) freed.logs += (await sweepOldest(layout.logs, RETENTION.logs, { now })).bytes;
    if (want.has("installers")) freed.installers += (await sweepOldest(layout.installers, RETENTION.installers, { now })).bytes;
  }
  recordRetention(freed, now);
  return freed;
}

/** Adds a run's result to {@link retentionStatus} (the server does it for runs that happened in the child process). */
function recordRetention(freed: Record<RetentionKind, number>, now: number): void {
  for (const k of Object.keys(freed) as RetentionKind[]) status.freed[k] += freed[k];
  status.at = new Date(now).toISOString();
}

/**
 * {@link runRetention} in a low-priority child process (heavy-jobs.ts): the server's event loop stays free while tens of
 * thousands of old folders are deleted. The result lands in {@link retentionStatus} here.
 *
 * @param layout - The data layout.
 * @param kinds - Which kinds (default: all).
 */
export async function runRetentionOffThread(layout: DataLayout | undefined, kinds?: RetentionKind[]): Promise<Record<RetentionKind, number>> {
  const freed = await runHeavy({ kind: "retention", layout, ...(kinds ? { kinds } : {}) });
  recordRetention(freed, Date.now());
  return freed;
}

/**
 * Starts the janitor's retention: a full run 90 seconds after start, the temp kinds every hour and everything once a
 * day. Timers do not keep the app alive.
 *
 * @param layout - The data layout.
 * @param log - Where a run that freed something is reported.
 * @returns Stops the timers.
 */
export function startRetention(layout: DataLayout | undefined, log: (line: string) => void): () => void {
  let running = false;
  const run = (kinds?: RetentionKind[]) => {
    if (running) return;
    running = true;
    void runRetentionOffThread(layout, kinds)
      .then((f) => {
        const total = Object.values(f).reduce((a, b) => a + b, 0);
        if (total) log(`[retention] freed ${(total / MB).toFixed(0)} MB (${Object.entries(f).filter(([, v]) => v).map(([k, v]) => `${k} ${(v / MB).toFixed(0)}`).join(", ")})`);
      })
      .catch(() => undefined)
      .finally(() => (running = false));
  };
  const first = setTimeout(() => run(), 90_000);
  const hourly = setInterval(() => run(["temp", "testTemp"]), HOUR);
  const daily = setInterval(() => run(), DAY);
  for (const t of [first, hourly, daily]) t.unref?.();
  return () => (clearTimeout(first), clearInterval(hourly), clearInterval(daily));
}

/** A temp item that outlived its task. */
export interface Leftover {
  name: string;
  bytes: number;
}

/**
 * What KesherAI's temp folders hold that nothing is working in: items quiet for `minAgeMs` (default 10 minutes). The
 * after-task check of the task inbox flags them (the janitor deletes them after 2 hours). Nothing is deleted here.
 *
 * @param layout - The data layout (its temp folder is looked at, with the system's).
 * @param o.minAgeMs - How long an item must be quiet.
 * @param o.now - The time now (tests).
 * @param o.isOwn - Whether a name in the system temp is KesherAI's (default: `kesher-` names).
 */
export async function findLeftovers(layout: DataLayout | undefined, o: { minAgeMs?: number; now?: number; isOwn?: (name: string) => boolean } = {}): Promise<Leftover[]> {
  const now = o.now ?? Date.now();
  const min = o.minAgeMs ?? 10 * 60_000;
  const isOwn = o.isOwn ?? ((n: string) => /^kesher-/i.test(n) && !/^kesher-test-/.test(n));
  const dirs: Array<{ dir: string; any: boolean }> = [{ dir: systemTempDir(), any: false }];
  if (layout && !layout.onSystemDrive) dirs.push({ dir: layout.tmp, any: true });
  const out: Leftover[] = [];
  for (const { dir, any } of dirs) {
    for (const name of await readdir(dir).catch(() => [] as string[])) {
      if (!any && !isOwn(name)) continue;
      const st = await lstat(join(dir, name)).catch(() => undefined);
      if (!st || st.isSymbolicLink()) continue;
      const w = await walk(join(dir, name), st.mtimeMs, st.isFile() ? st.size : 0);
      if (now - w.newest >= min) out.push({ name, bytes: w.bytes });
    }
  }
  return out;
}
