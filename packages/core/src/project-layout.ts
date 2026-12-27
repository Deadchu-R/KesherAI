/**
 * What the inbox's project looks like (WORK_LIST 1.2): its main branch and the folders that hold its code, so a task
 * runs in a project whose branch is `master` and whose code is in `src`. Merging, releasing and publishing do not follow
 * the detected branch: they stay with a branch named {@link AUTO_MERGE_BRANCH}.
 */
import { existsSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { validBranchName } from "./task-inbox.js";

/** The only branch KesherAI merges into, releases from or publishes to by itself. */
export const AUTO_MERGE_BRANCH = "main";

/** Runs git in a folder (no shell). */
export type LayoutGit = (cwd: string, args: string[]) => Promise<{ code: number; out: string }>;

/**
 * The project's main branch on `origin`, as last fetched: `main` when it is there, else the remote's default branch,
 * else `master`.
 *
 * @param git - Runs git.
 * @param repo - The project folder.
 * @returns The branch's short name; `main` when none is found.
 */
export async function detectMainBranch(git: LayoutGit, repo: string): Promise<string> {
  const run = (args: string[]) => git(repo, args).catch(() => ({ code: 1, out: "" }));
  const has = async (branch: string) => (await run(["rev-parse", "--verify", "--quiet", `refs/remotes/origin/${branch}`])).code === 0;
  if (await has("main")) return "main";
  const head = await run(["symbolic-ref", "--quiet", "--short", "refs/remotes/origin/HEAD"]);
  const name = head.code === 0 ? head.out.trim().replace(/^origin\//, "") : "";
  if (name && name !== "release" && validBranchName(name) && (await has(name))) return name;
  return (await has("master")) ? "master" : "main";
}

/**
 * The ref a task's work starts from. A task's base `origin/main` means "the project's main branch".
 *
 * @param git - Runs git.
 * @param repo - The project folder.
 * @param base - The task's `base`: a branch or a commit.
 * @returns The ref, remote branches in full (`refs/remotes/origin/…`).
 */
export async function taskBaseRef(git: LayoutGit, repo: string, base: string): Promise<string> {
  if (base === "origin/main") return `refs/remotes/origin/${await detectMainBranch(git, repo)}`;
  return base.startsWith("origin/") ? `refs/remotes/${base}` : base;
}

/** The folders that usually hold code, tests or docs, in the order they are listed. */
const CODE_FOLDERS = ["apps", "packages/*/src", "src", "lib", "app", "source", "test", "tests", "spec", "include", "cmd", "internal", "pkg", "plugins", "docs", "tools/design/scenarios"];
/** Top folders that are never taken as a Python package. */
const NOT_PACKAGES = new Set(["scripts", "tools", "vendor", "build", "dist", "node_modules", "venv", "env"]);

/** A folder's sub-folder names; empty when it cannot be read. */
function folders(dir: string): string[] {
  try {
    return readdirSync(dir, { withFileTypes: true }).filter((e) => e.isDirectory()).map((e) => e.name);
  } catch {
    return [];
  }
}

/**
 * The paths a task may change in a project, from the folders it has: the usual code folders and its top Python packages.
 *
 * @param dir - The project folder; unset when none is picked.
 * @returns Globs (`src/**`); empty when the project shows none.
 */
export function detectCodeFolders(dir: string | undefined): string[] {
  if (!dir) return [];
  const found = CODE_FOLDERS.filter((f) =>
    f === "packages/*/src" ? folders(join(dir, "packages")).some((p) => existsSync(join(dir, "packages", p, "src"))) : existsSync(join(dir, f)),
  );
  // Only plain names: a folder name goes into a glob and into the agent's prompt.
  const python = folders(dir)
    .filter((n) => /^[A-Za-z_]\w{0,60}$/.test(n) && !NOT_PACKAGES.has(n) && !found.includes(n) && existsSync(join(dir, n, "__init__.py")))
    .sort()
    .slice(0, 10);
  return [...found, ...python].map((f) => `${f}/**`);
}
