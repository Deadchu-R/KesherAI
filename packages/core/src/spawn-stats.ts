/**
 * A tiny counter of child processes (Roee, 05.12): one line a minute in main.log says how many programs KesherAI
 * started and which, so a slow PC shows its cause (0.6.572: git, PowerShell and pnpm spawns by the hundreds).
 * It wraps Node's own spawn functions once, so every part of the app is counted without changing its code.
 *
 * The same wrapper (06.12) also:
 * - starts background programs (git, coding agents, package installs, PowerShell probes) at below-normal priority, so
 *   a burst of them never takes the CPU from the app, the game or the local model ({@link lowPriorityCategory});
 * - writes `[perf] git op=<command> ms=N` for every git run that took 300 ms or more (`sync=1` when it blocked the
 *   server's thread), at most 20 lines a minute, so main.log names the slow git work by itself.
 */
import childProcess, { type ChildProcess } from "node:child_process";
import { syncBuiltinESMExports } from "node:module";
import { constants, setPriority } from "node:os";
import { promisify } from "node:util";

/**
 * Names the kind of a program start: `git:<command>`, `powershell`, `pnpm`, or the program's own name.
 *
 * @param command - The program (a path or a name; for `exec` the whole command line).
 * @param args - Its arguments, when it has a list.
 * @returns A short category name.
 */
export function spawnCategory(command: string, args: readonly unknown[] = []): string {
  // With an argument list the command is the program alone (its path may hold spaces); `exec` gets a whole line.
  const first = args.length ? command.trim() : (command.trim().match(/^"[^"]*"|^\S+/)?.[0] ?? "");
  const prog = (first.replace(/^"|"$/g, "").split(/[\\/]/).pop() ?? "").toLowerCase().replace(/\.(exe|cmd|bat)$/, "");
  if (prog === "powershell" || prog === "pwsh") return "powershell";
  if (prog !== "git") return prog || "other";
  const rest = args.length ? args.map(String) : command.trim().replace(/^"[^"]*"|^\S+/, "").trim().split(/\s+/);
  // Skip git's own options (`-c name=value`, `-C dir`) to find the command.
  for (let i = 0; i < rest.length; i++) {
    if (rest[i] === "-c" || rest[i] === "-C") i++;
    else if (!rest[i]!.startsWith("-")) return `git:${rest[i]}`;
  }
  return "git";
}

/** Counts by category over one minute. */
export class SpawnStats {
  private counts = new Map<string, number>();

  /** Counts one program start. */
  note(category: string): void {
    this.counts.set(category, (this.counts.get(category) ?? 0) + 1);
  }

  /**
   * The line for the minute that ended, and a fresh count; undefined when nothing started.
   *
   * @param top - How many categories to list (the biggest).
   */
  flush(top = 8): string | undefined {
    const rows = [...this.counts].sort((a, b) => b[1] - a[1]);
    this.counts = new Map();
    if (!rows.length) return undefined;
    const total = rows.reduce((n, r) => n + r[1], 0);
    return `[perf] spawns/min=${total} top=${rows[0]![0]} ${rows.slice(0, top).map(([k, v]) => `${k}=${v}`).join(" ")}`;
  }
}

const stats = new SpawnStats();
let installed = false;
/** Where the slow-git lines go (set by {@link installSpawnStats}). */
let perfLog: (line: string) => void = () => undefined;
let slowLines = 0;
/** A git run this long or longer gets its own line. */
export const SLOW_GIT_MS = 300;
const SLOW_LINES_PER_MIN = 20;

/** Programs that run in the background and so start at below-normal priority (never the local model's server). */
const LOW = new Set(["agy", "opencode", "claude", "gemini", "pnpm", "npm", "yarn", "powershell"]);

/**
 * Whether a program of this kind runs at below-normal priority: every git run and the background programs.
 *
 * @param category - From {@link spawnCategory}.
 */
export function lowPriorityCategory(category: string): boolean {
  return category === "git" || category.startsWith("git:") || LOW.has(category);
}

/**
 * The line for one slow git run, or undefined when it was quick.
 *
 * @param category - `git:<command>`.
 * @param ms - How long it took.
 * @param sync - Whether it blocked the server's thread (a `*Sync` call).
 */
export function slowGitLine(category: string, ms: number, sync: boolean): string | undefined {
  if (ms < SLOW_GIT_MS || !(category === "git" || category.startsWith("git:"))) return undefined;
  return `[perf] git op=${category.slice(4) || "git"} ms=${Math.round(ms)}${sync ? " sync=1" : ""}`;
}

function noteGitTime(category: string, ms: number, sync: boolean): void {
  const line = slowGitLine(category, ms, sync);
  if (line && slowLines++ < SLOW_LINES_PER_MIN) perfLog(line);
}

/** Lowers a just-started child's priority (it may have ended already, or the system may refuse: then it stays). */
function lower(child: ChildProcess): void {
  if (!child.pid) return;
  try {
    setPriority(child.pid, constants.priority.PRIORITY_BELOW_NORMAL);
  } catch {
    /* ended already, or not allowed */
  }
}

/** Counts one start by hand (for code that spawns through a function this module did not wrap). */
export function noteSpawn(category: string): void {
  stats.note(category);
}

/**
 * Wraps `spawn`, `execFile`, `exec` and their sync forms (once) and logs the counts every minute; also lowers
 * background programs' priority and logs slow git runs (see the top of this file).
 *
 * @param log - Where the line goes (main.log through the console).
 * @param everyMs - How often (default one minute); the timer never keeps the process alive.
 * @returns Stops the timer (tests).
 */
export function installSpawnStats(log: (line: string) => void = (l) => console.info(l), everyMs = 60_000): () => void {
  perfLog = log;
  if (!installed) {
    installed = true;
    const cp = childProcess as unknown as Record<string, (...a: unknown[]) => unknown>;
    for (const name of ["spawn", "spawnSync", "execFile", "execFileSync", "exec", "execSync", "fork"]) {
      const orig = cp[name];
      if (typeof orig !== "function") continue;
      const sync = name.endsWith("Sync");
      const wrapped = function (this: unknown, ...a: unknown[]) {
        let cat = "other";
        try {
          cat = spawnCategory(String(a[0] ?? ""), Array.isArray(a[1]) ? (a[1] as unknown[]) : []);
          noteSpawn(cat);
        } catch {
          /* counting never breaks a start */
        }
        const t0 = performance.now();
        const out = orig.apply(this, a);
        try {
          if (sync) noteGitTime(cat, performance.now() - t0, true);
          else if (out && typeof (out as ChildProcess).once === "function") {
            const child = out as ChildProcess;
            if (lowPriorityCategory(cat)) lower(child);
            if (cat.startsWith("git")) child.once("exit", () => noteGitTime(cat, performance.now() - t0, false));
          }
        } catch {
          /* measuring never breaks a start */
        }
        return out;
      };
      // `promisify(execFile)` must keep answering { stdout, stderr } for modules loaded after this wrapper.
      const custom = (orig as unknown as Record<symbol, unknown>)[promisify.custom];
      if (custom) Object.defineProperty(wrapped, promisify.custom, { value: custom });
      cp[name] = wrapped;
    }
    syncBuiltinESMExports();
  }
  const timer = setInterval(() => {
    slowLines = 0;
    const line = stats.flush();
    if (line) log(line);
  }, everyMs);
  timer.unref();
  return () => clearInterval(timer);
}

/** The current counts as a line (tests, diagnostics); resets them. */
export function flushSpawnStats(): string | undefined {
  return stats.flush();
}
