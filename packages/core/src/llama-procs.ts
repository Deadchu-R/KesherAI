/**
 * Every llama-server running on this computer, with its real memory and who owns it (Roee, 7.12: two llama-servers
 * held 7.3 GB and 3.1 GB while the CPU pool said one 1.8 GB model was loaded). The pool's estimate is not enough: this
 * reads the processes themselves.
 *
 * Who owns a llama-server:
 * - `pool`: the CPU pool's router or instance, or a child the router started for a role;
 * - `kesher`: started by this KesherAI server (the main chat model, the model beside it, the dispatcher's engine…);
 * - `orphan`: its starter is gone (a KesherAI that crashed, was restarted by the supervisor or updated). Nothing will
 *   ever stop it, so it is stopped by itself ({@link reapOrphans}). Only a process whose program is KesherAI's own
 *   llama-server ({@link ClassifyContext.ours}) counts: one the user started from a window that closed is `other`;
 * - `other`: started by another program that still runs (a self-work worker, the user's own llama.cpp). Shown with a
 *   warning and a Stop button, never stopped by itself.
 *
 * Only file names reach the card (never folders), so no personal path leaves the computer.
 */
import { execFile } from "node:child_process";

/** One llama-server process as the system lists it. */
export interface LlamaProc {
  pid: number;
  /** Its starter's pid (0 when unknown). */
  ppid: number;
  /** Memory in RAM now (working set / RSS), MB. */
  rssMb: number;
  /** Windows' private bytes (what Task Manager's "Memory" column follows), MB, when known. */
  privateMb?: number;
  /** Its command line, when the system shows it (read here only; never sent to the card). */
  cmd?: string;
}

/** Who owns a llama-server; see the file's comment. */
export type ProcOwner = "pool" | "kesher" | "orphan" | "other";

/** One llama-server as the Processor card shows it. */
export interface ProcView {
  pid: number;
  rssMb: number;
  privateMb?: number;
  owner: ProcOwner;
  /** The pool's role it serves, when it is a pool model (`router` for the router itself). */
  role?: string;
  /** Its model's file name (no folder), when its command line names one. */
  model?: string;
  /** Who runs it (`CPU pool: chat`, `main chat model`, `task dispatcher`…), when KesherAI knows. */
  who?: string;
  /** Why it was loaded (`chat`, `startup`, `helper: fix x`…), when KesherAI knows. */
  why?: string;
  /** When it was loaded (ms since 1970), when KesherAI knows. */
  since?: number;
}

/** Bytes to whole MB. */
const toMb = (bytes: number) => Math.round(bytes / 1024 ** 2);

/**
 * Parses PowerShell's `Get-CimInstance Win32_Process | Select ProcessId,ParentProcessId,WorkingSetSize,PrivatePageCount,CommandLine | ConvertTo-Json`.
 *
 * @param out - What PowerShell printed (one object or an array; empty when nothing runs).
 * @returns The processes.
 */
export function parseWinProcs(out: string): LlamaProc[] {
  const text = out.trim();
  if (!text) return [];
  let json: unknown;
  try {
    json = JSON.parse(text);
  } catch {
    return [];
  }
  const list = (Array.isArray(json) ? json : [json]) as Array<Record<string, unknown>>;
  return list
    .filter((p) => Number.isInteger(p.ProcessId) && (p.ProcessId as number) > 0)
    .map((p) => ({
      pid: p.ProcessId as number,
      ppid: Number(p.ParentProcessId) || 0,
      rssMb: toMb(Number(p.WorkingSetSize) || 0),
      ...(Number(p.PrivatePageCount) > 0 ? { privateMb: toMb(Number(p.PrivatePageCount)) } : {}),
      ...(typeof p.CommandLine === "string" ? { cmd: p.CommandLine } : {}),
    }));
}

/**
 * Parses `ps -eo pid=,ppid=,rss=,args=` (Linux, macOS), keeping only llama-server.
 *
 * @param out - What ps printed.
 * @returns The llama-server processes.
 */
