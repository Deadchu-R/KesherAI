/**
 * Reused work folders for task-inbox runs (Roee, 06.12: the biggest git churn left on the PC was a `git worktree add`
 * and a `git worktree remove` for every Antigravity / OpenCode / Claude task: each one writes, then deletes, the whole
 * checkout under the antivirus, and every new folder installs its packages again).
 *
 * Each lane (executor) keeps up to {@link POOL_SLOTS} folders, `pool-<lane>-<n>` under the worktrees folder. A finished
 * task whose work is safe (pushed, or nothing to keep) gives its folder back: a forced checkout of the commit it is on,
 * detached (so the branch is free again), then `git clean` of everything but `node_modules`, and a marker file next to
 * the folder with that commit. The next task of the lane takes a free folder and starts its branch at its base there:
 * a few small git runs instead of a full checkout, and the packages stay.
 *
 * Safety: a folder is reused only when its marker is there and it is still detached, clean and on the marked commit;
 * anything else (a run cut off by a restart, a blocked task's kept work) is left alone, and the daily sweep
 * (session-worktrees.ts `sweepWorktrees`) removes it once it is safe on the remote. When no folder can be taken (the
 * task's branch already exists, every slot is busy, a git step fails) the caller uses the old path, a new folder per
 * task ({@link WorktreePool.take} returns undefined).
 */
import { existsSync } from "node:fs";
import { mkdir, readFile, realpath, rm, writeFile } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";
import { excludeWorktrees, getWorktreesRoot, worktreeFolder, type Git, type SessionWorktree } from "./session-worktrees.js";

/** How many reused folders one lane may keep (more tasks at once fall back to a folder per task). */
export const POOL_SLOTS = 4;

/** What a `[perf]` worktree line measured. */
export type WorktreeOp = "add" | "remove" | "reuse" | "reset";

/**
 * The main.log line for one worktree step, e.g. `[perf] worktree reuse ms=420 lane=opencode`.
 *
 * @param op - The step: a new folder (`add`), a removed one (`remove`), a pooled one taken (`reuse`) or given back (`reset`).
 * @param ms - How long it took.
 * @param lane - The executor (`antigravity`, `opencode`, ...); left out when not known.
 */
export function worktreePerfLine(op: WorktreeOp, ms: number, lane?: string): string {
  return `[perf] worktree ${op} ms=${Math.max(0, Math.round(ms))}${lane ? ` lane=${lane}` : ""}`;
}

/** A slot in use: the lane and the task. */
interface Held {
  lane: string;
  task: string;
  repo: string;
}

/**
 * Whether `git status --porcelain=v2 --branch` shows a detached, clean checkout on `sha`.
 *
 * @param status - The command's output.
 * @param sha - The commit the marker names.
 */
export function freeSlotStatus(status: string, sha: string): boolean {
  const lines = status.split(/\r?\n/).filter((l) => l.trim());
  const oid = lines.find((l) => l.startsWith("# branch.oid "))?.slice("# branch.oid ".length).trim();
  const head = lines.find((l) => l.startsWith("# branch.head "))?.slice("# branch.head ".length).trim();
  return head === "(detached)" && !!oid && oid === sha && lines.every((l) => l.startsWith("#"));
}

/** The reused work folders of the task inbox (one pool for the whole app). */
export class WorktreePool {
  private readonly held = new Map<string, Held>();

  /**
   * @param git - Runs git (rejects on failure); the inbox passes its limited, light git runner.
   * @param o - `slots`: folders per lane (default {@link POOL_SLOTS}); `log`: where `[perf]` lines go (default
   *   console.info); `clock`: milliseconds (tests).
   */
  constructor(
    private readonly git: Git,
    private readonly o: { slots?: number; log?: (line: string) => void; clock?: () => number } = {},
  ) {}

  private log(line: string): void {
    (this.o.log ?? console.info)(line);
  }

  private ms(): number {
    return (this.o.clock ?? Date.now)();
  }

  /** Whether a folder is a pool slot a task is using now (the daily sweep leaves it alone). */
  isBusy(path: string): boolean {
    return this.held.has(path);
  }

  /** Whether a task already works in a pool slot (a second start of it is a duplicate). */
  holds(task: string): boolean {
    for (const h of this.held.values()) if (h.task === task) return true;
    return false;
  }

  /** How many slots are in use now. */
  get busyCount(): number {
    return this.held.size;
  }

  /** The marker file of a slot: next to the folder, so it is never inside a checkout or a commit. */
  private marker(path: string): string {
    return `${path}.free`;
  }

  /**
   * Takes a work folder for a task: a free slot of the lane, its branch made at `base`; or a new slot folder.
   *
   * @param repo - The repo root.
   * @param lane - The executor, `[a-z0-9-]` (it is part of the folder name).
   * @param task - The task id (for {@link holds}).
   * @param want - `branch`: the task's new branch (must not exist yet); `base`: the commit or ref it starts from.
   * @returns The worktree, or undefined when the caller should make its own folder as before.
   */
  async take(repo: string, lane: string, task: string, want: { branch: string; base: string }): Promise<SessionWorktree | undefined> {
    if (!/^[a-z0-9-]{1,20}$/.test(lane)) return undefined;
    const t0 = this.ms();
    // A branch left by an earlier run: the old path knows how to reuse or move it (addWorktreeOnBranch).
    const branchSha = await this.git(repo, ["rev-parse", "--verify", "--quiet", `refs/heads/${want.branch}^{commit}`]).catch(() => "");
    if (branchSha.trim()) return undefined;
    const base = (await this.git(repo, ["rev-parse", "--verify", `${want.base}^{commit}`]).catch(() => "")).trim();
    if (!/^[0-9a-f]{40}$/.test(base)) return undefined;
    const slots = Math.max(1, this.o.slots ?? POOL_SLOTS);
    for (let n = 1; n <= slots; n++) {
      const path = worktreeFolder(repo, `pool-${lane}-${n}`);
      if (this.held.has(path)) continue;
      // Reserved before the first await, so two starts at once never take the same folder.
      this.held.set(path, { lane, task, repo });
      try {
        const wt = existsSync(path) ? await this.reuse(path, want.branch, base) : await this.add(repo, path, want.branch, base);
        if (wt) {
          this.log(worktreePerfLine(wt.reused ? "reuse" : "add", this.ms() - t0, lane));
          return { repo, path, branch: want.branch, base };
        }
      } catch {
        /* this slot cannot be used now: try the next */
      }
      this.held.delete(path);
    }
    return undefined;
  }

