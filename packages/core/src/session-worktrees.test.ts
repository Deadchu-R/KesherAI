import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { runIn } from "./run-in.js";
import { createSessionWorktree, dropDeps, includedFiles, removeFolder, runBaseCommit, removeSessionWorktree, resolveWorktreesDir, setWorktreesRoot, sweepWorktrees, worktreeName, worktreeWork, type Git } from "./session-worktrees.js";

const git: Git = async (cwd, args) => {
  const r = await runIn(cwd, "git", args, false);
  if (r.code) throw new Error(r.out);
  return r.out;
};

test("worktree names are safe for folders and branches", () => {
  assert.match(worktreeName("Fix the login bug!", new Date("2026-11-14T00:30:00Z")), /^fix-the-login-bug-11140030-[0-9a-f]{4}$/);
  assert.match(worktreeName("תקן באג"), /^session-\d{8}-[0-9a-f]{4}$/);
});

test(".worktreeinclude picks only the ignored files it names", () => {
  assert.deepEqual(includedFiles(".env\nconfig/*.local.json\n# note", [".env", "node_modules/a.js", "config/db.local.json", "dist/"]), [".env", "config/db.local.json"]);
  assert.deepEqual(includedFiles("", [".env"]), []);
});

test(".worktreeinclude normalizes Windows backslashes in ignored files", () => {
  assert.deepEqual(includedFiles(".env\nbuild\\output.txt", [".env", "build\\output.txt", "src\\main.js"]), [".env", "build/output.txt"]);
});

test("a session worktree: own folder and branch, .env copied, user's status clean, removed only without work", async () => {
  const repo = await mkdtemp(join(tmpdir(), "kesher-wt-"));
  await git(repo, ["init", "-q", "-b", "main"]);
  await writeFile(join(repo, ".gitignore"), ".env\nnode_modules/\n");
  await writeFile(join(repo, "a.txt"), "a\n");
  await git(repo, ["add", "."]);
  await git(repo, ["commit", "-qm", "first"]);
  await writeFile(join(repo, ".env"), "KEY=1\n");
  await writeFile(join(repo, ".worktreeinclude"), ".env\n");
  await assert.rejects(createSessionWorktree(await mkdtemp(join(tmpdir(), "kesher-nogit-")), "x", git), /not a git project/);

  const wt = await createSessionWorktree(repo, "s1-11140030", git);
  assert.equal(wt.branch, "kesher/s1-11140030");
  assert.ok(existsSync(join(wt.path, "a.txt")));
  assert.equal(await readFile(join(wt.path, ".env"), "utf8"), "KEY=1\n", ".env copied");
  const status = await git(repo, ["status", "--porcelain"]);
  assert.ok(!status.includes(".kesher"), "the user's checkout does not list the worktrees");
  assert.deepEqual(await worktreeWork(wt, git), { changed: 0, commits: 0, gone: false });

  await writeFile(join(wt.path, "b.txt"), "b\n");
  assert.equal((await worktreeWork(wt, git)).changed, 1);
  assert.equal(await removeSessionWorktree(wt, git), false, "kept: it holds work");
  assert.ok(existsSync(wt.path));
  assert.equal(await removeSessionWorktree(wt, git, true), true);
  assert.ok(!existsSync(wt.path));
  assert.ok(!(await git(repo, ["branch"])).includes("kesher/s1"), "branch removed");
});

test("a folder left by an earlier run is kept, and the new worktree takes the next free name", async () => {
  const repo = await mkdtemp(join(tmpdir(), "kesher-wt-"));
  await git(repo, ["init", "-q", "-b", "main"]);
  await writeFile(join(repo, "a.txt"), "a\n");
  await git(repo, ["add", "."]);
  await git(repo, ["commit", "-qm", "first"]);
  const first = await createSessionWorktree(repo, "gcli-o-1-2", git, { branch: "gcli/a" });
  await writeFile(join(first.path, "left.txt"), "work\n");
  const second = await createSessionWorktree(repo, "gcli-o-1-2", git, { branch: "gcli/b" });
  assert.notEqual(second.path, first.path);
  assert.ok(second.path.endsWith("gcli-o-1-2-2"));
  assert.ok(existsSync(join(first.path, "left.txt")), "the old folder and its work stay");
});