export function parsePsProcs(out: string): LlamaProc[] {
  const procs: LlamaProc[] = [];
  for (const line of out.split(/\r?\n/)) {
    const m = /^\s*(\d+)\s+(\d+)\s+(\d+)\s+(.+)$/.exec(line);
    if (!m) continue;
    const cmd = m[4]!.trim();
    const exe = cmd.split(/\s+/)[0] ?? "";
    if (!/(^|[\\/])llama-server(\.exe)?$/i.test(exe)) continue;
    procs.push({ pid: Number(m[1]), ppid: Number(m[2]), rssMb: Math.round(Number(m[3]) / 1024), cmd });
  }
  return procs;
}

/** Another way to get Windows' list as `ConvertTo-Json` writes it; undefined from it means "read it yourself". */
export type WinProcsSource = () => Promise<string | undefined>;

let winSource: WinProcsSource | undefined;

/** Sets (or removes) the source asked first on Windows (kesherd-sensors.ts). */
export function setWindowsLlamaSource(next: WinProcsSource | undefined): void {
  winSource = next;
}

/**
 * Lists every llama-server running now (Windows through Win32_Process, elsewhere through ps).
 *
 * @returns The processes; empty when they cannot be read.
 */
export async function listLlamaServers(): Promise<LlamaProc[]> {
  const run = (file: string, args: string[]) =>
    new Promise<string>((done) => execFile(file, args, { windowsHide: true, timeout: 15_000, maxBuffer: 4 * 1024 * 1024 }, (err, out) => done(err ? "" : String(out))));
  if (process.platform === "win32") {
    const given = await winSource?.().catch(() => undefined);
    if (given !== undefined) return parseWinProcs(given);
    const ps = "Get-CimInstance Win32_Process -Filter \"Name='llama-server.exe'\" | Select-Object ProcessId,ParentProcessId,WorkingSetSize,PrivatePageCount,CommandLine | ConvertTo-Json -Compress";
    return parseWinProcs(await run("powershell.exe", ["-NoProfile", "-NonInteractive", "-Command", ps]));
  }
  return parsePsProcs(await run("ps", ["-eo", "pid=,ppid=,rss=,args="]));
}

/**
 * The value after a flag in a command line (`--model x`, `-m x`, `--alias=x`); quoted values keep their spaces.
 *
 * @param cmd - The command line.
 * @param flags - The flag's spellings.
 */
export function argOf(cmd: string, ...flags: string[]): string | undefined {
  const tokens = cmd.match(/"[^"]*"|\S+/g)?.map((t) => t.replace(/^"|"$/g, "")) ?? [];
  for (let i = 0; i < tokens.length; i++) {
    const t = tokens[i]!;
    for (const f of flags) {
      if (t === f) return tokens[i + 1];
      if (t.startsWith(`${f}=`)) return t.slice(f.length + 1);
    }
  }
  return undefined;
}

/** A file name without its folder. */
const fileName = (p: string) => p.split(/[\\/]/).pop() ?? p;

/** What {@link classifyProcs} needs to know. */
export interface ClassifyContext {
  /** This server's pid: what it starts is `kesher`. */
  selfPid: number;
  /** Programs kesherd started for this server: `kesher` too. */
  ownPids?: ReadonlySet<number>;
  /** The pool's own processes (the router, or one per role) by pid → role (`router` for the router). */
  poolPids: ReadonlyMap<number, string>;
  /** Whether a pid is alive. */
  alive: (pid: number) => boolean;
  /** The pool role whose model is this file name, for a router child (undefined when none). */
  roleOfModel?: (file: string) => string | undefined;
  /**
   * Whether a command line runs KesherAI's own llama-server (see {@link ownProgram}). When given, a process whose
   * starter is gone is an `orphan` only when this says yes (or for a child of such a process); otherwise it is `other`,
   * so another program's server is never stopped by itself (scan 07.12). Absent: every starter-less one is an orphan.
   */
  ours?: (cmd: string | undefined) => boolean;
}

/** A path in one form for comparing: forward slashes, no trailing slash, lower case on Windows and macOS. */
function samePath(p: string, platform: NodeJS.Platform): string {
  const t = p.replace(/\\/g, "/").replace(/\/+$/, "");
  return platform === "linux" ? t : t.toLowerCase();
}

