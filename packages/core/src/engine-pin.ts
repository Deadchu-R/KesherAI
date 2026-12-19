/**
 * Inference engines (llama.cpp) installed on demand with a fixed hash, a launch check and a way back.
 *
 * - Hash: every archive is checked against a SHA-256 before it is unpacked: the one recorded the first time that
 *   build was installed here (so a release whose files changed afterwards is refused), else GitHub's own `digest`
 *   for the asset. A build with neither is hashed on arrival and recorded, so the next install of it is checked.
 * - Launch check: the new `llama-server --version` must start and name its version before the new build is used;
 *   a build that does not start is removed and the one in use stays.
 * - Way back: the last installs are kept in a ledger (`engine-installs.json`) with their folders (the one in use
 *   and the one before it); "Go back" switches to the previous build after the same launch check.
 */
import { execFile } from "node:child_process";
import { readFile, rm, writeFile } from "node:fs/promises";
import { join, relative, resolve, sep } from "node:path";
import { replaceFile } from "@kesher/shared/replace-file";

/** One archive of an installed build. */
export interface EngineAsset {
  name: string;
  /** Lower-case hex SHA-256 the archive was checked against. */
  sha256: string;
}

/** One install of a build, as the ledger keeps it. */
export interface EngineInstall {
  /** Release tag, e.g. `b12110`. */
  tag: string;
  /** Which build ("Windows, CUDA 12"…), when known. */
  build?: string;
  binaryPath: string;
  assets: EngineAsset[];
  /** ISO time. */
  at: string;
}

/** The ledger: newest install first (at most {@link LEDGER_MAX}). */
export interface EngineLedger {
  installs: EngineInstall[];
}

/** How many installs the ledger remembers. */
export const LEDGER_MAX = 5;

/** A GitHub release asset as the API gives it (`digest` is "sha256:<hex>" for files uploaded since mid-2025). */
export interface ReleaseAsset {
  name: string;
  browser_download_url: string;
  size: number;
  digest?: string | null;
}

/**
 * The SHA-256 GitHub gives for an asset.
 *
 * @param a - The asset.
 * @returns Lower-case hex, or undefined.
 */
export function digestOf(a: Pick<ReleaseAsset, "digest">): string | undefined {
  const m = /^sha256:([0-9a-f]{64})$/i.exec(a.digest ?? "");
  return m ? m[1]!.toLowerCase() : undefined;
}

/**
 * The hash an archive must have: the one recorded when this build's archive was installed before (it never changes
 * for a build), else GitHub's digest.
 *
 * @param ledger - Past installs.
 * @param tag - The release tag.
 * @param a - The asset.
 * @returns The hash and where it came from, or undefined when nothing is known (hashed on arrival then).
 */
export function expectedHash(ledger: EngineLedger, tag: string, a: Pick<ReleaseAsset, "name" | "digest">): { sha256: string; from: "pinned" | "github" } | undefined {
  for (const i of ledger.installs) {
    if (i.tag !== tag) continue;
    const known = i.assets.find((x) => x.name === a.name);
    if (known) return { sha256: known.sha256, from: "pinned" };
  }
  const d = digestOf(a);
  return d ? { sha256: d, from: "github" } : undefined;
}

/**
 * Adds an install to the ledger (newest first; the same binary is not listed twice).
 *
 * @param ledger - The ledger.
 * @param i - The new install.
 * @returns The new ledger.
 */
export function recordInstall(ledger: EngineLedger, i: EngineInstall): EngineLedger {
  return { installs: [i, ...ledger.installs.filter((x) => resolve(x.binaryPath) !== resolve(i.binaryPath))].slice(0, LEDGER_MAX) };
}

/**
 * The build to go back to: the newest install that is not the one in use.
 *
 * @param ledger - The ledger.
 * @param current - The binary in use.
 * @param exists - Whether a file is there (tests).
 * @returns That install, or undefined.
 */
export function previousInstall(ledger: EngineLedger, current: string | undefined, exists: (p: string) => boolean): EngineInstall | undefined {
  return ledger.installs.find((i) => (!current || resolve(i.binaryPath) !== resolve(current)) && exists(i.binaryPath));
}

/**
 * The build folders to delete: folders of recorded installs under `root` other than the one in use and the one
 * before it. Only folders KesherAI recorded are ever named (never another folder in `root`).
 *
 * @param ledger - The ledger.
 * @param root - The `llama.cpp` folder the builds are unpacked into.
 * @param current - The binary in use.
 * @returns Folders to remove.
 */