test("a branch left by an earlier run: reused with its own commits, reset without, a new name when busy with changes", async () => {
  const repo = await mkdtemp(join(tmpdir(), "kesher-wt-"));
  await git(repo, ["init", "-q", "-b", "main"]);
  await writeFile(join(repo, "a.txt"), "a\n");
  await git(repo, ["add", "."]);
  await git(repo, ["commit", "-qm", "first"]);
  // (c) The earlier run's folder is gone but git still has the worktree: pruned, then (b) reset to the base.
  const gone = await createSessionWorktree(repo, "agy-t-1", git, { branch: "agy/t" });
  await rm(gone.path, { recursive: true, force: true });
  await writeFile(join(repo, "b.txt"), "b\n");
  await git(repo, ["add", "."]);
  await git(repo, ["commit", "-qm", "second"]);
  const reset = await createSessionWorktree(repo, "agy-t-2", git, { branch: "agy/t", base: "main" });
  assert.equal(reset.branch, "agy/t");
  assert.equal((await git(repo, ["rev-parse", "agy/t"])).trim(), (await git(repo, ["rev-parse", "main"])).trim(), "no commits of its own: moved to the base");
  // (a) Its own commit, in a clean folder of a finished run: that folder is freed and the work continues on the branch.
  await writeFile(join(reset.path, "work.txt"), "work\n");
  await git(reset.path, ["add", "."]);
  await git(reset.path, ["commit", "-qm", "work"]);
  const tip = (await git(repo, ["rev-parse", "agy/t"])).trim();
  const again = await createSessionWorktree(repo, "agy-t-3", git, { branch: "agy/t", base: "main" });
  assert.equal(again.branch, "agy/t");
  assert.equal((await git(again.path, ["rev-parse", "HEAD"])).trim(), tip, "the earlier work is kept and continued");
  assert.ok(!existsSync(reset.path), "the clean folder of the finished run was freed");
  // Busy in a folder with uncommitted work: that folder and the branch stay, the new run takes another name.
  await writeFile(join(again.path, "unsaved.txt"), "x\n");
  const busy = await createSessionWorktree(repo, "agy-t-4", git, { branch: "agy/t", base: "main" });
  assert.equal(busy.branch, "agy/t-2");
  assert.ok(existsSync(join(again.path, "unsaved.txt")));
  assert.equal((await git(repo, ["rev-parse", "agy/t"])).trim(), tip, "a branch with work is never moved");
});

test("the worktrees folder: the setting, else next to the models folder when on another drive than Windows", () => {
  assert.equal(resolveWorktreesDir("   ", "E:\\KesherAI\\models", "C:"), "E:\\KesherAI\\worktrees");
  assert.equal(resolveWorktreesDir(undefined, "e:\\KesherAI\\models", "C:"), "e:\\KesherAI\\worktrees");
  assert.equal(resolveWorktreesDir(undefined, "C:\\Users\\x\\models", "c:"), undefined);
  assert.equal(resolveWorktreesDir(undefined, "/home/x/models", "C:"), undefined);
});

/** A repo with a bare remote `origin` and one pushed commit on main. */
async function repoWithRemote(): Promise<{ repo: string; dir: string }> {
  const dir = await mkdtemp(join(tmpdir(), "kesher-wt-"));
  const repo = join(dir, "proj");
  const remote = join(dir, "remote.git");
  await git(dir, ["init", "-q", "--bare", remote]);
  await git(dir, ["init", "-q", "-b", "main", repo]);
  await git(repo, ["config", "user.email", "t@example.invalid"]);
  await git(repo, ["config", "user.name", "t"]);
  await writeFile(join(repo, "a.txt"), "a");
  await git(repo, ["add", "."]);
  await git(repo, ["commit", "-qm", "one"]);
  await git(repo, ["remote", "add", "origin", remote]);
  await git(repo, ["push", "-q", "origin", "main"]);
  return { repo, dir };
}

