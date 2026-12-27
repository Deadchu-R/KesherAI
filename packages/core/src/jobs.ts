import { spawn } from "node:child_process";
import { closeSync, openSync } from "node:fs";
import { appendFile, mkdir, open, readFile, readdir, rm, stat, writeFile } from "node:fs/promises";
import { join } from "node:path";

/**
 * Long jobs (a game build, packaging) that keep running when KesherAI
 * restarts for an update or is closed, and that KesherAI reattaches to
 * afterwards.
 *
 * How others do it: VS Code reconnects its terminals to the still-running
 * processes after a window reload (they live in a separate host process),
 * tmux-based setups keep processes outside the editor entirely, while
 * Claude Code's and Codex's in-progress tasks are killed on restart and only
 * the conversation resumes. KesherAI takes the first way for long jobs: the
 * job runs detached from KesherAI's process, its output goes to a file, and
 * a small record (command, folder, log, process id) lets a later KesherAI
 * find it, follow the log and read how it ended.
 *
 * A job ends with a marker line `__KESHER_EXIT__ <code>` that the wrapper
 * writes to the log, so the exit code is known even when KesherAI was not
 * running when the job finished. A computer that shuts down still stops the
 * job; then {@link JobStore.find} reports it as stopped and the tool runs
 * it again (build tools continue from what was already built).
 */

/** One job's record. */
export interface JobRecord {
  id: string;
  /** What it is, to find it again (e.g. "unreal-package:C:\\proj:android"). */
  key: string;
  file: string;
  args: string[];
  cwd?: string;
  log: string;
  pid?: number;
  startedAt: string;
}

/** A job's state now. */
export interface JobState extends JobRecord {
  state: "running" | "done" | "stopped";
  /** Exit code when done. */
  code?: number;
  /** The log so far. */
  output: string;
}

/** What starting a job needs from the system; tests pass fakes. */
export interface JobSystem {
  platform?: NodeJS.Platform;
  spawn?: typeof spawn;
}

/**
 * Windows: the script that starts a job's cmd with a console that has no window (`CREATE_NO_WINDOW`), so the console
 * programs the job runs share it and none opens its own (a `detached` start has no console at all). It takes the command
 * from the environment (no quoting through PowerShell), prints the new process id and ends. The job is not stopped with
 * KesherAI: the job object Node puts its children in lets their own children break away. PSModulePath is handed on as
 * KesherAI had it (PowerShell changes its own).
 */
export const WIN_LAUNCH = [
  "$ErrorActionPreference = 'Stop'",
  "$i = New-Object System.Diagnostics.ProcessStartInfo",
  "$i.FileName = $env:KESHER_JOB_SHELL",
  "$i.Arguments = $env:KESHER_JOB_ARGS",
  "$i.UseShellExecute = $false",
  "$i.CreateNoWindow = $true",
  "$env:PSModulePath = $env:KESHER_JOB_PSMODULEPATH",
  "Remove-Item Env:KESHER_JOB_SHELL, Env:KESHER_JOB_ARGS, Env:KESHER_JOB_PSMODULEPATH -ErrorAction SilentlyContinue",
  "[Console]::Out.WriteLine([System.Diagnostics.Process]::Start($i).Id)",
].join("; ");

/** How long the Windows launcher may take to say the job's process id. */
const LAUNCH_MS = 30_000;

/**
 * Runs {@link WIN_LAUNCH}.
 *
 * @param start - `spawn` (a fake in tests).
 * @param shell - cmd.exe's path.
 * @param args - Its command line.
 * @param opts - The job's folder, environment and log (named in the error below).
 * @returns The job's process id; undefined when PowerShell could not start it (nothing runs then).
 * @throws Error when it cannot be told whether the job started (starting it again could run it twice).
 */
