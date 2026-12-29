/**
 * The earlier tries of one task. Each try has its own work folder, and each folder can hold gigabytes of build output,
 * so when a new try starts the earlier folders go. Work that exists only in such a folder is committed to a branch
 * first; when that save fails the folder stays and only what a build makes again is removed. No branch is deleted.
 */
import { existsSync } from "node:fs";
import { readdir, readFile, stat } from "node:fs/promises";
import { basename, dirname, join, resolve } from "node:path";
import { AGENT_GIT_IDENTITY } from "@kesher/agent";
import { dropDeps, dropOutputs, removeWorktree, worktreesDirs, type Git } from "./session-worktrees.js";
import { isInsideAnyRoot } from "./worktree-safety.js";

/** The lane prefixes of a task run's folder and branch (task-inbox.ts `branchFor`). */
const LANES = "(agy|ocgo|gcli|gcode|gem|claude|codex|local|gemini|helper)";

/** Whether a folder is named as a try of this task: `<lane>-<task id>-<try>`. Task ids are `[a-z0-9-]`. */
export function isTryFolder(name: string, id: string): boolean {
  return new RegExp(`^${LANES}-${id}(-\\d+)+$`).test(name);
}

/**
 * Whether git's own records (`.git/worktrees`) name a folder that may be a try of this task. Read from the disk, so a
 * task with no earlier try costs no git run. True when the records cannot be read this way.
 */
async function mayHaveTries(repo: string, id: string): Promise<boolean> {
  if (!(await stat(join(repo, ".git")).then((s) => s.isDirectory(), () => false))) return true;
  const records = join(repo, ".git", "worktrees");
  for (const record of await readdir(records).catch(() => [] as string[])) {
    const read = (file: string) => readFile(join(records, record, file), "utf8").then((t) => t.trim(), () => "");
    const folder = basename(dirname(await read("gitdir")));
    if (isTryFolder(folder, id) || (folder.startsWith("pool-") && (await read("HEAD")).includes(`/${id}-`))) return true;
  }
  return false;
}

/** A worktree as `git worktree list` gives it. */
export interface TryFolder {
  path: string;
  branch?: string;
  locked: boolean;
}

/**
 * The work folders of a task's tries, wherever they are: folders named for it, and pool slots still on its branch.
 *
 * @param repo - The project.
 * @param git - Runs git (rejects on failure).
 * @param id - The task.
 * @param otherIds - The other tasks: with ids `h-x` and `h-x-2`, a folder of the longer one is not the shorter one's.
 */
export async function tryFolders(repo: string, git: Git, id: string, otherIds: readonly string[] = []): Promise<TryFolder[]> {
  if (!(await mayHaveTries(repo, id))) return [];
  const list = await git(repo, ["worktree", "list", "--porcelain"]);
  const longer = otherIds.filter((o) => o !== id && o.startsWith(`${id}-`));
  const roots = worktreesDirs(repo).map((r) => resolve(r).toLowerCase());
  const onItsBranch = new RegExp(`^${LANES}/${id}-`);
  return list.split(/\r?\n\r?\n/).flatMap((block) => {
    const path = /^worktree (.+)$/m.exec(block)?.[1]?.trim();
    if (!path) return [];
    const branch = /^branch refs\/heads\/(.+)$/m.exec(block)?.[1]?.trim();
    const name = basename(path);
    const named = isTryFolder(name, id) && !longer.some((o) => isTryFolder(name, o));
    const slot = /^pool-[a-z0-9-]+-\d+$/.test(name) && !!branch && onItsBranch.test(branch) && !longer.some((o) => branch.includes(`/${o}-`)) && isInsideAnyRoot(resolve(path).toLowerCase(), roots, true);
    return named || slot ? [{ path, ...(branch ? { branch } : {}), locked: /^locked/m.test(block) }] : [];
  });
}

/** What happened to one earlier try. */
export interface RetiredTry {
  path: string;
  /** The folder is gone. */
  removed: boolean;
  /** The branch its unsaved work was committed to, when it had any. */
  savedTo?: string;
  /** Why the folder stays (its build output and packages still went). */
  kept?: string;
}

const AUTHOR = ["-c", `user.name=${AGENT_GIT_IDENTITY.GIT_AUTHOR_NAME}`, "-c", `user.email=${AGENT_GIT_IDENTITY.GIT_AUTHOR_EMAIL}`, "-c", "commit.gpgsign=false", "-c", "core.longpaths=true"];