test("worktrees go under the worktrees folder and the daily sweep removes only the pushed, clean, idle, old ones", async () => {
  const { repo, dir } = await repoWithRemote();
  const root = join(dir, "worktrees");
  setWorktreesRoot(root);
  try {
    const pushed = await createSessionWorktree(repo, "pushed-1", git);
    const dirty = await createSessionWorktree(repo, "dirty-1", git);
    const local = await createSessionWorktree(repo, "local-1", git);
    const busy = await createSessionWorktree(repo, "busy-1", git);
    assert.equal(pushed.path, join(root, "proj", "pushed-1"));
    // pushed: a commit that is on the remote. dirty: pushed but an untracked file. local: a commit no remote holds.
    for (const w of [pushed, dirty, busy]) await git(w.path, ["push", "-q", "origin", `HEAD:refs/heads/${w.branch}`]);
    await git(repo, ["fetch", "-q", "origin"]);
    await writeFile(join(dirty.path, "new.txt"), "x");
    await writeFile(join(local.path, "b.txt"), "b");
    await git(local.path, ["add", "."]);
    await git(local.path, ["-c", "user.email=t@example.invalid", "-c", "user.name=t", "commit", "-qm", "own"]);
    // Too young: nothing goes.
    assert.deepEqual(await sweepWorktrees(repo, git, { isBusy: (p) => p.includes("busy-1") }), []);
    const later = Date.now() + 2 * 24 * 3600_000;
    const gone = await sweepWorktrees(repo, git, { now: later, isBusy: (p) => p.includes("busy-1") });
    // The main checkout also holds main on the remote, but it is not under a worktrees folder, so it is never touched.
    assert.deepEqual(gone.map((g) => g.branch).sort(), ["kesher/pushed-1"]);
    assert.equal(existsSync(pushed.path), false);
    for (const w of [dirty, local, busy]) assert.equal(existsSync(w.path), true, w.path);
    // Orphans: folders git forgot. Old ones go, unless a task still uses them.
    const { mkdir, utimes } = await import("node:fs/promises");
    for (const n of ["orphan-old", "orphan-busy-1"]) {
      await mkdir(join(root, "proj", n, "node_modules"), { recursive: true });
      await utimes(join(root, "proj", n), new Date(0), new Date(0));
    }
    const swept = await sweepWorktrees(repo, git, { now: later, isBusy: (p) => p.includes("busy-1") });
    assert.deepEqual(swept.map((g) => [g.path.split(/[\\/]/).pop(), g.orphan]), [["orphan-old", true]]);
    assert.equal(existsSync(join(root, "proj", "orphan-busy-1")), true);
  } finally {
    setWorktreesRoot(undefined);
  }
});

test("the run's base commit stays the one it started from while main moves on (resume case included)", async () => {
  const repo = await mkdtemp(join(tmpdir(), "kesher-base-"));
  await git(repo, ["init", "-q", "-b", "main"]);
  await writeFile(join(repo, "package.json"), '{\n  "version": "0.6.503"\n}\n');
  await writeFile(join(repo, "a.txt"), "a\n");
  await git(repo, ["add", "."]);
  await git(repo, ["-c", "user.name=t", "-c", "user.email=t@t", "commit", "-qm", "first"]);
  const old = (await git(repo, ["rev-parse", "HEAD"])).trim();
  // A partial run: its own allowed change, committed on a branch from the old main.
  const wt = await createSessionWorktree(repo, "p1", git, { branch: "partial", base: "main" });
  await writeFile(join(wt.path, "own.txt"), "own\n");
  await git(wt.path, ["add", "."]);
  await git(wt.path, ["-c", "user.name=t", "-c", "user.email=t@t", "commit", "-qm", "own"]);
  // Main moves on: a release bump and a new file.
  await writeFile(join(repo, "package.json"), '{\n  "version": "0.6.504"\n}\n');
  await writeFile(join(repo, "new-feature.tsx"), "x\n");
  await git(repo, ["add", "."]);
  await git(repo, ["-c", "user.name=t", "-c", "user.email=t@t", "commit", "-qm", "release"]);

  assert.equal(await runBaseCommit(git, repo, "main", "main"), (await git(repo, ["rev-parse", "main"])).trim(), "a fresh run: the fetched base itself");
  const base = await runBaseCommit(git, repo, "partial", "main");
  assert.equal(base, old, "a resumed run: the commit the partial work grew from, not the moved main");
  // The run's own change passes: only own.txt differs from that base, no version bump.
  await writeFile(join(wt.path, "more.txt"), "more\n");
  await git(wt.path, ["add", "-A"]);
  assert.deepEqual((await git(wt.path, ["diff", "--cached", "--name-only", base])).trim().split("\n").sort(), ["more.txt", "own.txt"]);
  // A real out-of-path change by the run is still in the diff (and a version bump of its own would show).
  await writeFile(join(wt.path, "package.json"), '{\n  "version": "9.9.9"\n}\n');
  await git(wt.path, ["add", "-A"]);
  const names = (await git(wt.path, ["diff", "--cached", "--name-only", base])).trim().split("\n");
  assert.ok(names.includes("package.json") && !names.includes("new-feature.tsx"));
  assert.match(await git(wt.path, ["diff", "--cached", base, "--", "package.json"]), /\+\s*"version": "9\.9\.9"/);
  // With the moved main as the base (the old bug) main's own files would have been listed as the run's.
  assert.ok((await git(wt.path, ["diff", "--cached", "--name-only", "main"])).includes("new-feature.tsx"));
});

