/**
 * PC Health's disk manager: dev artifacts that are only offered next to a real project.
 *
 * A folder called `Intermediate`, `node_modules` or `target` is just a name. It becomes a recommendation only when
 * the project it belongs to is really there: a `.uproject` / `.uplugin` next to Unreal's `Intermediate` and `Saved`,
 * a `package.json` next to `node_modules`, a `Cargo.toml` next to `target`, `Assets` and `ProjectSettings` next to
 * Unity's `Library`. Then the project's git state is read:
 * uncommitted work holds the offer back (it is listed as "waiting", not removed), a clean repo or no repo is offered.
 * The checks run through a small probe, so tests use made-up folders; the real one reads the disk and runs
 * `git status` (limited to the project folder) with fixed arguments (no shell, a timeout, output capped).
 */
import { execFile } from "node:child_process";
import { readdir } from "node:fs/promises";
import { posix, win32 } from "node:path";
import type { DiskEnv, DiskRec } from "./disk-rules.js";

/** The state of the project's git work tree. */
export type GitState = "clean" | "dirty" | "none" | "unknown";

/** What the checks read from the computer. */
export interface ProjectProbe {
  /** The names inside a folder (empty when unreadable). */
  list(dir: string): Promise<string[]>;
  /** The git state of the work tree that holds `dir`. */
  git(dir: string): Promise<GitState>;
}

interface DevKind {
  /** Which levels up from the artifact the project folder is (Saved/Logs: 2). */
  up: number;
  /** File names (lower case) or extensions (starting with ".") that prove the project. */
  markers: string[];
  /** A name (lower case) that must be there too. */
  also?: string;
}

/** Rule id to what proves its project. */
export const DEV_KINDS: Record<string, DevKind> = {
  "unreal-intermediate": { up: 1, markers: [".uproject", ".uplugin"] },
  "unreal-saved-junk": { up: 2, markers: [".uproject"] },
  "node-modules": { up: 1, markers: ["package.json"] },
  "cargo-target": { up: 1, markers: ["cargo.toml"] },
  "unity-library": { up: 1, markers: ["projectsettings"], also: "assets" },
};

/** Why a dev artifact was not offered. */
export interface Withheld {
  path: string;
  ruleId: string;
  reason: "dirty" | "no-project";
  /** The project folder, when found. */
  project?: string;
}

/** The result of checking the recommendations. */
export interface DevChecked {
  recs: DiskRec[];
  /** Only the ones held back because of uncommitted work are reported; "no project" ones are simply dropped. */
  withheld: Withheld[];
}

/**
 * Checks the dev-artifact recommendations against their projects.
 *
 * @param recs - The recommendations (other rules pass through untouched).
 * @param probe - What reads the disk and git.
 * @param e - The places of this computer.
 * @returns The recommendations that may be offered (each with `project`), and the ones held back for dirty git.
 */
export async function checkDevArtifacts(recs: DiskRec[], probe: ProjectProbe, e: DiskEnv): Promise<DevChecked> {
  const m = e.plat === "win32" ? win32 : posix;
  const out: DiskRec[] = [];
  const withheld: Withheld[] = [];
  const gitCache = new Map<string, Promise<GitState>>();
  const listCache = new Map<string, Promise<string[]>>();
  const list = (d: string) => listCache.get(d) ?? listCache.set(d, probe.list(d).catch(() => [])).get(d)!;
  const git = (d: string) => gitCache.get(d) ?? gitCache.set(d, probe.git(d).catch(() => "unknown" as GitState)).get(d)!;
  for (const r of recs) {
    const kind = DEV_KINDS[r.ruleId];
    if (!kind || r.action === "advice") {
      out.push(r);
      continue;
    }
    let dir = r.path;
    for (let i = 0; i < kind.up; i++) dir = m.dirname(dir);
    const names = (await list(dir)).map((n) => n.toLowerCase());
    const marker = names.find((n) => kind.markers.some((k) => (k.startsWith(".") ? n.endsWith(k) && n.length > k.length : n === k)));
    if (!marker || (kind.also && !names.includes(kind.also))) {
      withheld.push({ path: r.path, ruleId: r.ruleId, reason: "no-project" });
      continue;
    }
    const state = await git(dir);
    if (state === "dirty") {
      withheld.push({ path: r.path, ruleId: r.ruleId, reason: "dirty", project: dir });
      continue;
    }
    out.push({ ...r, project: { marker, git: state } });
  }
  return { recs: out, withheld: withheld.filter((w) => w.reason === "dirty") };
}

/** The real probe: reads folders and asks git (fixed arguments, no shell, 8 s, small output). */
export function fsProbe(): ProjectProbe {
  return {
    list: (dir) => readdir(dir).catch(() => []),
    git: (dir) =>
      new Promise<GitState>((resolve) => {
        execFile("git", ["-C", dir, "status", "--porcelain", "--ignore-submodules", "--", "."], { timeout: 8000, maxBuffer: 256 * 1024, windowsHide: true }, (err, stdout) => {
          if (!err) return resolve(stdout.trim() ? "dirty" : "clean");
          const code: unknown = (err as { code?: unknown }).code;
          // A folder outside any repo makes git exit 128; a missing git or a timeout says nothing about the project.
          resolve(code === 128 ? "none" : String(code).includes("MAXBUFFER") ? "dirty" : "unknown");
        });
      }),
  };
}
