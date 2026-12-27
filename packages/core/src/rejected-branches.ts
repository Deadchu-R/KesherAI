/**
 * Deletes the review branch of a task the owner rejected, once its kept days are over (`ownerReview.keepUntil`,
 * task-review.ts `keepExpired`). Always on, run by the inbox's automatic cleanup. On any doubt the branch is kept.
 * Local branch only: a copy on a remote is never touched (the log line says so), nothing is pushed or forced.
 */
import type { InboxTaskView } from "@kesher/shared";
import type { Git } from "./session-worktrees.js";
import { keepExpired } from "./task-review.js";

/** The task fields this needs. */
export type RejectedTask = Pick<InboxTaskView, "id" | "status" | "branch" | "ownerReview">;

/** One deleted branch: enough to bring it back with `git branch <branch> <commit>`. */
export interface DeletedBranch {
  taskId: string;
  branch: string;
  /** The full commit id the branch pointed to. */
  commit: string;
  /** A branch of that name also exists on a remote (left alone). */
  onRemote: boolean;
}

/** Options of {@link deleteExpiredRejected}. */
export interface RejectedOptions {
  /** The time (ms). */
  now?: number;
  /** Called after the commit id is known and before the deletion. */
  onDelete?: (d: DeletedBranch) => void;
}

/** Branches of the task lanes only (never main, release or a work branch). */
const TASK_BRANCH = /^(agy|ocgo|gcli|claude|codex|gem|task|kesher)\/[a-z0-9][a-z0-9._/-]*$/;

/** The log line for one deletion. */
export function deletedBranchLine(d: DeletedBranch): string {
  return `Deleted local branch ${d.branch} of rejected task ${d.taskId} (kept days over); it was at ${d.commit}${d.onRemote ? "; the copy on the remote was left" : ""}.`;
}

/**
 * Deletes the local branches of rejected tasks whose keep time is over.
 *
 * @param repo - The repo root.
 * @param git - Runs git with an argument array (throws on a failure).
 * @param tasks - All tasks of the inbox.
 * @param o - See {@link RejectedOptions}.
 * @returns What was deleted.
 */
export async function deleteExpiredRejected(repo: string, git: Git, tasks: RejectedTask[], o: RejectedOptions = {}): Promise<DeletedBranch[]> {
  const now = o.now ?? Date.now();
  const out: DeletedBranch[] = [];
  const tip = async (ref: string) => (await git(repo, ["rev-parse", "--verify", "-q", ref]).catch(() => "")).trim();
  const current = (await git(repo, ["symbolic-ref", "-q", "HEAD"]).catch(() => "")).trim().replace(/^refs\/heads\//, "");
  const blocks = (await git(repo, ["worktree", "list", "--porcelain"]).catch(() => "")).split(/\r?\n\r?\n/);
  const remotes = (await git(repo, ["for-each-ref", "--format=%(refname)", "refs/remotes"]).catch(() => "")).split(/\r?\n/);
  for (const t of tasks) {
    const branch = t.branch;
    if (!branch || t.ownerReview?.decision !== "rejected" || !keepExpired(t, now)) continue;
    if (!TASK_BRANCH.test(branch) || branch.includes("..") || branch.endsWith("/") || branch.endsWith(".lock") || branch === current) continue;
    // Another task on the same branch that is open, waiting for review or approved keeps it.
    if (tasks.some((u) => u !== t && u.branch === branch && !keepExpired(u, now))) continue;
    const commit = await tip(`refs/heads/${branch}`);
    if (!/^[0-9a-f]{40,64}$/.test(commit)) continue;
    // A worktree that has it checked out must be clean (git itself refuses to delete a checked-out branch).
    let dirty = false;
    for (const b of blocks) {
      if (!new RegExp(`^branch refs/heads/${branch.replace(/[.*+?^${}()|[\]\\/]/g, "\\$&")}\\s*$`, "m").test(b)) continue;
      const path = /^worktree (.+)$/m.exec(b)?.[1]?.trim();
      const status = path ? await git(path, ["status", "--porcelain", "--untracked-files=normal"]).catch(() => "x") : "x";
      if (status.trim()) dirty = true;
    }
    if (dirty) continue;
    const d: DeletedBranch = { taskId: t.id, branch, commit, onRemote: remotes.some((r) => r.endsWith(`/${branch}`)) };
    o.onDelete?.(d);
    if (await git(repo, ["branch", "-D", branch]).then(() => true, () => false)) out.push(d);
  }
  return out;
}
