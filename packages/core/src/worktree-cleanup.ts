/**
 * Automatic cleanup of the task inbox's worktrees and branches (r-20261220-62), on top of the finished-worktree sweep
 * (session-worktrees.ts `sweepWorktrees`). It removes only what loses nothing:
 * - `merged`: the branch is already in main, or in the work branch the project's checkout is on (every commit of it is),
 *   so the work is safe there. A branch that only a local work branch holds is kept; only its folder goes.
 * - `empty`: a failed or stopped run with no commit of its own (the branch is main or behind it) and a clean folder.
 * - `duplicate`: the same task run twice, with exactly the same commit as another run of it (only one is kept).
 * A worktree with uncommitted files, a branch with commits main does not have (and no exact twin), a busy task's
 * folder and the folder the process runs in are never touched.
 * "main" is `origin/main` as last fetched (the local branch can be far behind), else the local branch.
 * The preview's listing and status may come from kesherd (kesherd-worktrees.ts); a removal always asks git here.
 */
import { existsSync, realpathSync } from "node:fs";
import { basename, join, resolve, sep } from "node:path";
import { driveStopped } from "./remove-folder.js";
import { gitRetry, removeTaskFolder, worktreesDirs, type Git } from "./session-worktrees.js";

/** Why a worktree goes. */
export type CleanupReason = "merged" | "empty" | "duplicate";

/** One worktree the cleanup removes (or would remove, in a dry run). */
export interface CleanupItem {
  path: string;
  branch?: string;
  reason: CleanupReason;
}

/** What one cleanup run did; the page and the phone show the last one. */
export interface CleanupResult {
  /** When it ran (ms). */
  at: number;
  /** A dry run only listed the items. */
  dryRun: boolean;
  /** What was removed (or would be). */
  removed: CleanupItem[];
  /** Worktrees looked at and kept. */
  kept: number;
}

/** Options of {@link cleanupWorktrees}. */
export interface CleanupOptions {
  /** Only list what would go. */
  dryRun?: boolean;
  /** Whether a task still uses this folder: never touched. */
  isBusy?: (path: string) => boolean;
  /** The time (ms). */
  now?: number;
  /** Called before a removal (the progress). */
  onStart?: (path: string) => void;
  /** Called for every removal (the usage log). */
  onRemove?: (item: CleanupItem) => void;
  /** Called when a removal failed (also written to the console). */
  onFail?: (path: string, error: string) => void;
  /**
   * A quicker listing with each folder's status (kesherd), asked only in a dry run; undefined when it cannot answer.
   * A removal never relies on it.
   */
  list?: (roots: string[]) => Promise<ListedWorktree[] | undefined>;
}

/** One worktree as {@link CleanupOptions.list} reports it (kesherd's `/v1/worktrees`). */
export interface ListedWorktree {
  path: string;
  head: string;
  /** Empty when detached. */
  branch: string;
  locked: boolean;
  /** The folder does not exist. */
  gone: boolean;
  /** Lines of `git status --porcelain`; -1 when git could not say. */
  changed: number;
}

/** A task run's folder: `<lane>-<task id>-<try>`; the task id is `r-YYYYMMDD-N` style. */
const RUN_FOLDER = /^[a-z]+-([a-z]-\d{8}-\d+)(-\d+)+$/;

/** The task id a run folder belongs to, if it is one. */
export function runTaskId(folder: string): string | undefined {
  return RUN_FOLDER.exec(folder)?.[1];
}

const real = (p: string): string => {
  try {
    return realpathSync.native(p).toLowerCase();
  } catch {
    return resolve(p).toLowerCase();
  }
};

/** What merged branches are compared with: the fetched `origin/main` (or `origin/master`), else the local branch. */
async function mergedInto(repo: string, git: Git, main: string): Promise<string> {
  for (const b of ["main", "master"]) if ((await git(repo, ["rev-parse", "--verify", "-q", `refs/remotes/origin/${b}`]).catch(() => "")).trim()) return `refs/remotes/origin/${b}`;
  return main;
}

/**
 * The work branch the project's checkout is on (and its copy on `origin`): work it contains counts as merged too.
 * None when detached or on main.
 */