function launchHidden(start: typeof spawn, shell: string, args: string, opts: { cwd?: string; env: NodeJS.ProcessEnv; log: string }): Promise<number | undefined> {
  return new Promise((resolve, reject) => {
    const env = { ...opts.env, KESHER_JOB_SHELL: shell, KESHER_JOB_ARGS: args, ...(opts.env.PSModulePath ? { KESHER_JOB_PSMODULEPATH: opts.env.PSModulePath } : {}) };
    let child: ReturnType<typeof spawn>;
    try {
      child = start("powershell.exe", ["-NoProfile", "-NonInteractive", "-Command", WIN_LAUNCH], { cwd: opts.cwd, env, windowsHide: true, stdio: ["ignore", "pipe", "ignore"] });
    } catch {
      // Windows throws at once, with no "error" event, when a policy or an antivirus blocks PowerShell.
      return resolve(undefined);
    }
    let out = "";
    let settled = false;
    const unsure = () => new Error("Windows did not say whether the job started. Look at its log before running it again: " + opts.log);
    const settle = (how: () => void) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      // The job inherits this pipe: close our end, so nothing here waits for the job to end.
      child.stdout?.destroy();
      child.unref();
      how();
    };
    const timer = setTimeout(() => settle(() => (child.kill(), reject(unsure()))), LAUNCH_MS);
    child.on("error", () => settle(() => resolve(undefined)));
    child.stdout?.on("data", (d: Buffer) => {
      out += d.toString();
      const m = /^\s*(\d+)\r?\n/.exec(out);
      if (m) settle(() => resolve(Number(m[1])));
    });
    // The id may still be on its way when PowerShell ends.
    child.on("exit", (code) => void setTimeout(() => settle(() => (code ? resolve(undefined) : reject(unsure()))), 1000));
  });
}

/** How long {@link JobStore.start} watches a Windows job's cmd for the proof that it reached the command. */
const BEGIN_MS = 10_000;

/**
 * Whether a Windows job's cmd got to its command. cmd creates `ran` just before running it, so a cmd that is gone
 * without that file never ran it: starting it again cannot run it twice.
 *
 * @param pid - cmd's process id.
 * @param ran - The proof file.
 * @returns False only when the process is gone and the file is not there (a live but slow cmd counts as begun).
 */
async function began(pid: number | undefined, ran: string): Promise<boolean> {
  const there = () => stat(ran).then(() => true, () => false);
  const until = Date.now() + BEGIN_MS;
  for (;;) {
    if (await there()) return true;
    // Looked for again after the process is found gone: it may have written the file in between.
    if (!alive(pid)) return there();
    if (Date.now() > until) return true;
    await new Promise((r) => setTimeout(r, 50));
  }
}

const EXIT = /__KESHER_EXIT__ (-?\d+)\s*$/m;
/** How much of a log's end {@link JobStore.running} reads to find the exit marker (it is the log's last line). */
const TAIL_BYTES = 4096;

/**
 * The last bytes of a file as text ("" when it cannot be read).
 *
 * @param file - The file.
 * @param bytes - How many bytes from its end.
 */
async function tailOf(file: string, bytes: number): Promise<string> {
  const fh = await open(file, "r").catch(() => undefined);
  if (!fh) return "";
  try {
    const { size } = await fh.stat();
    const len = Math.min(size, bytes);
    const buf = Buffer.alloc(len);
    await fh.read(buf, 0, len, size - len);
    return buf.toString("utf8");
  } catch {
    return "";
  } finally {
    await fh.close().catch(() => undefined);
  }
}

/** Whether a process id is alive (signal 0 checks without touching it). */
function alive(pid?: number): boolean {
  if (!pid) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch (err) {
    return (err as NodeJS.ErrnoException).code === "EPERM";
  }
}

/** The jobs kept in one folder (`~/.kesher/jobs`). */
export class JobStore {
  /**
   * @param dir - The folder that keeps the job records and logs.
   * @param sys - In tests: the platform and `spawn`.
   */
  constructor(
    private readonly dir: string,
    private readonly sys: JobSystem = {},
  ) {}

  private recordPath(id: string): string {
    return join(this.dir, `${id}.json`);
  }

