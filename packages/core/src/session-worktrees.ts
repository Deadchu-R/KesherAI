/**
 * A code session in its own git worktree (like Claude Code's `--worktree` and Codex's worktree chats):
 * its own folder and branch, so two sessions on one project never touch each other's files and the
 * user's own checkout stays as it is.
 *
 * - Folder: `<worktreesDir>/<repo name>/<name>` when a worktrees folder is set (see {@link resolveWorktreesDir}: by
 *   default a `worktrees` folder next to the models folder when that is on another drive than Windows, because each
 *   worktree gets its own packages, GBs on the system drive); otherwise `<repo>/.kesher/worktrees/<name>`.
 *   Branch `kesher/<name>`, from the checkout's current commit. `.kesher/worktrees/` goes in the repo's local exclude
 *   file (`.git/info/exclude`), never in its .gitignore.
 * - `.worktreeinclude` at the repo root (the file Claude Code reads, .gitignore syntax) names ignored files
 *   to copy into each new worktree, such as `.env`. Only ignored files are copied; tracked ones are already there.
 * - Removing: only when it holds no work (no changed or untracked files, no commits of its own),
 *   unless the user says to remove it anyway.
 */
import { copyFile, mkdir, readFile, appendFile } from "node:fs/promises";
import { existsSync, realpathSync } from "node:fs";
import { readdir, rm, rmdir, stat, statfs } from "node:fs/promises";
import { spawn } from "node:child_process";
import { basename, dirname, isAbsolute, join, parse, resolve, sep, win32 } from "node:path";
import ignore from "ignore";
import { isInsideAnyRoot } from "./worktree-safety.js";

/** Runs git in a folder; resolves with its output, rejects with its error text. */
export type Git = (cwd: string, args: string[]) => Promise<string>;

/** A code session's own worktree: where it is, its branch and the commit it started from. */
export interface SessionWorktree {
  /** The user's checkout (the repo root). */
  repo: string;
  /** The worktree's folder. */
  path: string;
  branch: string;
  /** The commit it started from. */
  base: string;
}

/**
 * The commit a task run's own changes are measured from. A fresh run starts at the fetched base, so that commit is it.
 * A run that continues from an earlier partial branch starts elsewhere, and the base ref has usually moved on since
 * (a release bump or a new feature landed): comparing against the moved ref would list main's own changes as the
 * run's (2026-11-27, task o-20261127-18). The merge-base of the start and the base ref is the commit the partial work
 * grew from, so the diff holds the partial work and the new work, never what main gained.
 *
 * @param git - The git runner.
 * @param repo - The project.
 * @param start - What the worktree was made from (a commit or a ref).
 * @param taskBase - The task's base ref, as fetched when the run started.
 * @returns The commit sha to diff against; the start commit when the two share no history.
 */
export async function runBaseCommit(git: Git, repo: string, start: string, taskBase: string): Promise<string> {
  const sha = (await git(repo, ["rev-parse", "--verify", `${start}^{commit}`])).trim();
  if (start === taskBase) return sha;
  const mb = (await git(repo, ["merge-base", start, taskBase]).catch(() => "")).trim();
  return /^[0-9a-f]{40}$/.test(mb) ? mb : sha;
}

/** Waits between tries of a git worktree remove/prune that Windows refuses (EPERM/EBUSY from a scanner or a handle). */
export const WORKTREE_RETRY_DELAYS_MS = [200, 600, 1800];

/** Errors worth another try: a file in the tree is busy for a moment. */
const BUSY_ERROR = /EPERM|EBUSY|EACCES|ENOTEMPTY|Permission denied|being used by another process|Directory not empty|Filename too long/i;

/**
 * Runs a git step that removes files, again after 200, 600 and 1800 ms (plus jitter) when it fails for a busy file.
 * Any other error is thrown at once.
 *
 * @param git - Runs git.
 * @param repo - The repo root.
 * @param args - The git arguments; `-c core.longpaths=true` is put in front (Windows paths over 260 characters).
 * @param sleep - Waits (ms); tests pass a fake.
 */
