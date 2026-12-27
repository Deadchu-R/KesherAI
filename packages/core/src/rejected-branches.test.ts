import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { runIn } from "./run-in.js";
import type { Git } from "./session-worktrees.js";
import { deleteExpiredRejected, type RejectedTask } from "./rejected-branches.js";

const git: Git = async (cwd, args) => {
  const r = await runIn(cwd, "git", args, false);
  if (r.code) throw new Error(r.out);
  return r.out;
};

const DAY = 86_400_000;
const NOW = 100 * DAY;

async function setup(branch = "claude/r-1") {
  const repo = await mkdtemp(join(tmpdir(), "kesher-rej-"));
  await git(repo, ["init", "-q", "-b", "main"]);
  await git(repo, ["config", "user.email", "t@example.com"]);
  await git(repo, ["config", "user.name", "t"]);
  await writeFile(join(repo, "a.txt"), "a\n");
  await git(repo, ["add", "."]);
  await git(repo, ["commit", "-qm", "first"]);
  await git(repo, ["branch", branch]);
  return repo;
}

const has = async (repo: string, b: string) => !!(await git(repo, ["branch", "--list", b])).trim();
const task = (o: Partial<RejectedTask> = {}): RejectedTask => ({
  id: "r-1",
  status: "declined",
  branch: "claude/r-1",
  ownerReview: { decision: "rejected", at: 0, by: "pc", keepUntil: NOW - 1 },
  ...o,
});

test("a rejected task whose keep days are over loses its branch; the commit id is reported first", async () => {
  const repo = await setup();
  const seen: string[] = [];
  const full = (await git(repo, ["rev-parse", "claude/r-1"])).trim();
  const out = await deleteExpiredRejected(repo, git, [task()], { now: NOW, onDelete: (d) => void seen.push(`${d.branch}@${d.commit}`) });
  assert.equal(out.length, 1);
  assert.deepEqual(seen, [`claude/r-1@${full}`]);
  assert.equal(await has(repo, "claude/r-1"), false);
});

test("the branch is kept in every doubtful case", async () => {
  const keeps = async (tasks: RejectedTask[], prep?: (repo: string) => Promise<void>, branch = "claude/r-1") => {
    const repo = await setup(branch === "main" ? "claude/other" : branch);
    await prep?.(repo);
    const out = await deleteExpiredRejected(repo, git, tasks, { now: NOW });
    assert.equal(out.length, 0);
    assert.equal(await has(repo, branch), true);
  };
  const review = (decision: "approved" | "changes" | "rejected", keepUntil?: number) => ({ ownerReview: { decision, at: 0, by: "pc", ...(keepUntil ? { keepUntil } : {}) } });
  await keeps([task(review("rejected", NOW + DAY))]); // not yet expired
  await keeps([task(review("approved"))]);
  await keeps([task(review("changes"))]);
  await keeps([task({ branch: "release" })], undefined, "main"); // protected name
  await keeps([task({ branch: "work/x" })], undefined, "work/x"); // not a task branch
  await keeps([task(), task({ id: "r-2", status: "waiting", ownerReview: undefined })]); // used by another task
  await keeps([task(), task({ id: "r-3", status: "done", ownerReview: undefined })]); // waiting for review
  await keeps([task()], (repo) => git(repo, ["checkout", "-q", "claude/r-1"]).then(() => undefined)); // current checkout
  await keeps([task()], async (repo) => {
    const wt = join(repo, "..", `wt-${Date.now()}`);
    await git(repo, ["worktree", "add", "-q", wt, "claude/r-1"]);
    await writeFile(join(wt, "dirty.txt"), "x\n");
  }); // dirty worktree
  await keeps([task({ branch: "claude/missing" })]); // missing branch
});

test("a copy on a remote is reported and left alone", async () => {
  const repo = await setup();
  const remote = await mkdtemp(join(tmpdir(), "kesher-rej-remote-"));
  await git(remote, ["init", "-q", "--bare"]);
  await git(repo, ["remote", "add", "origin", remote]);
  await git(repo, ["push", "-q", "origin", "claude/r-1"]);
  await git(repo, ["fetch", "-q", "origin"]);
  const out = await deleteExpiredRejected(repo, git, [task()], { now: NOW });
  assert.equal(out[0]?.onRemote, true);
  assert.equal(await has(repo, "claude/r-1"), false);
  assert.ok((await git(remote, ["branch", "--list", "claude/r-1"])).trim());
});
