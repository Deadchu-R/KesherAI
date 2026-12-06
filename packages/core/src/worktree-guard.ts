import { lstat, readFile, realpath } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";

/**
 * The check that must pass before KesherAI throws work away in one of its own worktrees (`reset --hard`,
 * `checkout --force`, `clean -f`).
 *
 * Why: git finds its repo by walking up from the folder. A worktree whose `.git` link is gone (a task deleted it, the
 * folder broke, a copy without it) lies inside or next to the user's own checkout, so git would run in THAT checkout
 * and throw the user's uncommitted changes away. A folder counts as a worktree of the repo only when:
 * 1. it has its own `.git` FILE (a linked worktree; a `.git` folder is a separate clone or the main checkout),
 * 2. that file points into the repo's own `worktrees` folder (`<common git dir>/worktrees/<name>`), and
 * 3. git, run in the folder, says its top level is the folder itself.
 */

/** Runs git in a folder; resolves to its output, and rejects (or resolves to "") when git fails. */
export type GitText = (cwd: string, args: string[]) => Promise<string>;

/** The same path for both sides of a comparison: real (symlinks, /private/var on macOS), resolved, any case on Windows. */
async function samePath(p: string): Promise<string> {
  const r = await realpath(resolve(p)).catch(() => resolve(p));
  return process.platform === "win32" ? r.toLowerCase().replace(/\\/g, "/") : r;
}

/**
 * The folder a worktree's `.git` file points to (`gitdir: <path>`, relative to the folder when not absolute).
 *
 * @param text - The `.git` file's text.
 * @param dir - The worktree folder (for a relative path).
 * @returns The path, or undefined when the text is not a `gitdir:` line.
 */
export function gitdirOf(text: string, dir: string): string | undefined {
  const m = /^gitdir:\s*(.+?)\s*$/m.exec(text);
  return m?.[1] ? resolve(dir, m[1]) : undefined;
}

/**
 * Whether `dir` is a linked worktree of `repo` that git works on directly, so a forced reset, checkout or clean run in
 * it changes only that folder. False on any doubt (no `.git` file, it points elsewhere, git fails or walks up).
 *
 * @param dir - The worktree folder.
 * @param repo - The main repo (or any worktree of it) the folder was made from.
 * @param git - Runs git (output text; a failure rejects or gives "").
 */
export async function isOwnWorktree(dir: string, repo: string, git: GitText): Promise<boolean> {
  try {
    const dotGit = join(dir, ".git");
    if (!(await lstat(dotGit)).isFile()) return false;
    const gitdir = gitdirOf(await readFile(dotGit, "utf8"), dir);
    if (!gitdir) return false;
    const common = (await git(repo, ["rev-parse", "--git-common-dir"]).catch(() => "")).trim();
    if (!common) return false;
    if ((await samePath(dirname(gitdir))) !== (await samePath(join(resolve(repo, common), "worktrees")))) return false;
    const top = (await git(dir, ["rev-parse", "--show-toplevel"]).catch(() => "")).trim();
    return !!top && (await samePath(top)) === (await samePath(dir));
  } catch {
    return false;
  }
}