/** The changes of a checkout, without lines that are only deletions (a half-removed folder holds nothing). */
async function changes(path: string, git: Git): Promise<string[]> {
  const out = await git(path, ["-c", "core.longpaths=true", "status", "--porcelain", "--untracked-files=normal"]);
  return out.split(/\r?\n/).filter((l) => l.trim() && !/^( D|D ) /.test(l));
}

/** A name for a saved branch that is not taken. */
async function freeBranch(path: string, git: Git, wanted: string): Promise<string> {
  for (let n = 1; n <= 20; n++) {
    const name = n === 1 ? wanted : `${wanted}-${n}`;
    if (!(await git(path, ["rev-parse", "--verify", "--quiet", `refs/heads/${name}`]).then(() => true, () => false))) return name;
  }
  throw new Error("no free branch name to save the work to");
}

/**
 * Makes sure everything in a checkout is also on a branch: uncommitted files are committed, and a HEAD no ref holds
 * gets a branch. Throws when that cannot be done in full.
 *
 * @param t - The folder.
 * @param git - Runs git (rejects on failure).
 * @param continuesFrom - The ref the new try starts from: work of that very branch is committed onto it, so the new
 *   try has it. Any other work goes to a `…-saved` branch, and the earlier branch is left as it was.
 * @returns The branch the work was saved to, or undefined when there was nothing to save.
 */
export async function saveTryWork(t: TryFolder, git: Git, continuesFrom?: string): Promise<string | undefined> {
  // A repository inside the checkout would be committed as a mere pointer: its files would be lost.
  const untracked = (await git(t.path, ["ls-files", "-z", "--others", "--exclude-standard", "--directory"])).split("\0").filter((e) => e.endsWith("/"));
  if (untracked.some((d) => existsSync(join(t.path, d, ".git")))) throw new Error("it holds a git repository of its own");
  const wanted = `${t.branch ?? `kesher/${basename(t.path)}`}-saved`;
  if ((await changes(t.path, git)).length) {
    let branch = t.branch;
    if (!branch || continuesFrom !== `refs/heads/${branch}`) {
      branch = await freeBranch(t.path, git, wanted);
      await git(t.path, ["checkout", "--quiet", "-b", branch]);
    }
    await git(t.path, ["-c", "core.longpaths=true", "add", "-A"]);
    await git(t.path, [...AUTHOR, "commit", "--quiet", "--no-verify", "-m", `wip: unsaved work of ${basename(t.path)}, saved before the folder was removed`]);
    if ((await changes(t.path, git)).length) throw new Error("some changes could not be committed");
    return branch;
  }
  if ((await git(t.path, ["for-each-ref", "--count=1", "--contains", "HEAD", "refs/heads", "refs/remotes"])).trim()) return undefined;
  const branch = await freeBranch(t.path, git, wanted);
  await git(t.path, ["branch", branch, "HEAD"]);
  return branch;
}

/**
 * Removes the work folders of a task's earlier tries, before its new try gets one.
 *
 * @param repo - The project.
 * @param git - Runs git (rejects on failure).
 * @param o - `id` and `otherIds`: see {@link tryFolders}; `continuesFrom`: see {@link saveTryWork}; `isHeld`: a folder
 *   something works in right now is not touched at all.
 */
export async function retireTries(repo: string, git: Git, o: { id: string; otherIds?: readonly string[]; continuesFrom?: string; isHeld?: (path: string) => boolean; onError?: (path: string, error: string) => void }): Promise<RetiredTry[]> {
  const out: RetiredTry[] = [];
  const cwd = resolve(process.cwd()).toLowerCase();
  for (const t of await tryFolders(repo, git, o.id, o.otherIds)) {
    const here = resolve(t.path).toLowerCase();
    // Without its own `.git` git would answer for a parent checkout: the sweep's matter.
    if (t.locked || o.isHeld?.(t.path) || !existsSync(join(t.path, ".git")) || isInsideAnyRoot(cwd, [here], true) || cwd === here) continue;
    // Build output and packages first: most of the size, and never part of the saved work.
    await dropOutputs(t.path, git, o.onError);
    await dropDeps(t.path, git, o.onError);
    try {
      const savedTo = await saveTryWork(t, git, o.continuesFrom);
      let why = "it could not be removed";
      const removed = await removeWorktree(git, repo, t.path, { onError: (e) => (why = e) });
      out.push({ path: t.path, removed, ...(savedTo ? { savedTo } : {}), ...(removed ? {} : { kept: why }) });
    } catch (e) {
      out.push({ path: t.path, removed: false, kept: `its work could not be saved (${(e as Error).message.slice(0, 200)})` });
    }
  }
  return out;
}