  /**
   * Starts a job detached from KesherAI (it keeps running if KesherAI quits).
   * Windows .bat/.cmd files run through cmd.exe; every argument is quoted and
   * arguments with quotes or cmd's special characters are refused. On Windows the job gets a console without a window
   * ({@link WIN_LAUNCH}); when PowerShell cannot do that, it starts detached as before (its programs may show windows).
   * A Windows cmd that ends before it reaches the command is started once more, and the log says so.
   */
  async start(key: string, file: string, args: string[], opts: { cwd?: string; env?: NodeJS.ProcessEnv } = {}): Promise<JobRecord> {
    await mkdir(this.dir, { recursive: true });
    const id = `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
    const log = join(this.dir, `${id}.log`);
    await writeFile(log, `> ${[file, ...args].join(" ")}\n`);
    const start = this.sys.spawn ?? spawn;
    const env = opts.env ?? process.env;
    let pid: number | undefined;
    if ((this.sys.platform ?? process.platform) === "win32") {
      if ([file, ...args, log].some((a) => /["%^&|<>!\r\n]/.test(a))) throw new Error("A path or argument has a character Windows' command line cannot pass safely (\" % ^ & | < > !).");
      // "call": without it, cmd never comes back from a .bat to write the exit marker.
      const line = `${/\.(bat|cmd)$/i.test(file) ? "call " : ""}${[file, ...args].map((a) => `"${a}"`).join(" ")}`;
      // cmd runs the job with its output appended to the log by cmd itself, then writes the exit marker (/v:on:
      // !ERRORLEVEL! is read after the job; "< nul": a batch file's "pause" must not wait for a key in a console nobody
      // sees). A log handle passed from Node only got the batch file's own lines:
      // the programs it started (Unreal's AutomationTool) wrote to the detached job's own hidden console instead.
      // Before the job: the log must open for appending, and the proof file says the job was reached ({@link began}).
      const ran = `${log}.ran`;
      const proof = `type nul >> "${log}" && type nul > "${ran}"`;
      const shell = process.env.ComSpec ?? "cmd.exe";
      const cmd = ["/d", "/v:on", "/s", "/c", `"${proof} && (${line} < nul >> "${log}" 2>&1 & echo __KESHER_EXIT__ !ERRORLEVEL! >> "${log}")"`];
      const launch = async () => {
        const hidden = await launchHidden(start, shell, cmd.join(" "), { cwd: opts.cwd, env, log });
        if (hidden !== undefined) return hidden;
        const child = start(shell, cmd, { cwd: opts.cwd, env, detached: true, windowsHide: true, windowsVerbatimArguments: true, stdio: "ignore" });
        child.unref();
        return child.pid;
      };
      const note = (text: string) => appendFile(log, `KesherAI: ${text}\n`).catch(() => undefined);
      pid = await launch();
      if (!(await began(pid, ran))) {
        await note("Windows' cmd ended before it reached the command; starting it once more.");
        pid = await launch();
        if (!(await began(pid, ran))) await note("cmd ended before it reached the command again; the command did not run.");
      }
    } else {
      const out = openSync(log, "a");
      try {
        const child = start("sh", ["-c", '"$0" "$@"; echo "__KESHER_EXIT__ $?"', file, ...args], { cwd: opts.cwd, env, detached: true, stdio: ["ignore", out, out] });
        child.unref();
        pid = child.pid;
      } finally {
        closeSync(out);
      }
    }
    const rec: JobRecord = { id, key, file, args, cwd: opts.cwd, log, pid, startedAt: new Date().toISOString() };
    await writeFile(this.recordPath(id), JSON.stringify(rec, null, 2));
    return rec;
  }

  /** A job's state, read from its log and process. */
  async state(rec: JobRecord): Promise<JobState> {
    const output = await readFile(rec.log, "utf8").catch(() => "");
    const m = EXIT.exec(output);
    if (m) return { ...rec, state: "done", code: Number(m[1]), output: output.replace(EXIT, "").trimEnd() };
    if (alive(rec.pid)) return { ...rec, state: "running", output };
    // It may have written the marker and exited between reading the log and checking the process: read again.
    const last = await readFile(rec.log, "utf8").catch(() => "");
    const m2 = EXIT.exec(last);
    if (m2) return { ...rec, state: "done", code: Number(m2[1]), output: last.replace(EXIT, "").trimEnd() };
    return { ...rec, state: "stopped", output: last };
  }

  /** The newest job with this key, if any. */
  async find(key: string): Promise<JobState | undefined> {
    return (await this.list()).find((j) => j.key === key);
  }

  /** Every job, newest first. */
  async list(): Promise<JobState[]> {
    return Promise.all((await this.records()).map((r) => this.state(r)));
  }

  /** Every job's record (no log read), newest first. */
  private async records(): Promise<JobRecord[]> {
    const files = (await readdir(this.dir).catch(() => [] as string[])).filter((f) => f.endsWith(".json"));
    const recs: JobRecord[] = [];
    for (const f of files) {
      try {
        recs.push(JSON.parse(await readFile(join(this.dir, f), "utf8")) as JobRecord);
      } catch {
        // a broken record is skipped
      }
    }
    return recs.sort((a, b) => b.startedAt.localeCompare(a.startedAt));
  }

  /**
   * Jobs still running (an update should wait for them). Polled every few seconds (the update's wait list, the
   * install-when-free check), so it never reads whole logs: a job whose process is gone is skipped at once, and a live
   * one is checked for the exit marker in the last {@link TAIL_BYTES} of its log only.
   *
   * @returns The running jobs, newest first, with `output` left empty (read a job's log with {@link JobStore.find}).
   */
  async running(): Promise<JobState[]> {
    const out: JobState[] = [];
    for (const rec of await this.records()) {
      if (!alive(rec.pid)) continue;
      if (EXIT.test(await tailOf(rec.log, TAIL_BYTES))) continue;
      out.push({ ...rec, state: "running", output: "" });
    }
    return out;
  }

  /**
   * Waits until the job ends (or the signal aborts or time runs out), checking
   * every two seconds. If KesherAI quits meanwhile, the job goes on.
   */
  async wait(rec: JobRecord, opts: { timeoutMs: number; signal?: AbortSignal; onOutput?: (text: string) => void }): Promise<JobState> {
    const until = Date.now() + opts.timeoutMs;
    let shown = 0;
    for (;;) {
      // While it runs, only the new end of the log is read (a build's log grows to megabytes); the whole log once at the end.
      if (alive(rec.pid)) {
        const size = (await stat(rec.log).catch(() => ({ size: shown }))).size;
        if (opts.onOutput && size > shown) {
          const fh = await open(rec.log, "r").catch(() => undefined);
          if (fh) {
            const buf = Buffer.alloc(Math.min(size - shown, 256 * 1024));
            await fh.read(buf, 0, buf.length, Math.max(shown, size - buf.length)).catch(() => undefined);
            await fh.close();
            opts.onOutput(buf.toString("utf8"));
          }
          shown = size;
        }
        if (Date.now() > until || opts.signal?.aborted) return this.state(rec);
        await new Promise((r) => setTimeout(r, 2000));
        continue;
      }
      const s = await this.state(rec);
      if (opts.onOutput && Buffer.byteLength(s.output) > shown) opts.onOutput(Buffer.from(s.output).subarray(shown).toString("utf8"));
      if (s.state !== "running" || Date.now() > until || opts.signal?.aborted) return s;
      await new Promise((r) => setTimeout(r, 2000));
    }
  }

  /** Stops a running job and its children. */
  stop(rec: JobRecord): void {
    if (!rec.pid) return;
    if (process.platform === "win32") spawn("taskkill", ["/pid", String(rec.pid), "/T", "/F"], { windowsHide: true });
    else {
      try {
        process.kill(-rec.pid, "SIGTERM");
      } catch {
        // already gone
      }
    }
  }

  /** Removes finished jobs older than a week. */
  async prune(maxAgeMs = 7 * 86_400_000): Promise<void> {
    for (const j of await this.list()) {
      if (j.state !== "running" && Date.now() - Date.parse(j.startedAt) > maxAgeMs) {
        await rm(this.recordPath(j.id), { force: true });
        await rm(j.log, { force: true });
        await rm(`${j.log}.ran`, { force: true });
      }
    }
  }
}