  /** A free slot made ready for a branch, or undefined when it is not free (left as it is). */
  private async reuse(path: string, branch: string, base: string): Promise<{ reused: true } | undefined> {
    const sha = (await readFile(this.marker(path), "utf8").catch(() => "")).trim();
    // No marker: not given back by a finished task (a cut-off run, kept work). A folder without `.git` is not a checkout.
    if (!/^[0-9a-f]{40}$/.test(sha) || !existsSync(join(path, ".git"))) return undefined;
    if (!freeSlotStatus(await this.git(path, ["status", "--porcelain=v2", "--branch"]), sha)) return undefined;
    await rm(this.marker(path), { force: true });
    try {
      await this.git(path, ["checkout", "--quiet", "--no-track", "-b", branch, base]);
    } catch (e) {
      // Still detached and clean: give the marker back, so the next task may try.
      await writeFile(this.marker(path), sha).catch(() => undefined);
      throw e;
    }
    return { reused: true };
  }

  /** A new slot folder on a new branch at `base`. */
  private async add(repo: string, path: string, branch: string, base: string): Promise<{ reused: false }> {
    // A marker left after the sweep removed an idle folder.
    await rm(this.marker(path), { force: true });
    if (!getWorktreesRoot()) await excludeWorktrees(repo, this.git);
    await mkdir(dirname(path), { recursive: true });
    try {
      await this.git(repo, ["worktree", "add", "--quiet", "-b", branch, path, base]);
    } catch {
      // The folder is gone but git still lists it ("missing but already registered"): forget it, then once more.
      await this.git(repo, ["worktree", "prune"]).catch(() => "");
      await this.git(repo, ["branch", "-D", branch]).catch(() => "");
      await this.git(repo, ["worktree", "add", "--quiet", "-b", branch, path, base]);
    }
    return { reused: false };
  }

  /**
   * Whether git, run in the folder, works on that folder's own worktree (its top level is the folder itself).
   *
   * @param path - The slot's folder.
   */
  private async ownCheckout(path: string): Promise<boolean> {
    if (!existsSync(join(path, ".git"))) return false;
    const top = (await this.git(path, ["rev-parse", "--show-toplevel"]).catch(() => "")).trim();
    if (!top) return false;
    // Real paths on both sides (git prints the real one: /private/var on macOS, forward slashes on Windows).
    const same = async (p: string) => {
      const r = await realpath(resolve(p)).catch(() => resolve(p));
      return process.platform === "win32" ? r.toLowerCase() : r;
    };
    return (await same(top)) === (await same(path));
  }

  /**
   * Gives a task's folder back after its work is safe (pushed, or nothing to keep): everything in it is thrown away
   * except `node_modules`, and it waits detached for the next task. A folder that is not a pool slot is left to the
   * caller (false). A slot that is not its own worktree any more is removed instead of reset.
   *
   * @param path - The task's worktree.
   * @returns true when the folder was a pool slot (given back, or removed when giving it back failed).
   */
  async release(path: string): Promise<boolean> {
    const h = this.held.get(path);
    if (!h) return false;
    const t0 = this.ms();
    try {
      // The forced checkout and clean run only in the slot itself: a slot whose `.git` link is gone (a task deleted it,
      // or the folder broke) would make git walk up to the user's own checkout and throw its changes away.
      if (!(await this.ownCheckout(path))) throw new Error("Not the slot's own worktree.");
      // One forced checkout drops the changes and frees the branch; clean drops new and ignored files but the packages.
      await this.git(path, ["checkout", "--quiet", "--force", "--detach"]);
      await this.git(path, ["clean", "-ffdxq", "-e", "node_modules"]);
      const sha = (await this.git(path, ["rev-parse", "HEAD"])).trim();
      if (!/^[0-9a-f]{40}$/.test(sha)) throw new Error("No HEAD.");
      await writeFile(this.marker(path), sha);
      this.log(worktreePerfLine("reset", this.ms() - t0, h.lane));
    } catch {
      // Could not be made clean: removed as before (a new folder is made for the next task).
      await rm(this.marker(path), { force: true }).catch(() => undefined);
      await this.git(h.repo, ["worktree", "remove", "--force", path]).catch(() => "");
      await this.git(h.repo, ["worktree", "prune"]).catch(() => "");
      this.log(worktreePerfLine("remove", this.ms() - t0, h.lane));
    } finally {
      this.held.delete(path);
    }
    return true;
  }

  /**
   * Lets go of a slot whose work stays in it (blocked, or the push failed): it is not reused (no marker) until the
   * daily sweep removes it once the work is safe on the remote.
   *
   * @param path - The task's worktree.
   */
  keep(path: string): void {
    this.held.delete(path);
  }
}