export async function gitRetry(git: Git, repo: string, args: string[], sleep: (ms: number) => Promise<void> = (ms) => new Promise((r) => setTimeout(r, ms))): Promise<string> {
  for (let i = 0; ; i++) {
    try {
      return await git(repo, ["-c", "core.longpaths=true", ...args]);
    } catch (e) {
      const delay = WORKTREE_RETRY_DELAYS_MS[i];
      if (delay === undefined || !BUSY_ERROR.test(e instanceof Error ? e.message : String(e))) throw e;
      await sleep(delay + Math.floor(Math.random() * delay * 0.25));
    }
  }
}

/** Throws when this process runs inside `path`: Windows cannot remove a folder that is some process's working directory. */
export function assertCwdOutside(path: string, cwd = process.cwd()): void {
  const norm = (p: string) => resolve(p).toLowerCase();
  const a = norm(cwd);
  const b = norm(path);
  if (a === b || a.startsWith(`${b}${sep}`)) throw new Error(`Cannot remove ${path}: the server's working folder is inside it. / לא ניתן להסיר את ${path}: תיקיית העבודה של השרת נמצאת בתוכה.`);
}

/** The configured worktrees folder (set once at start-up from {@link resolveWorktreesDir}); undefined: inside each repo. */
let worktreesRoot: string | undefined;

/** Sets the folder all session, inbox and self-work worktrees go under (undefined: `<repo>/.kesher/worktrees`). */
export function setWorktreesRoot(dir: string | undefined): void {
  worktreesRoot = dir && isAbsolute(dir) ? dir : undefined;
}

/** The worktrees folder in use (undefined: inside each repo). */
export function getWorktreesRoot(): string | undefined {
  return worktreesRoot;
}

/**
 * Where worktrees go: the `worktreesDir` setting; else a `worktrees` folder next to the models folder when that is on
 * another drive than Windows (so the GBs of packages leave C:); else undefined (inside each repo, as before).
 *
 * @param configured - The `worktreesDir` setting.
 * @param modelsDir - The models folder.
 * @param systemDrive - Windows' drive (`C:`); default from the environment.
 */
export function resolveWorktreesDir(configured: string | undefined, modelsDir: string, systemDrive = process.env.SystemDrive ?? "C:"): string | undefined {
  if (configured?.trim()) return resolve(configured.trim());
  const drive = /^([A-Za-z]:)/.exec(modelsDir)?.[1]?.toUpperCase();
  if (!drive || drive === systemDrive.toUpperCase()) return undefined;
  return win32.join(win32.dirname(modelsDir), "worktrees");
}

/** The folder of one worktree: `<root>/<repo name>/<name>` with a worktrees folder, else inside the repo. */
export function worktreeFolder(repo: string, name: string): string {
  return worktreesRoot ? join(worktreesRoot, basename(repo), name) : join(repo, ".kesher", "worktrees", name);
}

/** A name safe for a folder and a branch. */
export function worktreeName(text: string, now = new Date()): string {
  const slug = text.toLowerCase().normalize("NFKD").replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 30);
  const stamp = now.toISOString().slice(5, 16).replace(/[-T:]/g, "");
  // Two sessions started in the same minute need different names.
  return `${slug || "session"}-${stamp}-${Math.random().toString(16).slice(2, 6).padEnd(4, "0")}`;
}

/** Files to copy into a new worktree: ignored files the repo's `.worktreeinclude` names. */
export function includedFiles(patterns: string, ignoredFiles: string[]): string[] {
  const lines = patterns.split(/\r?\n/).map((l) => l.trim()).filter((l) => l && !l.startsWith("#")).map((l) => l.replace(/\\/g, "/"));
  if (!lines.length) return [];
  const ig = ignore().add(lines);
  return ignoredFiles
    .map((f) => f.replace(/\\/g, "/")) // normalize Windows backslashes
    .filter((f) => f && !f.endsWith("/") && ig.ignores(f));
}

/**
 * Keeps `.kesher/worktrees/` out of the user's `git status`, without changing a file they commit (the repo's local
 * exclude file).
 *
 * @param repo - The repo root.
 * @param git - Runs git.
 */
export async function excludeWorktrees(repo: string, git: Git): Promise<void> {
  const exclude = join(resolve(repo, (await git(repo, ["rev-parse", "--git-common-dir"])).trim()), "info", "exclude");
  const had = existsSync(exclude) ? await readFile(exclude, "utf8") : "";
  if (!/^[/\\]?\.kesher[/\\]worktrees[/\\]?$/m.test(had)) {
    await mkdir(dirname(exclude), { recursive: true });
    await appendFile(exclude, `${had && !had.endsWith("\n") ? "\n" : ""}/.kesher/worktrees/\n`);
  }
}

