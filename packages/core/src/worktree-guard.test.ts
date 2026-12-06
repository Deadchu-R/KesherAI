import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { runIn } from "./run-in.js";
import { gitdirOf, isOwnWorktree, type GitText } from "./worktree-guard.js";

const git: GitText = async (cwd, args) => {
  const r = await runIn(cwd, "git", args, false);
  if (r.code) throw new Error(r.out);
  return r.out;
};

/** A repo with one commit, and a worktree of it inside the repo (where KesherAI puts them by default). */
async function repoWithWorktree(): Promise<{ repo: string; wt: string }> {
  const repo = await mkdtemp(join(tmpdir(), "kesher-guard-"));
  await git(repo, ["init", "-q", "-b", "main"]);
  await writeFile(join(repo, "a.txt"), "a\n");
  await git(repo, ["add", "."]);
  await git(repo, ["-c", "user.name=t", "-c", "user.email=t@example.invalid", "commit", "-qm", "first"]);
  const wt = join(repo, ".kesher", "worktrees", "one");
  await mkdir(join(repo, ".kesher", "worktrees"), { recursive: true });
  await git(repo, ["worktree", "add", "-q", "--detach", wt]);
  return { repo, wt };
}

test("gitdirOf reads a worktree's .git file", () => {
  assert.equal(gitdirOf("gitdir: /r/.git/worktrees/one\n", "/x"), resolve("/r/.git/worktrees/one"));
  assert.equal(gitdirOf("gitdir: ../.git/worktrees/one", "/r/wt"), resolve("/r/.git/worktrees/one"));
  assert.equal(gitdirOf("[core]\n", "/x"), undefined);
});

test("isOwnWorktree: a real worktree of the repo passes", async () => {
  const { repo, wt } = await repoWithWorktree();
  assert.equal(await isOwnWorktree(wt, repo, git), true);
  assert.equal(await isOwnWorktree(wt, wt, git), true, "the repo may be given as any of its worktrees");
  await rm(repo, { recursive: true, force: true });
});

/** Windows can hold a file for a moment after git touched it (EPERM): try again a few times. */
async function retry(f: () => Promise<unknown>): Promise<void> {
  for (let i = 0; ; i++) {
    try {
      await f();
      return;
    } catch (e) {
      if (i >= 8) throw e;
      await new Promise((r) => setTimeout(r, 150));
    }
  }
}

test("isOwnWorktree: a lost .git link, the main checkout, another repo's worktree or a plain folder fail", async () => {
  const { repo, wt } = await repoWithWorktree();
  const other = await repoWithWorktree();
  assert.equal(await isOwnWorktree(repo, repo, git), false, "the user's own checkout (a .git folder) is never reset");
  assert.equal(await isOwnWorktree(other.wt, repo, git), false, "a worktree of another repo");
  assert.equal(await isOwnWorktree(join(repo, "missing"), repo, git), false);
  await retry(async () => { await rm(join(wt, ".git"), { force: true }); await writeFile(join(wt, ".git"), "not a link\n"); });
  assert.equal(await isOwnWorktree(wt, repo, git), false, "a broken .git file");
  await retry(() => rm(join(wt, ".git"), { force: true }));
  assert.equal(await isOwnWorktree(wt, repo, git), false, "no .git: git would walk up to the user's checkout");
  await rm(repo, { recursive: true, force: true });
  await rm(other.repo, { recursive: true, force: true });
});
