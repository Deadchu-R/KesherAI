/**
 * Heavy background jobs, off the server's main thread (2026-12, after 0.6.550 answered even `/api/updates` in 11 s
 * right after an install: the first-start cleanup of tens of thousands of old temp folders and the disk scans ran as
 * thousands of file-system callbacks on the same event loop that serves the API).
 *
 * Every job (temp sweep, retention, disk index, big-folder scan, duplicate finder) runs in its own short-lived child process
 * (`heavy-worker.ts`) at a lower priority, one at a time through a queue. The server only forwards a job and waits
 * for its answer, so its event loop stays free whatever the job does. The job functions themselves stay ordinary
 * exported functions of their own modules (the child just calls them), so they are tested and used in-process too.
 *
 * A child process (not a worker thread) because `os.setPriority` on Windows is per process: a thread could only lower
 * the priority of the whole server.
 */
import { fork, type ChildProcess } from "node:child_process";
import { constants, setPriority } from "node:os";
import { fileURLToPath } from "node:url";
import type { DataLayout } from "./data-drive.js";
import type { RetentionKind } from "./retention.js";
import type { IndexProgress, DiskIndex } from "./disk-index.js";
import type { BigFoldersScan, ScanProgress, ScanRoot } from "./big-folders.js";
import type { SweepResult } from "./temp-janitor.js";
import type { DupeProgress, DupeResult } from "./disk-dupes.js";

/** A job and its (JSON-able) inputs. */
export type HeavyJob =
  | { kind: "sweepTemp"; dir?: string; now?: number; maxAgeMs?: number; anyName?: boolean }
  | { kind: "retention"; layout: DataLayout | undefined; kinds?: RetentionKind[]; now?: number }
  | { kind: "diskIndex"; root: string; maxMs?: number; maxEntries?: number; concurrency?: number; mft?: { binary: string; dir: string; watchMinutes?: number } }
  | { kind: "bigFolders"; roots: ScanRoot[]; maxMs?: number; maxDepth?: number }
  | { kind: "dupes"; folders: string[]; minBytes?: number; maxMs?: number };

/** What each job answers. */
export interface HeavyResult {
  sweepTemp: SweepResult;
  retention: Record<RetentionKind, number>;
  diskIndex: DiskIndex;
  bigFolders: BigFoldersScan;
  dupes: DupeResult;
}

/** Progress a job reports (the scans do; the sweeps do not). */
export type HeavyProgress = IndexProgress | ScanProgress | DupeProgress;

/** Messages the child sends to the server. */
export type WorkerMessage = { type: "progress"; progress: HeavyProgress } | { type: "done"; result: unknown } | { type: "error"; message: string };

/** How a job is run: the longer scans get the lowest priority, the cleanups (which free the disk) one step above. */
const PRIORITY: Record<HeavyJob["kind"], number> = {
  sweepTemp: constants.priority.PRIORITY_BELOW_NORMAL,
  retention: constants.priority.PRIORITY_BELOW_NORMAL,
  diskIndex: constants.priority.PRIORITY_LOW,
  bigFolders: constants.priority.PRIORITY_LOW,
  dupes: constants.priority.PRIORITY_LOW,
};

/** The longest a child may run before it is stopped (a hung disk must not hold the queue forever). */
const MAX_RUN_MS = 25 * 60_000;

interface Queued {
  job: HeavyJob;
  onProgress?: (p: HeavyProgress) => void;
  resolve: (v: never) => void;
  reject: (e: Error) => void;
}

const queue: Queued[] = [];
let busy = false;
/** Jobs that are waiting or running, by kind: asking for the same kind again joins the first instead of repeating it. */
const joined = new Map<string, Promise<unknown>>();

/** The child's script: the TypeScript file when the server runs from source (tsx), the built one otherwise. */
function workerFile(): string {
  const ts = import.meta.url.endsWith(".ts");
  return fileURLToPath(new URL(ts ? "./heavy-worker.ts" : "./heavy-worker.js", import.meta.url));
}

/** Flags the child needs to load its script the same way as this process (they take a value, as `--x v` or `--x=v`). */
const LOADER_FLAGS = new Set(["--import", "--require", "-r", "--loader", "--experimental-loader", "--conditions", "-C"]);