/**
 * Adds a worktree at `path` on `branch`, also when the branch is left over from an earlier run (2026-11-30: retried and
 * re-queued Antigravity tasks failed at start with "a branch named 'agy/…' already exists", since a task's branch name
 * is the same each time). A new branch starts at `base`. A branch that already exists:
 * - checked out in a worktree whose folder is gone: that worktree is forgotten first (`git worktree prune`);
 * - checked out in another worktree with nothing uncommitted (an earlier run of the task): that worktree is removed,
 *   its commits stay on the branch; with uncommitted changes it is left alone and a new name (`<branch>-2`, …) is used;
 * - with commits that `base` does not have: reused as it is, so the earlier work continues;
 * - with no commits of its own (merged, or the same as `base`): moved to `base`, which loses nothing.
 * A branch is never deleted, and a branch with commits of its own is never moved.
 *
 * @param git - Runs git (rejects on failure).
 * @param repo - The repo root.
 * @param path - The new worktree's folder (must not exist).
 * @param branch - The branch name wanted.
 * @param base - The commit a new branch starts from.
 * @returns The branch the worktree is on (`branch`, or `<branch>-N` when it is busy in a worktree with changes).
 */
export async function addWorktreeOnBranch(git: Git, repo: string, path: string, branch: string, base: string): Promise<string> {
  const exists = async (b: string) => /^[0-9a-f]{40}/.test((await git(repo, ["rev-parse", "--verify", "--quiet", `refs/heads/${b}^{commit}`]).catch(() => "")).trim());
  if (!(await exists(branch))) {
    await git(repo, ["worktree", "add", "-b", branch, path, base]);
    return branch;
  }
  await git(repo, ["worktree", "prune"]).catch(() => "");
  const holder = (await git(repo, ["worktree", "list", "--porcelain"]).catch(() => ""))
    .split(/\r?\n\r?\n/)
    .find((block) => /^branch refs\/heads\/(.+)$/m.exec(block)?.[1]?.trim() === branch);
  const held = holder ? /^worktree (.+)$/m.exec(holder)?.[1]?.trim() : undefined;
  if (held) {
    const dirty = (await git(held, ["status", "--porcelain"]).catch(() => "?")).trim() !== "";
    // `worktree remove` refuses a folder with changes or untracked files, so nothing unsaved can go.
    const freed = !dirty && (await git(repo, ["worktree", "remove", held]).then(() => true, () => false));
    if (!freed) {
      for (let i = 2; i <= 20; i++) {
        const other = `${branch}-${i}`;
        if (await exists(other)) continue;
        await git(repo, ["worktree", "add", "-b", other, path, base]);
        return other;
      }
      throw new Error(`The branch ${branch} is in use by another work folder with changes, and every other name for it is taken.`);
    }
  }
  const own = Number((await git(repo, ["rev-list", "--count", `${base}..refs/heads/${branch}`]).catch(() => "1")).trim()) || 0;
  // Commits of its own: the earlier work continues there. None: start it again from the base (-B moves it).
  await git(repo, own > 0 ? ["worktree", "add", path, branch] : ["worktree", "add", "-B", branch, path, base]);
  return branch;
}

/**
 * Makes a session's worktree.
 *
 * @param folder - A folder inside the user's git checkout.
 * @param name - From {@link worktreeName}.
 * @param git - Runs git.
 * @param opts - `branch`: its own branch name instead of `kesher/<name>` (the task inbox's `agy/…`); `base`: the
 *   commit to start from instead of HEAD; `copyIncluded: false`: do not copy `.worktreeinclude` files (such as `.env`)
 *   into it (a worktree an outside agent works in gets no secrets).
 */