/**
 * A test for {@link ClassifyContext.ours}: true when the command line's program is inside one of KesherAI's engine
 * folders (the path the process was started with, quoted or not; a path with spaces works too).
 *
 * @param dirs - KesherAI's engine folders (empty or undefined ones are skipped).
 * @param platform - The platform whose path rules apply (default: this one).
 * @returns The test; an unknown command line (another user's process) is never KesherAI's.
 */
export function ownProgram(dirs: ReadonlyArray<string | undefined>, platform: NodeJS.Platform = process.platform): (cmd: string | undefined) => boolean {
  const roots = dirs.filter((d): d is string => !!d && d.trim().length > 1).map((d) => `${samePath(d.trim(), platform)}/`);
  return (cmd) => {
    if (!cmd || !roots.length) return false;
    const c = samePath(cmd.trim().replace(/^"/, ""), platform);
    return roots.some((r) => c.startsWith(r));
  };
}

/**
 * Sorts the llama-servers by owner (see the file's comment), biggest first.
 *
 * @param procs - From {@link listLlamaServers}.
 * @param c - Who is who.
 */
export function classifyProcs(procs: readonly LlamaProc[], c: ClassifyContext): ProcView[] {
  const byPid = new Map(procs.map((p) => [p.pid, p]));
  // A process's owner by its own starter; a router's child takes its router's owner (walked up, at most a few steps).
  const ownerOf = (p: LlamaProc, depth = 0): ProcOwner => {
    if (c.poolPids.has(p.pid) || c.poolPids.has(p.ppid)) return "pool";
    if (p.ppid === c.selfPid || c.ownPids?.has(p.pid)) return "kesher";
    const parent = byPid.get(p.ppid);
    if (parent && depth < 4) return ownerOf(parent, depth + 1);
    if (p.ppid > 0 && c.alive(p.ppid)) return "other";
    return !c.ours || c.ours(p.cmd) ? "orphan" : "other";
  };
  return procs
    .map((p): ProcView => {
      const modelPath = p.cmd ? argOf(p.cmd, "--model", "-m") : undefined;
      const model = modelPath ? fileName(modelPath) : undefined;
      const alias = p.cmd ? argOf(p.cmd, "--alias", "-a") : undefined;
      const owner = ownerOf(p);
      // The pool's own process by its known role; a router child by its alias, else by its model file.
      const role = c.poolPids.get(p.pid) ?? (c.poolPids.has(p.ppid) ? (alias ?? (model ? c.roleOfModel?.(model) : undefined)) : undefined);
      return { pid: p.pid, rssMb: p.rssMb, ...(p.privateMb !== undefined ? { privateMb: p.privateMb } : {}), owner, ...(role ? { role } : {}), ...(model ? { model } : {}) };
    })
    .sort((a, b) => b.rssMb - a.rssMb);
}

/** Whether a process is alive (EPERM: alive but not ours to signal). */
export function pidAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (err) {
    return (err as NodeJS.ErrnoException).code === "EPERM";
  }
}

/**
 * Stops a process with its children (Windows: `taskkill /T /F`; elsewhere SIGKILL to the process, whose router
 * children then lose their parent and are stopped at the next reap).
 *
 * @param pid - The process.
 */
export function stopProcessTree(pid: number): Promise<void> {
  if (!Number.isInteger(pid) || pid <= 0 || pid === process.pid) return Promise.resolve();
  if (process.platform === "win32") {
    return new Promise((done) => execFile("taskkill", ["/PID", String(pid), "/T", "/F"], { windowsHide: true, timeout: 15_000 }, () => done()));
  }
  try {
    process.kill(pid, "SIGKILL");
  } catch {
    /* gone already */
  }
  return Promise.resolve();
}

/**
 * Stops every orphaned llama-server (see the file's comment): at start-up, after the pool unloads, and every few
 * minutes. A `kesher`, `pool` or `other` process is never touched.
 *
 * @param views - From {@link classifyProcs}.
 * @param stop - Stops one (a test gives its own).
 * @returns The ones stopped.
 */
export async function reapOrphans(views: readonly ProcView[], stop: (pid: number) => Promise<void> = stopProcessTree): Promise<ProcView[]> {
  const orphans = views.filter((v) => v.owner === "orphan");
  // Each one (a router's child may already be gone with its router's tree: stopping it again does nothing).
  for (const v of orphans) await stop(v.pid);
  return orphans;
}
