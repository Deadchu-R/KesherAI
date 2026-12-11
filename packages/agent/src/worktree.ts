import { mkdir, readFile, writeFile } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";
import { runShell } from "./shell.js";

/**
 * Metadata for a session-scoped Git worktree. The agent creates one per coding
 * session so concurrent runs never touch the same working tree, and removes it
 * when the session ends.
 */
export interface WorktreeSession {
  /** Absolute path of the worktree's working directory. */
  path: string;
  /** Branch name created for this session. */
  branch: string;
  /** Base ref (branch or SHA) the worktree was created from. */
  base: string;
}

/**
 * Creates an isolated Git worktree for a coding session. Each session gets its
 * own branch and working directory under `parentDir`, so parallel sessions do
 * not clobber each other's files or checkpoints.
 *
 * @param repoRoot - Absolute path of the main repository.
 * @param sessionId - Unique session identifier (used in the branch name).
 * @param parentDir - Directory that will hold the worktree folder.
 * @param baseRef - Branch or SHA to start from (defaults to HEAD).
 * @returns The new worktree's metadata.
 */
export async function createSessionWorktree(
 repoRoot: string,
 sessionId: string,
 parentDir: string,
 signal: AbortSignal,
 baseRef = "HEAD",
): Promise<WorktreeSession> {
 const safeId = sessionId.replace(/[^a-zA-Z0-9_-]/g, "-").slice(0, 48);
 const branch = `kesher/session-${safeId}`;
 const worktreePath = join(parentDir, `session-${safeId}`);
 await mkdir(dirname(worktreePath), { recursive: true });
 const create = await runShell(
 `git worktree add -b ${branch} "${worktreePath}" ${baseRef}`,
 repoRoot,
 30_000,
 signal,
 );
 if (create.code !== 0) {
 throw new Error(`Failed to create worktree: ${create.output.trim().slice(-500)}`);
 }
 return { path: resolve(worktreePath), branch, base: baseRef };
}

/**
 * Removes a session worktree and its branch. Safe to call even if the worktree
 * is already gone (idempotent).
 *
 * @param repoRoot - Absolute path of the main repository.
 * @param session - The worktree session to remove.
 */
export async function removeSessionWorktree(
  repoRoot: string,
  session: WorktreeSession,
  signal: AbortSignal,
): Promise<void> {
  await runShell(`git worktree remove --force "${session.path}"`, repoRoot, 30_000, signal).catch(() => undefined);
  await runShell(`git branch -D ${session.branch}`, repoRoot, 15_000, signal).catch(() => undefined);
}

/**
 * Persists the list of files a session touched inside the worktree, so
 * checkpoints and reverts only act on those files (never on another session's
 * changes).
 *
 * @param worktreePath - Absolute path of the session's worktree.
 * @param files - Paths relative to the worktree root.
 */
export async function writeSessionTouched(worktreePath: string, files: readonly string[]): Promise<void> {
  const manifest = join(worktreePath, ".kesher-session-touched.json");
  await writeFile(manifest, JSON.stringify([...new Set(files)], null, 2), "utf8");
}

/**
 * Reads the list of files a session touched. Returns an empty list when the
 * manifest is missing (the session predates tracking).
 *
 * @param worktreePath - Absolute path of the session's worktree.
 */
export async function readSessionTouched(worktreePath: string): Promise<string[]> {
  const manifest = join(worktreePath, ".kesher-session-touched.json");
  try {
    const raw = await readFile(manifest, "utf8");
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed.filter((f): f is string => typeof f === "string") : [];
  } catch {
    return [];
  }
}