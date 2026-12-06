import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { runIn } from "./run-in.js";
import { retry } from "./test-util.js";
import { setWorktreesRoot, type Git } from "./session-worktrees.js";
import { freeSlotStatus, WorktreePool, worktreePerfLine } from "./worktree-pool.js";

const git: Git = async (cwd, args) => {
  const r = await runIn(cwd, "git", args, false);
  if (r.code) throw new Error(r.out);
  return r.out;
};

/** A repo with one commit on main, and a pool whose slots go under their own worktrees folder. */
async function setup(slots = 2): Promise<{ repo: string; pool: WorktreePool; lines: string[]; base: string }> {
  const repo = await mkdtemp(join(tmpdir(), "kesher-pool-"));
  setWorktreesRoot(await mkdtemp(join(tmpdir(), "kesher-pool-wt-")));
  await git(repo, ["init", "-q", "-b", "main"]);
  await writeFile(join(repo, ".gitignore"), "node_modules/\ndist/\n");
  await writeFile(join(repo, "a.txt"), "a\n");
  await git(repo, ["add", "."]);
  await git(repo, ["commit", "-qm", "first"]);
  const lines: string[] = [];
  const base = (await git(repo, ["rev-parse", "HEAD"])).trim();
  return { repo, pool: new WorktreePool(git, { slots, log: (l) => lines.push(l) }), lines, base };
}

test("perf lines and the free-slot status check", () => {
  assert.equal(worktreePerfLine("reuse", 419.6, "opencode"), "[perf] worktree reuse ms=420 lane=opencode");
  assert.equal(worktreePerfLine("remove", -3), "[perf] worktree remove ms=0");
  const sha = "a".repeat(40);
  assert.equal(freeSlotStatus(`# branch.oid ${sha}\n# branch.head (detached)\n`, sha), true);
  assert.equal(freeSlotStatus(`# branch.oid ${sha}\n# branch.head agy/x\n`, sha), false, "on a branch: kept work");
  assert.equal(freeSlotStatus(`# branch.oid ${sha}\n# branch.head (detached)\n? new.txt\n`, sha), false, "untracked file");
  assert.equal(freeSlotStatus(`# branch.oid ${"b".repeat(40)}\n# branch.head (detached)\n`, sha), false, "moved since released");
});

test("a released slot is reused for the next task: new branch at base, changes gone, packages kept", async () => {
  const { repo, pool, lines, base } = await setup();
  const first = await pool.take(repo, "opencode", "t1", { branch: "ocgo/t1", base: "main" });
  assert.ok(first && first.path.endsWith("pool-opencode-1"));
  assert.equal(first.base, base);
  assert.ok(pool.holds("t1") && pool.isBusy(first.path));
  // The task's work: a commit, an uncommitted change, a new file, built output and packages.
  await writeFile(join(first.path, "b.txt"), "b\n");
  await git(first.path, ["add", "."]);
  await git(first.path, ["commit", "-qm", "work"]);
  await writeFile(join(first.path, "a.txt"), "changed\n");
  await writeFile(join(first.path, "scratch.txt"), "x\n");
  await mkdir(join(first.path, "dist"));
  await writeFile(join(first.path, "dist", "out.js"), "1\n");
  await mkdir(join(first.path, "node_modules"));
  await writeFile(join(first.path, "node_modules", ".kesher-lock"), "hash\n");
  assert.equal(await pool.release(first.path), true);
  assert.equal(pool.holds("t1"), false);
  // The branch keeps its commit and is free (not checked out anywhere).
  assert.match(await git(repo, ["log", "--format=%s", "-1", "ocgo/t1"]), /work/);
  const second = await pool.take(repo, "opencode", "t2", { branch: "ocgo/t2", base: "main" });
  assert.equal(second?.path, first.path, "the same folder");
  assert.equal((await git(second.path, ["rev-parse", "HEAD"])).trim(), base);
  assert.equal((await git(second.path, ["branch", "--show-current"])).trim(), "ocgo/t2");
  assert.equal((await readFile(join(second.path, "a.txt"), "utf8")).replace(/\r\n/g, "\n"), "a\n");
  assert.equal(existsSync(join(second.path, "b.txt")) || existsSync(join(second.path, "scratch.txt")) || existsSync(join(second.path, "dist")), false);
  assert.equal(existsSync(join(second.path, "node_modules", ".kesher-lock")), true, "packages stay");
  assert.deepEqual(lines.map((l) => l.replace(/ms=\d+/, "ms=N")), ["[perf] worktree add ms=N lane=opencode", "[perf] worktree reset ms=N lane=opencode", "[perf] worktree reuse ms=N lane=opencode"]);
  // The old branch can be deleted now (the gem chat path drops its branch after giving the folder back).
  await git(repo, ["branch", "-D", "ocgo/t1"]);
});

test("kept work is never reused; a busy pool or an existing branch falls back to the old path", async () => {
  const { repo, pool } = await setup(2);
  const a = await pool.take(repo, "antigravity", "t1", { branch: "agy/t1", base: "main" });
  // Two starts at the same moment get different folders.
  const [b, c] = await Promise.all([pool.take(repo, "claude", "t2", { branch: "claude/t2", base: "main" }), pool.take(repo, "claude", "t3", { branch: "claude/t3", base: "main" })]);
  assert.ok(a && b && c);
  assert.notEqual(b.path, c.path);
  assert.equal(await pool.take(repo, "claude", "t4", { branch: "claude/t4", base: "main" }), undefined, "every slot busy");
  // Blocked work stays in its folder: let go, but not offered to the next task.
  await writeFile(join(a.path, "unsaved.txt"), "keep me\n");
  pool.keep(a.path);
  const next = await pool.take(repo, "antigravity", "t5", { branch: "agy/t5", base: "main" });
  assert.ok(next && next.path !== a.path);
  assert.equal(await readFile(join(a.path, "unsaved.txt"), "utf8"), "keep me\n");
  // A branch left by an earlier run: the old path handles it.
  await git(repo, ["branch", "agy/old", "main"]);
  assert.equal(await pool.take(repo, "antigravity", "t6", { branch: "agy/old", base: "main" }), undefined);
  // A folder that is not a slot is the caller's to remove; a bad lane never makes a folder.
  assert.equal(await pool.release(join(repo, "elsewhere")), false);
  assert.equal(await pool.take(repo, "Bad Lane", "t7", { branch: "x/t7", base: "main" }), undefined);
});

test("a slot whose .git link is gone is removed, never reset: the user's own checkout keeps its changes", async () => {
  const { repo, pool } = await setup();
  // Slots inside the repo (the default without a worktrees folder): git in a broken slot would reach the repo itself.
  setWorktreesRoot(undefined);
  const wt = await pool.take(repo, "opencode", "t9", { branch: "ocgo/t9", base: "main" });
  assert.ok(wt && wt.path.startsWith(repo));
  await retry(() => rm(join(wt.path, ".git"), { force: true })); // git may hold the link for a moment on Windows
  await writeFile(join(repo, "a.txt"), "the user's unsaved change\n");
  assert.equal(await pool.release(wt.path), true);
  assert.equal(await readFile(join(repo, "a.txt"), "utf8"), "the user's unsaved change\n");
  assert.equal((await git(repo, ["rev-parse", "--abbrev-ref", "HEAD"])).trim(), "main", "the user's branch stays checked out");
  assert.equal(existsSync(`${wt.path}.free`), false, "not offered for reuse");
});