async function workRefs(repo: string, git: Git, main: string): Promise<string[]> {
  const name = (await git(repo, ["symbolic-ref", "-q", "HEAD"]).catch(() => "")).trim().replace(/^refs\/heads\//, "");
  if (!name || name === main) return [];
  const refs: string[] = [];
  for (const ref of [`refs/heads/${name}`, `refs/remotes/origin/${name}`]) if ((await git(repo, ["rev-parse", "--verify", "-q", ref]).catch(() => "")).trim()) refs.push(ref);
  return refs;
}

/** `main`, or `master` when there is no main. */
async function mainRef(repo: string, git: Git): Promise<string | undefined> {
  for (const b of ["main", "master"]) if ((await git(repo, ["rev-parse", "--verify", "-q", `refs/heads/${b}`]).catch(() => "")).trim()) return b;
  return undefined;
}

/**
 * Lists, and unless `dryRun` removes, the worktrees (and their branches) of `repo` under KesherAI's worktree folders
 * that are merged, empty or exact duplicates.
 *
 * @param repo - The repo root.
 * @param git - Runs git (throws on a failure).
 * @param o - See {@link CleanupOptions}.
 * @returns What was (or would be) removed.
 */
export async function cleanupWorktrees(repo: string, git: Git, o: CleanupOptions = {}): Promise<CleanupResult> {
  const result: CleanupResult = { at: o.now ?? Date.now(), dryRun: o.dryRun === true, removed: [], kept: 0 };
  const main = await mainRef(repo, git);
  if (!main) return result;
  const target = await mergedInto(repo, git, main);
  const work = await workRefs(repo, git, main);
  // A branch exactly on one of these has not started: the local main may be far behind origin's.
  const tips = new Set<string>();
  for (const ref of [main, target, ...work, "HEAD"]) tips.add((await git(repo, ["rev-parse", ref]).catch(() => "")).trim());
  const roots = worktreesDirs(repo).map(real);
  const here = real(process.cwd());
  const fast = o.dryRun ? await o.list?.(worktreesDirs(repo)) : undefined;
  const listed = fast ? [] : (await git(repo, ["worktree", "list", "--porcelain"]).catch(() => "")).split(/\r?\n\r?\n/);
  const found: Array<{ path: string; branch?: string; head: string; clean?: boolean }> = [];
  const ours = (path: string) => roots.some((r) => real(path).startsWith(`${r}${sep}`));
  for (const block of listed) {
    const path = /^worktree (.+)$/m.exec(block)?.[1]?.trim();
    const head = /^HEAD (\w+)$/m.exec(block)?.[1];
    if (!path || !head || !ours(path)) continue;
    // Pool slots are reused by the pool itself; a locked or detached worktree is left alone.
    if (basename(path).startsWith("pool-") || /^locked/m.test(block)) continue;
    const branch = /^branch refs\/heads\/(.+)$/m.exec(block)?.[1]?.trim();
    found.push({ path, head, ...(branch ? { branch } : {}) });
  }
  for (const { path, head, branch, locked, gone, changed } of fast ?? []) {
    if (!ours(path) || basename(path).startsWith("pool-") || locked) continue;
    found.push({ path, head, ...(branch ? { branch } : {}), clean: gone || changed === 0 });
  }
  const gone = new Set<string>();
  const holds = (ref: string, head: string) => git(repo, ["merge-base", "--is-ancestor", head, ref]).then(() => true, () => false);
  const mark = async (w: (typeof found)[number], reason: CleanupReason, keepBranch = false) => {
    const item: CleanupItem = { path: w.path, ...(w.branch ? { branch: w.branch } : {}), reason };
    if (!o.dryRun) {
      // Drive trouble: the rest waits for a later run.
      if (driveStopped()) return;
      o.onStart?.(w.path);
      if (existsSync(w.path) && !(await removeTaskFolder(w.path, { onError: (e) => o.onFail?.(w.path, e) }))) return;
      await git(repo, ["worktree", "prune"]).catch(() => "");
      if (w.branch && w.branch !== main && !keepBranch) await git(repo, ["branch", "-D", w.branch]).catch(() => "");
      o.onRemove?.(item);
    }
    gone.add(w.path);
    result.removed.push(item);
  };
  const safe: typeof found = [];
  for (const w of found) {
    const here1 = here === real(w.path) || here.startsWith(`${real(w.path)}${sep}`);
    // Without its own `.git`, git would answer for a parent checkout: such a folder is not known to be clean.
    const clean = w.clean ?? (existsSync(w.path) ? existsSync(join(w.path, ".git")) && !(await git(w.path, ["-c", "core.longpaths=true", "status", "--porcelain", "--untracked-files=normal"]).catch(() => "x")).trim() : true);
    if (here1 || o.isBusy?.(resolve(w.path)) || !clean) {
      result.kept++;
      continue;
    }
    // Everything in the branch is already in main or the work branch: merged (or, with no commit of its own, an empty run).
    const inMain = await holds(target, w.head);
    // A code chat's folder (`kesher/…`) that has not committed yet is "in" the work branch while the chat still uses it.
    let into = inMain ? target : undefined;
    if (!into && (runTaskId(basename(w.path)) || !w.branch?.startsWith("kesher/"))) for (const ref of work) if (await holds(ref, w.head)) { into = ref; break; }
    if (into) {
      const own = Number((await git(repo, ["rev-list", "--count", `${into}..${w.head}`]).catch(() => "1")).trim());
      const atMain = tips.has(w.head);
      // A branch exactly at main is a fresh run that has not started (or a chat's new folder): the age rules of the sweep handle those.
      if (!own && atMain && !runTaskId(basename(w.path))) {
        result.kept++;
        continue;
      }
      // The branch costs no room: it goes only when main or a remote branch also holds its commits.
      const keepBranch = !inMain && !(await git(repo, ["branch", "-r", "--contains", w.head]).catch(() => "")).trim();
      await mark(w, atMain || !w.branch ? "empty" : "merged", keepBranch);
      continue;
    }
    safe.push(w);
  }
  // Duplicates: runs of one task whose branches hold the very same commit. Keep the last run (highest try number).
  const groups = new Map<string, typeof safe>();
  for (const w of safe) {
    const id = runTaskId(basename(w.path));
    if (!id) continue;
    const key = `${id}@${w.head}`;
    groups.set(key, [...(groups.get(key) ?? []), w]);
  }
  for (const list of groups.values()) {
    if (list.length < 2) continue;
    const tryOf = (w: { path: string }) => Number(/-(\d+)$/.exec(basename(w.path))?.[1] ?? 0);
    list.sort((a, b) => tryOf(b) - tryOf(a));
    for (const w of list.slice(1)) await mark(w, "duplicate");
  }
  result.kept += safe.filter((w) => !gone.has(w.path)).length;
  return result;
}

/** A line for the log and the page: what the last cleanup did. */
export function cleanupLine(r: CleanupResult): string {
  const by = (k: CleanupReason) => r.removed.filter((x) => x.reason === k).length;
  return `${r.dryRun ? "Would remove" : "Removed"} ${r.removed.length} worktrees (merged ${by("merged")}, empty ${by("empty")}, duplicate ${by("duplicate")}); kept ${r.kept}.`;
}

/** What {@link recoverWorktree} did. */
export interface RecoverResult {
  ok: boolean;
  branch: string;
  /** The new folder, when it worked. */
  path?: string;
  /** Where the branch came from. */
  from?: "local" | "remote";
  /** Why nothing was done, when it was not. */
  reason?: string;
}

/** Options of {@link recoverWorktree}. */
export interface RecoverOptions {
  /** Whether a task still uses this folder: never touched. */
  isBusy?: (path: string) => boolean;
}

/**
 * Gives a removed worktree's branch a folder again. Only when the branch still exists (as a local branch, or on
 * `origin`): nothing is guessed from the reflog, no branch is created from nothing, `main` and a branch another
 * worktree has checked out are refused, and a folder an open task uses or that already exists is never touched.
 *
 * @param repo - The repo root.
 * @param git - Runs git (throws on a failure).
 * @param branch - The branch name, e.g. `task/r-20261215-1`.
 * @param o - See {@link RecoverOptions}.
 */
export async function recoverWorktree(repo: string, git: Git, branch: string, o: RecoverOptions = {}): Promise<RecoverResult> {
  const no = (reason: string): RecoverResult => ({ ok: false, branch, reason });
  if (!/^[\w][\w./-]*$/.test(branch) || branch.includes("..") || branch.endsWith("/") || branch.endsWith(".lock")) return no("not a valid branch name");
  if ((await mainRef(repo, git)) === branch || branch === "main" || branch === "master") return no("that is the main branch");
  const has = async (ref: string) => !!(await git(repo, ["rev-parse", "--verify", "-q", ref]).catch(() => "")).trim();
  const local = await has(`refs/heads/${branch}`);
  const remote = !local && (await has(`refs/remotes/origin/${branch}`));
  if (!local && !remote) return no("the branch no longer exists (locally or on origin)");
  const listed = await git(repo, ["worktree", "list", "--porcelain"]).catch(() => "");
  if (listed.split(/\r?\n/).some((l) => l.trim() === `branch refs/heads/${branch}`)) return no("the branch already has a worktree");
  const dir = worktreesDirs(repo)[0]!;
  const path = resolve(dir, `recovered-${branch.replace(/[\\/]+/g, "-")}`);
  if (o.isBusy?.(path)) return no("a task is using that folder");
  if (existsSync(path)) return no("the folder already exists");
  const args = local ? ["worktree", "add", path, branch] : ["worktree", "add", "-b", branch, path, `origin/${branch}`];
  try {
    await gitRetry(git, repo, args);
  } catch (e) {
    return no(e instanceof Error ? e.message.split(/\r?\n/)[0]! : String(e));
  }
  return { ok: true, branch, path, from: local ? "local" : "remote" };
}