/**
 * The child's Node flags: only the loader ones (`--import`, `--require`, `--loader`, `--conditions`), each once.
 * Inheriting all of `process.execArgv` broke the child under Node 26's test runner, which hands its test processes a
 * long list with a stray `file:///…` value and inspector and test flags; the child then failed to start ("ended early
 * (code 1)"). Inside the installed app the list is empty, so nothing changes there.
 *
 * @param argv - This process's flags (`process.execArgv`).
 * @returns The flags for the child (each flag, then its value).
 */
export function childExecArgv(argv: readonly string[]): string[] {
  const out: string[] = [];
  const seen = new Set<string>();
  const keep = (flag: string, value: string) => {
    const key = `${flag}\u0000${value}`;
    if (seen.has(key)) return;
    seen.add(key);
    out.push(flag, value);
  };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i]!;
    const eq = a.indexOf("=");
    const flag = eq > 0 ? a.slice(0, eq) : a;
    if (!LOADER_FLAGS.has(flag)) continue;
    if (eq > 0) keep(flag, a.slice(eq + 1));
    else if (i + 1 < argv.length && !argv[i + 1]!.startsWith("-")) keep(flag, argv[++i]!);
  }
  return out;
}

/** Runs one job in a child process and answers with its result. */
function runChild(q: Queued): Promise<unknown> {
  return new Promise((resolve, reject) => {
    // Inside the desktop app `process.execPath` is Electron: ELECTRON_RUN_AS_NODE makes it behave as plain Node.
    const child: ChildProcess = fork(workerFile(), [], {
      env: { ...process.env, ...(process.versions.electron ? { ELECTRON_RUN_AS_NODE: "1" } : {}) },
      execArgv: childExecArgv(process.execArgv),
      stdio: ["ignore", "ignore", "ignore", "ipc"],
      windowsHide: true,
    });
    let settled = false;
    const finish = (fn: () => void) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      fn();
      if (child.exitCode === null && !child.killed) child.kill();
    };
    const timer = setTimeout(() => finish(() => reject(new Error("The background job took too long and was stopped."))), MAX_RUN_MS);
    timer.unref?.();
    try {
      if (child.pid) setPriority(child.pid, PRIORITY[q.job.kind]);
    } catch {
      // No right to change the priority: the job still runs, at the normal one.
    }
    child.on("message", (m: WorkerMessage) => {
      if (m.type === "progress") q.onProgress?.(m.progress);
      else if (m.type === "done") finish(() => resolve(m.result));
      else finish(() => reject(new Error(m.message)));
    });
    child.once("error", (e) => finish(() => reject(e)));
    child.once("exit", (code) => finish(() => reject(new Error(`The background job ended early (code ${code}).`))));
    child.send(q.job);
  });
}

/** Starts the next waiting job when none runs. */
function pump(): void {
  if (busy) return;
  const q = queue.shift();
  if (!q) return;
  busy = true;
  runChild(q)
    .then((r) => q.resolve(r as never), q.reject)
    .finally(() => {
      busy = false;
      pump();
    });
}

/**
 * Runs a heavy job off the main thread, after the jobs queued before it (never two at once). Asking for a kind that is
 * already waiting or running returns that job's answer (its progress goes to the first asker only).
 *
 * @param job - What to run, with its inputs.
 * @param o.onProgress - Called (about once a second) with the scan's progress.
 * @param o.urgent - Goes to the front of the waiting jobs (a drive that ran out of room); a running job is not stopped.
 * @returns The job's result; rejects when the child failed or took longer than 25 minutes.
 */
export function runHeavy<K extends HeavyJob["kind"]>(job: Extract<HeavyJob, { kind: K }>, o: { onProgress?: (p: HeavyProgress) => void; urgent?: boolean } = {}): Promise<HeavyResult[K]> {
  const key = job.kind;
  const existing = joined.get(key);
  if (existing) return existing as Promise<HeavyResult[K]>;
  const p = new Promise<HeavyResult[K]>((resolve, reject) => {
    const q: Queued = { job, ...(o.onProgress ? { onProgress: o.onProgress } : {}), resolve: resolve as (v: never) => void, reject };
    if (o.urgent) queue.unshift(q);
    else queue.push(q);
    pump();
  }).finally(() => joined.delete(key));
  joined.set(key, p);
  return p;
}

/** How many jobs wait or run (tests and PC Health). */
export function heavyQueueLength(): number {
  return queue.length + (busy ? 1 : 0);
}
