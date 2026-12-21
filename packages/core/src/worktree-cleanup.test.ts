import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, writeFile } from "node:fs/promises";
import { existsSync, realpathSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { runIn } from "./run-in.js";
import { setWorktreesRoot, type Git } from "./session-worktrees.js";
import { cleanupLine, cleanupWorktrees, recoverWorktree, runTaskId } from "./worktree-cleanup.js";

const git: Git = async (cwd, args) => {
  const r = await runIn(cwd, "git", args, false);
  if (r.code) throw new Error(r.out);
  return r.out;
};

/** The same folder, whatever the spelling (git lists long names with `/`, a Windows temp folder may be an 8.3 short name). */
const same = (a: string, b: string): boolean => realpathSync.native(a).toLowerCase() === realpathSync.native(b).toLowerCase();

async function setup() {
  setWorktreesRoot(undefined);
  const repo = await mkdtemp(join(tmpdir(), "kesher-wtc-"));
  await git(repo, ["init", "-q", "-b", "main"]);
  await git(repo, ["config", "user.email", "t@example.com"]);
  await git(repo, ["config", "user.name", "t"]);
  await writeFile(join(repo, "a.txt"), "a\n");
  await git(repo, ["add", "."]);
  await git(repo, ["commit", "-qm", "first"]);
  const add = async (folder: string, commit?: string) => {
    const path = join(repo, ".kesher", "worktrees", folder);
    await git(repo, ["worktree", "add", "-q", "-b", `kesher/${folder}`, path, "main"]);
    if (commit) {
      await writeFile(join(path, `${commit}.txt`), `${commit}\n`);
      await git(path, ["add", "."]);
      await git(path, ["commit", "-qm", commit, "--date=2026-01-01T00:00:00Z"]);
    }
    return path;
  };
  return { repo, add };
}

test("run folders name their task", () => {
  assert.equal(runTaskId("codex-r-20261214-63-2"), "r-20261214-63");
  assert.equal(runTaskId("fix-the-bug-11140030-ab12"), undefined);
});

test("cleanup removes merged and commit-less runs, keeps unmerged work, dirty and busy folders", async () => {
  const { repo, add } = await setup();
  const merged = await add("codex-r-20261220-1-1", "m");
  const unmerged = await add("codex-r-20261220-2-1", "u");
  const dirty = await add("codex-r-20261220-3-1", "d");
  const busy = await add("codex-r-20261220-4-1", "b");
  const empty = await add("codex-r-20261220-5-1");
  await git(repo, ["merge", "-q", "--no-ff", "-m", "merge", "kesher/codex-r-20261220-1-1", "kesher/codex-r-20261220-3-1", "kesher/codex-r-20261220-4-1"]);
  await writeFile(join(dirty, "x.txt"), "uncommitted\n");
  const plan = await cleanupWorktrees(repo, git, { dryRun: true, isBusy: (p) => same(p, busy) });
  assert.equal(plan.dryRun, true);
  assert.ok(existsSync(merged), "a dry run removes nothing");
  assert.deepEqual(plan.removed.map((r) => r.reason).sort(), ["merged", "merged"]);
  const seen: string[] = [];
  const r = await cleanupWorktrees(repo, git, { isBusy: (p) => same(p, busy), onRemove: (i) => seen.push(i.reason) });
  assert.equal(seen.length, 2);
  assert.ok(!existsSync(merged) && !existsSync(empty));
  assert.ok(existsSync(unmerged) && existsSync(dirty) && existsSync(busy));
  assert.equal((await git(repo, ["branch", "--list", "kesher/codex-r-20261220-1-1"])).trim(), "");
  assert.equal(r.kept, 3);
  assert.match(cleanupLine(r), /Removed 2 worktrees/);
});

test("cleanup removes only exact duplicate runs of one task, keeping the last try", async () => {
  const { repo, add } = await setup();
  const a = await add("codex-r-20261220-7-1", "same");
  const b = await add("codex-r-20261220-7-2", "same");
  const c = await add("codex-r-20261220-8-1", "other");
  // Same message, content and date can still differ by tree; make run 1 and 2 share one commit instead.
  const head = (await git(b, ["rev-parse", "HEAD"])).trim();
  await git(a, ["reset", "-q", "--hard", head]);
  const r = await cleanupWorktrees(repo, git);
  assert.deepEqual(r.removed.map((x) => x.reason), ["duplicate"]);
  assert.ok(!existsSync(a) && existsSync(b) && existsSync(c));
});

test("recoverWorktree: a branch that still exists gets a folder again; nothing else is created", async () => {
  const { repo, add } = await setup();
  const w = await add("gcli-r-20261215-1-1", "work");
  await git(repo, ["worktree", "remove", "--force", w]);
  // Still checked out nowhere, but the branch lives: recovered.
  const ok = await recoverWorktree(repo, git, "kesher/gcli-r-20261215-1-1");
  assert.equal(ok.ok, true);
  assert.equal(ok.from, "local");
  assert.ok(existsSync(join(ok.path!, "work.txt")));
  // Already has a worktree now.
  assert.match((await recoverWorktree(repo, git, "kesher/gcli-r-20261215-1-1")).reason ?? "", /already has a worktree/);
  // A deleted branch is not made up from the reflog; main and bad names are refused.
  assert.match((await recoverWorktree(repo, git, "kesher/never-was")).reason ?? "", /no longer exists/);
  assert.match((await recoverWorktree(repo, git, "main")).reason ?? "", /main branch/);
  assert.match((await recoverWorktree(repo, git, "--upload-pack=x")).reason ?? "", /valid/);
  assert.match((await recoverWorktree(repo, git, "a/../b")).reason ?? "", /valid/);
});

test("recoverWorktree: a folder an open task uses is refused, and a remote-only branch is recovered from origin", async () => {
  const { repo, add } = await setup();
  const w = await add("gcli-r-20261215-2-1", "x");
  await git(repo, ["worktree", "remove", "--force", w]);
  assert.match((await recoverWorktree(repo, git, "kesher/gcli-r-20261215-2-1", { isBusy: () => true })).reason ?? "", /task is using/);
  const sha = (await git(repo, ["rev-parse", "kesher/gcli-r-20261215-2-1"])).trim();
  await git(repo, ["update-ref", "refs/remotes/origin/kesher/remote-only", sha]);
  const r = await recoverWorktree(repo, git, "kesher/remote-only");
  assert.equal(r.ok, true);
  assert.equal(r.from, "remote");
  assert.ok(existsSync(join(r.path!, "x.txt")));
});