test("the sweep: a closed task's worktree goes at once, idle task runs lose only their packages, chats and busy ones are kept", async () => {
  const { repo, dir } = await repoWithRemote();
  const root = join(dir, "worktrees");
  setWorktreesRoot(root);
  try {
    const { mkdir, writeFile: wf } = await import("node:fs/promises");
    const closed = await createSessionWorktree(repo, "gcli-r-20261208-36-2", git);
    const idle = await createSessionWorktree(repo, "codex-r-20261214-63-1", git);
    const busy = await createSessionWorktree(repo, "gcli-r-20261214-70-1", git);
    const chat = await createSessionWorktree(repo, "fix-login", git);
    // An uncommitted file in the closed one: the task was skipped or merged, so it goes anyway.
    await wf(join(closed.path, "scratch.txt"), "x");
    for (const w of [idle, busy, chat]) await mkdir(join(w.path, "node_modules", "pkg"), { recursive: true });
    await mkdir(join(idle.path, "packages", "core", "node_modules", "x"), { recursive: true });
    const o = { isBusy: (p: string) => p.includes("-r-20261214-70-"), isClosed: (p: string) => p.includes("-r-20261208-36-"), maxWithDeps: 0 };
    const gone = await sweepWorktrees(repo, git, o);
    assert.equal(existsSync(closed.path), false, "closed: removed without the day's wait");
    const leaf = (p: string) => p.split(/[\\/]/).pop();
    assert.ok(gone.some((g) => leaf(g.path) === leaf(closed.path) && !g.deps));
    // The idle task run keeps its folder and work, not its packages (over the cap of 0).
    assert.equal(existsSync(idle.path), true);
    assert.equal(existsSync(join(idle.path, "node_modules")), false);
    assert.equal(existsSync(join(idle.path, "packages", "core", "node_modules")), false);
    assert.ok(gone.some((g) => leaf(g.path) === leaf(idle.path) && g.deps));
    // A running task's folder and a chat's worktree keep everything.
    assert.equal(existsSync(join(busy.path, "node_modules")), true);
    assert.equal(existsSync(join(chat.path, "node_modules")), true);
    // Under the cap and young: packages stay.
    await mkdir(join(idle.path, "node_modules", "pkg"), { recursive: true });
    await sweepWorktrees(repo, git, { ...o, maxWithDeps: 20, minFreeGB: 0 });
    assert.equal(existsSync(join(idle.path, "node_modules")), true);
  } finally {
    setWorktreesRoot(undefined);
  }
});