export async function createSessionWorktree(folder: string, name: string, git: Git, opts: { branch?: string; base?: string; copyIncluded?: boolean } = {}): Promise<SessionWorktree> {
  if (!/^[a-z0-9-]{1,60}$/.test(name)) throw new Error("Bad worktree name.");
  let repo: string;
  try {
    repo = resolve((await git(folder, ["rev-parse", "--show-toplevel"])).trim());
  } catch {
    throw new Error("This folder is not a git project, so it cannot have a worktree. Start the session without one, or run `git init` there first.");
  }
  const base = (await git(repo, ["rev-parse", "--verify", `${opts.base ?? "HEAD"}^{commit}`]).catch(() => "")).trim();
  if (!base) throw new Error(opts.base ? `There is no commit ${opts.base} in this project.` : "The git project has no commit yet: commit once, then start a session in a worktree.");
  // A folder left by an earlier failed run (27.11: "'…/gcli-o-…-2' already exists" failed a GhostCLI task): forget
  // worktrees whose folders are gone, then take the next free folder name. The old folder is never deleted (it may
  // hold work).
  let path = worktreeFolder(repo, name);
  if (existsSync(path)) {
    await git(repo, ["worktree", "prune"]).catch(() => "");
    for (let i = 2; existsSync(path) && i <= 9; i++) path = worktreeFolder(repo, `${name}-${i}`.slice(-60).replace(/^-+/, ""));
    if (existsSync(path)) throw new Error("Every work folder name for this run is taken; remove old ones in Settings › Worktrees.");
  }
  const branch = opts.branch ?? `kesher/${name}`;
  if (!worktreesRoot) await excludeWorktrees(repo, git);
  await mkdir(dirname(path), { recursive: true });
  const onBranch = await addWorktreeOnBranch(git, repo, path, branch, base);
  // .worktreeinclude: ignored files (.env and the like) the new checkout needs.
  const want = opts.copyIncluded !== false && existsSync(join(repo, ".worktreeinclude")) ? await readFile(join(repo, ".worktreeinclude"), "utf8") : "";
  if (want.trim()) {
    // --directory: an ignored folder (node_modules) is one line, so the list stays short and .env is not cut off.
    const ignored = (await git(repo, ["ls-files", "--others", "--ignored", "--exclude-standard", "--directory"]).catch(() => "")).split(/\r?\n/);
    for (const f of includedFiles(want, ignored).filter((x) => !x.startsWith(".kesher/") && !x.startsWith(".kesher\\")).slice(0, 500)) {
      const to = join(path, f);
      await mkdir(dirname(to), { recursive: true });
      await copyFile(join(repo, f), to).catch(() => undefined);
    }
  }
  return { repo, path, branch: onBranch, base };
}

/** What a worktree holds that removing it would lose. */
export async function worktreeWork(wt: SessionWorktree, git: Git): Promise<{ changed: number; commits: number; gone: boolean }> {
  if (!existsSync(wt.path)) return { changed: 0, commits: 0, gone: true };
  const status = await git(wt.path, ["status", "--porcelain"]);
  const changed = status.split(/\r?\n/).filter((l) => l.trim()).length;
  const commits = Number((await git(wt.path, ["rev-list", "--count", `${wt.base}..HEAD`]).catch(() => "0")).trim()) || 0;
  return { changed, commits, gone: false };
}

/**
 * Removes a session's worktree and its branch.
 *
 * @param force - Remove even with work in it (the user said so).
 * @returns false when it holds work and `force` was not given.
 */
export async function removeSessionWorktree(wt: SessionWorktree, git: Git, force = false): Promise<boolean> {
  const work = await worktreeWork(wt, git);
  if (!force && (work.changed || work.commits)) return false;
  assertCwdOutside(wt.path);
  if (!work.gone) await gitRetry(git, wt.repo, ["worktree", "remove", "--force", wt.path]);
  else await gitRetry(git, wt.repo, ["worktree", "prune"]).catch(() => "");
  await git(wt.repo, ["branch", "-D", wt.branch]).catch(() => "");
  return true;
}

/** The folders KesherAI keeps a repo's worktrees under: `<repo>/.kesher/worktrees` and, when set, `<root>/<repo name>`. */
export function worktreesDirs(repo: string): string[] {
  return [join(repo, ".kesher", "worktrees"), ...(worktreesRoot ? [join(worktreesRoot, basename(repo))] : [])];
}

/** One finished worktree the sweep removed. */
export interface SweptWorktree {
  path: string;
  branch?: string;
  /** A leftover folder git no longer knows (its registration was pruned), removed as a plain folder. */
  orphan?: true;
  /** Only its packages (node_modules) were removed; the folder and its work stay. */
  deps?: true;
  /** Only its build output (Rust `target`, `dist` and the like) was removed; the folder and its work stay. */
  outputs?: true;
}

