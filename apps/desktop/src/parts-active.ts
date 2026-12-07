/**
 * The shell's half of "update in parts": which server and interface the server process starts with.
 *
 * The core's updater (packages/core/src/parts-update.ts) unpacks new parts into `<data>/parts/<name>-<sha12>` and
 * writes the pointer `<data>/parts/active.json` (format described there; change both files together). Here, each time
 * the window process starts a server process (server-child.ts `init`), {@link startParts}:
 * - uses the pointer only when its version is newer than this shell and this shell is at least its `minShell` (a newer
 *   full installer makes old parts unused);
 * - counts the starts of a set still on trial; a set whose first start never became healthy (the next start finds
 *   `tries >= 1`) is rolled back to the previous set, or to the shell's own code when there was none;
 * {@link confirmParts} ends the trial once the server answered `/api/health` (the supervisor's `ready`).
 *
 * The folders are only names checked against a fixed pattern and joined to `<data>/parts`, so the pointer can never
 * point the shell at code outside that folder. No Electron import, so the tests use a temp folder.
 */
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync, renameSync } from "node:fs";
import { dirname, join } from "node:path";
import { compareVersions } from "@kesher/shared/update-helpers";

/** The parts a set carries (the same list as core parts-manifest.ts PART_NAMES). */
const NAMES = ["core", "ui"] as const;
type Name = (typeof NAMES)[number];

interface PartRef {
  dir: string;
  sha256: string;
}
interface PartsSet {
  format: 1;
  version: string;
  minShell: string;
  parts: Record<Name, PartRef>;
}
interface Pointer extends PartsSet {
  previous: PartsSet | null;
  trial?: { tries: number; at: string };
}

const VERSION = /^\d+\.\d+\.\d+$/;
const DIR = /^(core|ui)-[0-9a-f]{12}$/;
const SHA = /^[0-9a-f]{64}$/;

/** What the server process starts with when parts are in use. */
export interface ActiveParts {
  /** The parts' release version (newer than the shell). */
  version: string;
  /** The folder holding `packages/<name>/dist` of the server's workspace packages. */
  coreRoot: string;
  /** The built interface's folder. */
  uiDir: string;
  /** The sha256 of each part's zip (the updater compares them with the next manifest). */
  hashes: Record<Name, string>;
}

const pointerPath = (dataDir: string) => join(dataDir, "parts", "active.json");

function cleanSet(x: unknown): PartsSet | undefined {
  const s = x as Partial<PartsSet> | null;
  if (!s || typeof s !== "object" || s.format !== 1 || typeof s.version !== "string" || !VERSION.test(s.version) || typeof s.minShell !== "string" || !VERSION.test(s.minShell)) return undefined;
  const parts = {} as Record<Name, PartRef>;
  for (const n of NAMES) {
    const p = (s.parts as Record<string, Partial<PartRef>> | undefined)?.[n];
    if (!p || typeof p.dir !== "string" || !DIR.test(p.dir) || !p.dir.startsWith(`${n}-`) || typeof p.sha256 !== "string" || !SHA.test(p.sha256)) return undefined;
    parts[n] = { dir: p.dir, sha256: p.sha256 };
  }
  return { format: 1, version: s.version, minShell: s.minShell, parts };
}

function readPointer(dataDir: string): Pointer | undefined {
  try {
    const raw = JSON.parse(readFileSync(pointerPath(dataDir), "utf8")) as Partial<Pointer>;
    const set = cleanSet(raw);
    if (!set) return undefined;
    const trial = raw.trial && Number.isSafeInteger(raw.trial.tries) ? { tries: raw.trial.tries, at: String(raw.trial.at ?? "") } : undefined;
    return { ...set, previous: (raw.previous && cleanSet(raw.previous)) || null, ...(trial ? { trial } : {}) };
  } catch {
    return undefined;
  }
}

/** Writes the pointer as a temporary file renamed over the old one (one step: a crash leaves the old pointer). */
function writePointer(dataDir: string, p: Pointer): void {
  const file = pointerPath(dataDir);
  mkdirSync(dirname(file), { recursive: true });
  const tmp = `${file}.${process.pid}.tmp`;
  writeFileSync(tmp, JSON.stringify(p, null, 1), { mode: 0o600 });
  renameSync(tmp, file);
}

/** Whether this shell may run a set, and every folder of it is complete on disk. */
function usable(dataDir: string, s: PartsSet, shellVersion: string): boolean {
  if (compareVersions(s.version, shellVersion) <= 0 || compareVersions(shellVersion, s.minShell) < 0) return false;
  return NAMES.every((n) => existsSync(join(dataDir, "parts", s.parts[n].dir, ".complete")));
}

function toActive(dataDir: string, s: PartsSet): ActiveParts {
  return {
    version: s.version,
    coreRoot: join(dataDir, "parts", s.parts.core.dir),
    uiDir: join(dataDir, "parts", s.parts.ui.dir),
    hashes: { core: s.parts.core.sha256, ui: s.parts.ui.sha256 },
  };
}

/**
 * Chooses the parts for a server process that is about to start, rolling back a set whose last start failed.
 * Synchronous (the supervisor's spawn is), and the files are tiny. Never throws: any trouble means the shell's own code.
 *
 * @param dataDir - KesherAI's data folder.
 * @param shellVersion - This shell's version (app.getVersion()).
 * @param log - One line for main.log.
 * @returns The parts to use, or undefined for the shell's own server and interface.
 */
export function startParts(dataDir: string, shellVersion: string, log: (line: string) => void = () => undefined): ActiveParts | undefined {
  try {
    const p = readPointer(dataDir);
    if (!p) return undefined;
    if (p.trial && p.trial.tries >= 1) {
      // The new set started once and never became healthy: back to the set before it.
      log(`[parts] ${p.version} did not start; rolling back to ${p.previous?.version ?? "the installed version"}`);
      if (p.previous) writePointer(dataDir, { ...p.previous, previous: null });
      else rmSync(pointerPath(dataDir), { force: true });
      return p.previous && usable(dataDir, p.previous, shellVersion) ? toActive(dataDir, p.previous) : undefined;
    }
    if (!usable(dataDir, p, shellVersion)) return undefined;
    if (p.trial) writePointer(dataDir, { ...p, trial: { tries: p.trial.tries + 1, at: p.trial.at } });
    log(`[parts] starting the server with parts ${p.version}${p.trial ? " (first start, on trial)" : ""}`);
    return toActive(dataDir, p);
  } catch (err) {
    log(`[parts] could not read the parts pointer (${(err as Error).message}); using the installed version`);
    return undefined;
  }
}

/**
 * Ends the trial of the running set: the server it started answered `/api/health`.
 *
 * @param dataDir - KesherAI's data folder.
 * @param version - The version the server was started with (a pointer changed since is left alone).
 */
export function confirmParts(dataDir: string, version: string): void {
  const p = readPointer(dataDir);
  if (!p?.trial || p.version !== version) return;
  const { trial: _trial, ...rest } = p;
  try {
    writePointer(dataDir, rest);
  } catch {
    // The next start counts one more try; at worst the set is rolled back once.
  }
}