test("removeFolder and dropDeps remove nested folders and leave the rest", async () => {
  const { mkdir, mkdtemp, writeFile: wf } = await import("node:fs/promises");
  const { tmpdir } = await import("node:os");
  const d = await mkdtemp(join(tmpdir(), "kesher-rm-"));
  await mkdir(join(d, "w", "node_modules", "a", "b"), { recursive: true });
  await mkdir(join(d, "w", "apps", "web", "node_modules", "c"), { recursive: true });
  await wf(join(d, "w", "keep.ts"), "x");
  assert.equal(await dropDeps(join(d, "w")), true);
  assert.equal(existsSync(join(d, "w", "keep.ts")), true);
  assert.equal(existsSync(join(d, "w", "node_modules")), false);
  assert.equal(existsSync(join(d, "w", "apps", "web", "node_modules")), false);
  assert.equal(await removeFolder(join(d, "w")), true);
  assert.equal(existsSync(join(d, "w")), false);
  await removeFolder(d);
});

test("worktree add: a fake git failing once with EBUSY succeeds on retry, after undoing the half-made branch and folder", async () => {
  const { gitAddRetry, addWorktreeOnBranch } = await import("./session-worktrees.js");
  const log: string[] = [];
  let adds = 0;
  let branchMade = false;
  const fake: Git = async (_cwd, args) => {
    const a = args.filter((x) => x !== "-c" && x !== "core.longpaths=true");
    log.push(a.join(" "));
    if (a[0] === "rev-parse") throw new Error("no such branch");
    if (a[0] === "worktree" && a[1] === "add") {
      adds++;
      if (branchMade) throw new Error("fatal: a branch named 'b' already exists");
      branchMade = true;
      if (adds === 1) throw new Error("error: EBUSY: resource busy or locked");
    }
    if (a[0] === "branch" && a[1] === "-D") branchMade = false;
    return "";
  };
  const waits: number[] = [];
  await gitAddRetry(fake, "r", ["worktree", "add", "-b", "b", "p", "main"], "p", "b", async (ms) => void waits.push(ms));
  assert.equal(adds, 2);
  assert.equal(waits.length, 1);
  assert.ok(log.includes("branch -D b"));
  // Through addWorktreeOnBranch.
  adds = 0;
  branchMade = false;
  assert.equal(await addWorktreeOnBranch(fake, "r", join(tmpdir(), "kesher-no-such-wt"), "b", "main"), "b");
  assert.equal(adds, 2);
  // Another error is not retried.
  let n = 0;
  const bad: Git = async () => {
    n++;
    throw new Error("fatal: invalid reference");
  };
  await assert.rejects(gitAddRetry(bad, "r", ["worktree", "add", "p"], "p"), /invalid reference/);
  assert.equal(n, 1);
});

test("gitRetry: retries a busy-file failure with 200/600/1800 ms waits and core.longpaths, not other errors", async () => {
  const { gitRetry, assertCwdOutside } = await import("./session-worktrees.js");
  const waits: number[] = [];
  const sleep = async (ms: number) => void waits.push(ms);
  let calls = 0;
  const flaky: Git = async (_cwd, args) => {
    assert.deepEqual(args.slice(0, 2), ["-c", "core.longpaths=true"]);
    if (++calls < 4) throw new Error("error: unable to unlink: EPERM");
    return "ok";
  };
  assert.equal(await gitRetry(flaky, "r", ["worktree", "remove", "x"], sleep), "ok");
  assert.equal(calls, 4);
  const lo = [200, 600, 1800];
  assert.deepEqual(waits.map((w, i) => w >= lo[i]! && w <= lo[i]! * 1.25), [true, true, true]);
  // Still failing after the last wait: the error comes out.
  calls = -100;
  await assert.rejects(gitRetry(flaky, "r", ["prune"], async () => undefined), /EPERM/);
  // Another error is not retried.
  let n = 0;
  const bad: Git = async () => {
    n++;
    throw new Error("fatal: not a repo");
  };
  await assert.rejects(gitRetry(bad, "r", ["prune"], sleep), /not a repo/);
  assert.equal(n, 1);
  // The working folder must be outside the tree.
  assert.throws(() => assertCwdOutside(join("a", "wt"), join("a", "wt", "sub")));
  assert.doesNotThrow(() => assertCwdOutside(join("a", "wt"), join("a", "other")));
});