/** A task run's worktree folder: `<lane>-<task id>-<try>`, e.g. `gcli-r-20261208-36-2` or `codex-r-20261214-63-1`. */
const TASK_RUN_FOLDER = /^[a-z]+-[a-z]-\d{8}-\d+(-\d+)+$/;

/** Options of {@link sweepWorktrees}. */
export interface SweepOptions {
  /** Whether a task still uses this folder (running, waiting, needing approval): never touched. */
  isBusy?: (path: string) => boolean;
  /** Whether this folder's task is closed (merged, skipped, declined, or gone from the list): removed without the day's wait. */
  isClosed?: (path: string) => boolean;
  /** The time (ms). */
  now?: number;
  /** How old a finished worktree or a leftover folder must be before it goes; default 1 day. */
  minAgeMs?: number;
  /** How long an idle worktree keeps its packages (node_modules, rebuilt at the next run); default 1 day. */
  depsAfterMs?: number;
  /** At most this many idle folders keep their packages, the newest; older ones lose them first. Default 20. */
  maxWithDeps?: number;
  /** Below this much free space (GB) on the worktrees drive every idle folder loses its packages at once. Default 50. */
  minFreeGB?: number;
  /**
   * Whether a task is working in this folder right now. On a low drive the packages and build output of every other task
   * folder go, also of a task that only waits for its next run (they are made again then). Default {@link isBusy}.
   */
  isActive?: (path: string) => boolean;
  /** The free bytes of the drive that holds a folder (tests give their own). */
  freeBytes?: (dir: string) => Promise<number | undefined>;
}

/** Folder names a build writes to; removed only when git ignores them (a Rust `target` also by its cache tag). */
const OUTPUT_DIRS = new Set(["target", "dist", "build", "out", ".next", ".turbo", "coverage"]);

/**
 * The build output folders of a checkout: ignored folders with a build's name (and an untracked Rust `target` with
 * cargo's `CACHEDIR.TAG`). git lists a folder as one line only when nothing in it is tracked.
 *
 * @param path - The checkout (its own `.git` must be there, else git would answer for a parent repository).
 * @param git - Runs git.
 */
async function outputFolders(path: string, git: Git): Promise<string[]> {
  if (!existsSync(join(path, ".git"))) return [];
  const dirs = async (args: string[]) => (await git(path, ["ls-files", "-z", "--others", "--directory", ...args]).catch(() => "")).split("\0").filter((e) => e.endsWith("/")).map((e) => e.trim().slice(0, -1));
  const found = new Set((await dirs(["--ignored", "--exclude-standard"])).filter((d) => OUTPUT_DIRS.has(d.split("/").pop()!)));
  for (const d of await dirs([])) if (d.split("/").pop() === "target" && existsSync(join(path, d, "CACHEDIR.TAG"))) found.add(d);
  return [...found].map((d) => join(path, ...d.split("/")));
}

/**
 * Removes a checkout's build output, which the next build makes again.
 *
 * @param path - The checkout.
 * @param git - Runs git.
 * @returns Whether any were removed.
 */
export async function dropOutputs(path: string, git: Git): Promise<boolean> {
  let any = false;
  for (const d of await outputFolders(path, git)) if (await removeFolder(d)) any = true;
  return any;
}

/** The package folders of a checkout: `node_modules` at its root and in each workspace package (packages, apps, tools). */
async function depsFolders(path: string): Promise<string[]> {
  const out = [join(path, "node_modules")];
  for (const group of ["packages", "apps", "tools"]) for (const d of await readdir(join(path, group)).catch(() => [])) out.push(join(path, group, d, "node_modules"));
  return out.filter((p) => existsSync(p));
}

/**
 * Removes a folder for good, also when Node cannot (14.12: hundreds of worktree folders stayed half-removed because
 * `git worktree remove` and `rm` gave up on long package paths). On Windows the fallback is `rmdir /s /q` on the long
 * `\\?\` path, which removes junctions without following them, so nothing outside the folder is touched.
 *
 * @param path - The folder.
 * @returns Whether it is gone.
 */
