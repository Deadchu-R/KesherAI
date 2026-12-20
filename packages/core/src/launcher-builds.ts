/**
 * Configured launchers (a game or an emulator executable): each counts as heavy by itself (the light profile frees the
 * card), and its build is written down at launch, so the build that worked can be put back after a bad update.
 */
import { appendFileSync, mkdirSync, readFileSync, statSync } from "node:fs";
import { dirname } from "node:path";
import { programKey, type ProgramRule } from "./heavy-app.js";

/** One line of the build history. */
export interface BuildRecord {
  /** When it was seen (ISO). */
  at: string;
  /** The launcher key (lower case, no folder or `.exe`). */
  key: string;
  /** The executable's path as configured. */
  exe: string;
  /** Size in bytes. */
  size: number;
  /** Last change of the file (ISO): changes with every update. */
  modified: string;
  /** The build id: `size-mtime`, the same file gives the same id. */
  build: string;
}

/**
 * The program rules the launchers add: each one is "light" (heavy while it runs).
 *
 * @param launchers - Executable paths or names from the settings.
 * @returns Key → "light".
 */
export function launcherRules(launchers: readonly string[] | undefined): Record<string, ProgramRule> {
  const out: Record<string, ProgramRule> = {};
  for (const l of launchers ?? []) {
    const k = programKey(l);
    if (k) out[k] = "light";
  }
  return out;
}

/**
 * The configured launchers that are running now.
 *
 * @param launchers - Executable paths from the settings.
 * @param apps - The heavy app names the detector reports.
 * @returns The matching launcher entries.
 */
export function launchersRunning(launchers: readonly string[] | undefined, apps: readonly string[]): string[] {
  const keys = new Set(apps.map(programKey));
  return (launchers ?? []).filter((l) => keys.has(programKey(l)));
}

/**
 * Reads the build of an executable (null when the file is not there).
 *
 * @param exe - The executable's path.
 * @param now - The time of the look.
 */
export function readBuild(exe: string, now: Date = new Date()): BuildRecord | null {
  try {
    const st = statSync(exe);
    if (!st.isFile()) return null;
    const modified = st.mtime.toISOString();
    return { at: now.toISOString(), key: programKey(exe), exe, size: st.size, modified, build: `${st.size}-${Math.floor(st.mtimeMs)}` };
  } catch {
    return null;
  }
}

/**
 * Writes the build to the history when it differs from the last one written for this launcher (one line of JSON each).
 * The earlier lines are the builds to go back to.
 *
 * @param exe - The executable's path.
 * @param historyFile - The JSON-lines file.
 * @returns The record when a new line was written, the previous build's record when it changed (for the log), else null.
 */
export function recordLaunch(exe: string, historyFile: string): { written: BuildRecord; previous?: BuildRecord } | null {
  const cur = readBuild(exe);
  if (!cur) return null;
  let previous: BuildRecord | undefined;
  try {
    for (const line of readFileSync(historyFile, "utf8").split("\n")) {
      if (!line.trim()) continue;
      const r = JSON.parse(line) as BuildRecord;
      if (r.key === cur.key) previous = r;
    }
  } catch {
    /* no history yet */
  }
  if (previous?.build === cur.build) return null;
  mkdirSync(dirname(historyFile), { recursive: true });
  appendFileSync(historyFile, `${JSON.stringify(cur)}\n`);
  return { written: cur, ...(previous ? { previous } : {}) };
}

/**
 * The log line for a launch.
 *
 * @param r - What {@link recordLaunch} returned.
 */
export function launchLogLine(r: { written: BuildRecord; previous?: BuildRecord }): string {
  return r.previous ? `launcher ${r.written.key}: build ${r.written.build} (previous working build ${r.previous.build}, kept for rollback)` : `launcher ${r.written.key}: build ${r.written.build} recorded`;
}
