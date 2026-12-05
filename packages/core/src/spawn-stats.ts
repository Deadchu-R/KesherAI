/**
 * A tiny counter of child processes (Roee, 05.12): one line a minute in main.log says how many programs KesherAI
 * started and which, so a slow PC shows its cause (0.6.572: git, PowerShell and pnpm spawns by the hundreds).
 * It wraps Node's own spawn functions once, so every part of the app is counted without changing its code.
 */
import childProcess from "node:child_process";
import { syncBuiltinESMExports } from "node:module";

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
    return `[perf] spawns/min=${total} ${rows.slice(0, top).map(([k, v]) => `${k}=${v}`).join(" ")}`;
  }
}

const stats = new SpawnStats();
let installed = false;

/** Counts one start by hand (for code that spawns through a function this module did not wrap). */
export function noteSpawn(category: string): void {
  stats.note(category);
}

/**
 * Wraps `spawn`, `execFile`, `exec` and their sync forms (once) and logs the counts every minute.
 *
 * @param log - Where the line goes (main.log through the console).
 * @param everyMs - How often (default one minute); the timer never keeps the process alive.
 * @returns Stops the timer (tests).
 */
export function installSpawnStats(log: (line: string) => void = (l) => console.info(l), everyMs = 60_000): () => void {
  if (!installed) {
    installed = true;
    const cp = childProcess as unknown as Record<string, (...a: unknown[]) => unknown>;
    for (const name of ["spawn", "spawnSync", "execFile", "execFileSync", "exec", "execSync", "fork"]) {
      const orig = cp[name];
      if (typeof orig !== "function") continue;
      cp[name] = function (this: unknown, ...a: unknown[]) {
        try {
          const cmd = String(a[0] ?? "");
          noteSpawn(spawnCategory(cmd, Array.isArray(a[1]) ? (a[1] as unknown[]) : []));
        } catch {
          /* counting never breaks a start */
        }
        return orig.apply(this, a);
      };
    }
    syncBuiltinESMExports();
  }
  const timer = setInterval(() => {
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