export async function removeFolder(path: string): Promise<boolean> {
  if (parse(resolve(path)).root === resolve(path)) return false; // never a drive or file system root
  await rm(path, { recursive: true, force: true, maxRetries: 3 }).catch(() => undefined);
  if (existsSync(path) && process.platform === "win32") {
    const long = `\\\\?\\${resolve(path)}`;
    // Read-only files (git objects, package caches) make rmdir fail: clear the attribute first.
    await new Promise<void>((done) => {
      const a = spawn("cmd.exe", ["/d", "/c", "attrib", "-R", `${long}\\*`, "/S", "/D"], { windowsHide: true, stdio: "ignore" });
      a.on("error", () => done());
      a.on("close", () => done());
    });
    await new Promise<void>((done) => {
      const p = spawn("cmd.exe", ["/d", "/c", "rmdir", "/s", "/q", long], { windowsHide: true, stdio: "ignore" });
      p.on("error", () => done());
      p.on("close", () => done());
    });
  }
  return !existsSync(path);
}

/**
 * Removes a checkout's packages (node_modules), which are most of its size and are installed again at the next run.
 *
 * @param path - The checkout.
 * @returns Whether any were removed.
 */
export async function dropDeps(path: string): Promise<boolean> {
  let any = false;
  for (const d of await depsFolders(path)) if (await removeFolder(d)) any = true;
  return any;
}

/**
 * The sweep (every few hours): cleans the worktrees of `repo` that KesherAI made (under the worktrees folder or
 * `<repo>/.kesher/worktrees`). A folder a task still uses is never touched. Then:
 * - A worktree with no uncommitted or untracked files goes when its task is closed (merged, skipped, declined, gone from
 *   the list) and its commits stay on a branch or a remote, or when it was last touched over a day ago and its HEAD is on a remote branch.
 *   A folder git leaves half-removed is removed in full ({@link removeFolder}).
 * - A leftover folder git no longer knows goes after a day.
 * - The packages (node_modules) of an idle worktree go after a day, and beyond the newest `maxWithDeps` at once, and
 *   all of them when the drive has under `minFreeGB` free; its work (commits, files) stays.
 * - The build output (Rust `target`, `dist`, …) of a finished task's folder goes at once ({@link dropOutputs}).
 * Then `git worktree prune`.
 *
 * @param repo - The repo root.
 * @param git - Runs git.
 * @param o - See {@link SweepOptions}.
 * @returns What was removed.
 */