export function staleBuildDirs(ledger: EngineLedger, root: string, current: string | undefined): string[] {
  const r = resolve(root);
  const dirOf = (bin: string) => {
    const rel = relative(r, resolve(bin));
    if (!rel || rel.startsWith("..") || rel.includes(":")) return undefined;
    return join(r, rel.split(sep)[0]!);
  };
  const keep = new Set<string>();
  const cur = current ? dirOf(current) : undefined;
  if (cur) keep.add(cur);
  const prev = ledger.installs.find((i) => !current || resolve(i.binaryPath) !== resolve(current));
  const prevDir = prev ? dirOf(prev.binaryPath) : undefined;
  if (prevDir) keep.add(prevDir);
  const out = new Set<string>();
  for (const i of ledger.installs) {
    const d = dirOf(i.binaryPath);
    if (d && !keep.has(d)) out.add(d);
  }
  return [...out];
}

/** The answer of {@link launchCheck}. */
export interface LaunchCheck {
  ok: boolean;
  /** What the build says it is (`version: 6500 (abc123)`), when it started. */
  version?: string;
  /** Why it did not start. */
  error?: string;
}

/** Runs a program and gives its exit and output (tests replace it). */
export type RunProgram = (file: string, args: string[], timeoutMs: number) => Promise<{ code: number; out: string }>;

const runProgram: RunProgram = (file, args, timeoutMs) =>
  new Promise((done) => {
    execFile(file, args, { timeout: timeoutMs, windowsHide: true, maxBuffer: 1024 * 1024 }, (err, stdout, stderr) => {
      const code = err ? (typeof (err as { code?: unknown }).code === "number" ? ((err as { code: number }).code) : -1) : 0;
      done({ code, out: `${stdout}\n${stderr}`.slice(0, 20_000) });
    });
  });

/**
 * Starts the build once with `--version` (no model, no port) and checks that it runs on this computer: a missing
 * runtime library, a build for another card or a damaged file fail here instead of at the next model load.
 *
 * @param binaryPath - The `llama-server` program.
 * @param run - Runs the program (tests).
 * @returns Whether it started, and its version line.
 */
export async function launchCheck(binaryPath: string, run: RunProgram = runProgram): Promise<LaunchCheck> {
  const r = await run(binaryPath, ["--version"], 20_000).catch((e: Error) => ({ code: -1, out: e.message }));
  const line = /version:\s*\d+[^\n]*/i.exec(r.out)?.[0]?.trim();
  if (r.code === 0 && line) return { ok: true, version: line };
  const why = r.out.split("\n").map((l) => l.trim()).find((l) => l.length > 0) ?? `exit code ${r.code}`;
  return { ok: false, error: why.slice(0, 300) };
}

/**
 * The ledger on disk (`engine-installs.json` in the engines folder).
 */
export class EngineLedgerFile {
  /** @param file - The ledger's path. */
  constructor(private readonly file: string) {}

  /** @returns The ledger (empty when the file is missing or damaged). */
  async load(): Promise<EngineLedger> {
    try {
      const j = JSON.parse(await readFile(this.file, "utf8")) as Partial<EngineLedger>;
      const installs = (Array.isArray(j.installs) ? j.installs : []).filter((i): i is EngineInstall =>
        !!i && typeof i.tag === "string" && typeof i.binaryPath === "string" && Array.isArray(i.assets) && i.assets.every((a) => typeof a?.name === "string" && /^[0-9a-f]{64}$/.test(String(a?.sha256))));
      return { installs: installs.slice(0, LEDGER_MAX) };
    } catch {
      return { installs: [] };
    }
  }

  /** @param ledger - Written whole (through a temp file, so a crash leaves the old one). */
  async save(ledger: EngineLedger): Promise<void> {
    const tmp = `${this.file}.tmp`;
    await writeFile(tmp, JSON.stringify(ledger, null, 2), "utf8");
    await replaceFile(tmp, this.file);
  }

  /**
   * Records an install and removes the folders of builds older than the previous one.
   *
   * @param i - The new install.
   * @param root - The `llama.cpp` folder.
   * @returns The new ledger.
   */
  async record(i: EngineInstall, root: string): Promise<EngineLedger> {
    const next = recordInstall(await this.load(), i);
    await this.save(next);
    for (const d of staleBuildDirs(next, root, i.binaryPath)) await rm(d, { recursive: true, force: true }).catch(() => undefined);
    return next;
  }
}