export async function sweepWorktrees(repo: string, git: Git, o: SweepOptions = {}): Promise<SweptWorktree[]> {
  const now = o.now ?? Date.now();
  const minAge = o.minAgeMs ?? 24 * 3600_000;
  // Real, long paths on both sides: git prints long paths with "/", while a folder can be reached through a short 8.3
  // name or a link (Windows temp folders do), and a mismatch would treat a live worktree as an orphan.
  const real = (p: string) => {
    try {
      return realpathSync.native(p).toLowerCase();
    } catch {
      return resolve(p).toLowerCase();
    }
  };
  const inside = (p: string, root: string) => real(p).startsWith(`${real(root)}${sep}`);
  const roots = worktreesDirs(repo);
  // No list, no sweep: without it every folder would look forgotten, unsaved work included.
  const list = await git(repo, ["worktree", "list", "--porcelain"]).catch(() => undefined);
  if (list === undefined) return [];
  const listed = list.split(/\r?\n\r?\n/);
  const removed: SweptWorktree[] = [];
  const known = new Set<string>();
  for (const block of listed) {
    const path = /^worktree (.+)$/m.exec(block)?.[1]?.trim();
    if (path) known.add(real(path));
    if (!path || !roots.some((r) => inside(path, r))) continue;
    if (o.isBusy?.(path)) continue;
    const branch = /^branch refs\/heads\/(.+)$/m.exec(block)?.[1]?.trim();
    const touched = await stat(path).then((st) => st.mtimeMs).catch(() => undefined);
    if (touched !== undefined) {
      const onRemote = (await git(path, ["branch", "-r", "--contains", "HEAD"]).catch(() => "")).trim();
      // Closed: its task was merged, skipped or dropped. Then the day's wait does not apply. (Not "HEAD on main": a new
      // chat's worktree is on main too. A pool slot, `pool-<lane>-<n>`, sits on main between tasks: the old rule only.)
      const closed = !basename(path).startsWith("pool-") && o.isClosed?.(path) === true;
      if (!closed && now - touched < minAge) continue;
      // Uncommitted work keeps the folder, closed or not. Lines that are only deletions (a half-removed folder) hold nothing.
      const status = (await git(path, ["status", "--porcelain"]).catch(() => "x")).split(/\r?\n/).filter((l) => l.trim());
      if (status.some((l) => !/^( D|D ) /.test(l))) continue;
      // So does a HEAD that nothing else holds: a closed task's branch keeps its commits after the folder goes.
      if (!onRemote && !(closed && branch)) continue;
      if (real(process.cwd()) === real(path) || real(process.cwd()).startsWith(`${real(path)}${sep}`)) continue;
      await gitRetry(git, repo, ["worktree", "remove", "--force", path]).catch(() => "");
      if (existsSync(path) && !(await removeFolder(path))) continue;
    }
    removed.push({ path, ...(branch ? { branch } : {}) });
  }
  await git(repo, ["worktree", "prune"]).catch(() => "");
  // Orphans: folders directly under a worktrees folder that git has forgotten (a pushed branch kept the work).
  for (const root of roots) {
    for (const d of await readdir(root).catch(() => [])) {
      const path = join(root, d);
      if (known.has(real(path)) || o.isBusy?.(path)) continue;
      // A link or junction that leads out of the worktrees folder is never followed into a delete.
      if (!isInsideAnyRoot(real(path), [real(root)], true)) continue;
      // A live worktree of another repository (two projects with one folder name share a root) is not forgotten.
      const link = /^gitdir: (.+)$/m.exec(await readFile(join(path, ".git"), "utf8").catch(() => ""))?.[1]?.trim();
      if (link && existsSync(resolve(path, link))) continue;
      const touched = await stat(path).then((st) => (st.isDirectory() ? st.mtimeMs : undefined)).catch(() => undefined);
      if (touched === undefined || now - touched < minAge) continue;
      if (await removeFolder(path)) removed.push({ path, orphan: true });
    }
  }
  // Packages of idle folders: after a day, beyond the newest few, or all when the drive runs low.
  const depsAfter = o.depsAfterMs ?? 24 * 3600_000;
  const keep = o.maxWithDeps ?? 20;
  const minFree = (o.minFreeGB ?? 50) * 1024 ** 3;
  for (const root of roots) {
    const free = o.freeBytes ? await o.freeBytes(root) : await statfs(root).then((f) => f.bavail * f.bsize).catch(() => undefined);
    const low = free !== undefined && free < minFree;
    const inUse = (p: string) => (low && o.isActive ? o.isActive(p) : o.isBusy?.(p)) === true;
    const withDeps: Array<{ path: string; touched: number }> = [];
    for (const d of await readdir(root).catch(() => [])) {
      const path = join(root, d);
      // Pool slots keep their packages (that is what makes the next start quick) unless the drive runs low.
      // Only a task run's folder (`<lane>-<task id>-<try>`): a code chat's worktree may be in use without a task knowing.
      if (!TASK_RUN_FOLDER.test(d) && !(low && d.startsWith("pool-"))) continue;
      if (inUse(path)) continue;
      // Build output goes at once: it is the big part (a Rust target is many GB) and the next build makes it again.
      if (await dropOutputs(path, git)) removed.push({ path, outputs: true });
      if (!existsSync(join(path, "node_modules"))) continue;
      const touched = await stat(path).then((st) => (st.isDirectory() ? st.mtimeMs : undefined)).catch(() => undefined);
      if (touched !== undefined) withDeps.push({ path, touched });
    }
    withDeps.sort((x, y) => y.touched - x.touched);
    for (const [i, w] of withDeps.entries()) {
      if (!low && i < keep && now - w.touched < depsAfter) continue;
      if (await dropDeps(w.path)) removed.push({ path: w.path, deps: true });
    }
  }
  return removed;
}

/** Empty folders left under the worktrees folder after removals (`<root>/<repo name>`), best effort. */
export async function tidyWorktreesRoot(): Promise<void> {
  if (!worktreesRoot) return;
  for (const d of await readdir(worktreesRoot).catch(() => [])) {
    const dir = join(worktreesRoot, d);
    if (!(await readdir(dir).catch(() => ["x"])).length) await rmdir(dir).catch(() => undefined);
  }
}
