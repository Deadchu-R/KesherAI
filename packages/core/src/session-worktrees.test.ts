import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { runIn } from "./run-in.js";
import { assertCwdOutside, createSessionWorktree, cwdInside, ensureLongPaths, includedFiles, isTransientFsError, pruneWorktrees, removeWorktreeAt, withBackoff, runBaseCommit, removeSessionWorktree, resolveWorktreesDir, setWorktreesRoot, sweepWorktrees, worktreeName, worktreeWork, type Git } from "./session-worktrees.js";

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

test("withBackoff retries a passing Windows lock after 200/600/1800 ms with jitter, and gives up on other errors", async () => {
  const waits: number[] = [];
  const sleep = async (ms: number) => { waits.push(ms); };
  let n = 0;
  const ok = await withBackoff(async () => {
    if (++n < 3) throw Object.assign(new Error("rm failed"), { code: "EPERM" });
    return "done";
  }, { sleep, random: () => 0.5 });
  assert.equal(ok, "done");
  assert.deepEqual(waits, [200, 600]);
  // Jitter stays within ±25%.
  waits.length = 0;
  await assert.rejects(withBackoff(async () => { throw new Error("error: unable to unlink old 'x': Permission denied"); }, { sleep, random: () => 1 }), /Permission denied/);
  assert.deepEqual(waits, [250, 750, 2250]);
  // Not a lock: no retry.
  waits.length = 0;
  await assert.rejects(withBackoff(async () => { throw new Error("fatal: not a working tree"); }, { sleep }), /not a working tree/);
  assert.deepEqual(waits, []);
  assert.equal(isTransientFsError(Object.assign(new Error("x"), { code: "EBUSY" })), true);
  assert.equal(isTransientFsError(new Error("fatal: bad revision")), false);
});

test("removing a worktree: retried while git hits EPERM, refused when this process is inside it", async () => {
  const dir = await mkdtemp(join(tmpdir(), "kesher-wtrm-"));
  const path = join(dir, "wt");
  await mkdir(path);
  const calls: string[] = [];
  let fails = 2;
  const fake: Git = async (_cwd, args) => {
    calls.push(args.join(" "));
    if (args[0] === "status") return "";
    if (args[0] === "rev-list") return "0";
    if (args[0] === "worktree" && args[1] === "remove" && fails-- > 0) throw new Error("error: failed to delete 'x': Permission denied");
    return "";
  };
  const wt = { repo: dir, path, branch: "kesher/wt", base: "abc" };
  const waits: number[] = [];
  assert.equal(await removeSessionWorktree(wt, fake, true, { sleep: async (ms) => { waits.push(ms); }, random: () => 0.5 }), true);
  assert.equal(calls.filter((c) => c.startsWith("worktree remove")).length, 3);
  assert.deepEqual(waits, [200, 600]);
  assert.ok(calls.includes("branch -D kesher/wt"));
  // The process's own folder inside the worktree: no removal at all.
  assert.equal(cwdInside(path, join(path, "sub")), true);
  assert.equal(cwdInside(path, `${path}-2`), false);
  assert.throws(() => assertCwdOutside(path, path), /cannot remove it/);
  await rm(dir, { recursive: true, force: true });
});

test("removeWorktreeAt/pruneWorktrees: a result-shaped git is retried through the backoff, then gives up", async () => {
  const calls: string[] = [];
  let fails = 2;
  const fake = async (_cwd: string, args: string[]) => {
    calls.push(args.join(" "));
    if (fails-- > 0) return { code: 1, out: "fatal: not a worktree" };
    return { code: 0, out: "" };
  };
  const noWait = { delays: [1, 1, 1] as const, sleep: async () => undefined, random: () => 0.5 };
  assert.equal(await removeWorktreeAt(fake, "/r", "/r/wt", noWait), true);
  assert.deepEqual(calls, ["worktree remove --force /r/wt", "worktree remove --force /r/wt", "worktree remove --force /r/wt"]);
  fails = 10;
  calls.length = 0;
  assert.equal(await removeWorktreeAt(fake, "/r", "/r/wt", noWait), false);
  assert.equal(calls.length, 4, "one try plus three backoff retries, then it gives up");
  assert.equal(await pruneWorktrees(async () => ({ code: 0, out: "" }), "/r", noWait), true);
});

test("core.longpaths is set once on Windows and left alone elsewhere", async () => {
  const calls: string[] = [];
  let value = "";
  const fake: Git = async (_cwd, args) => {
    calls.push(args.join(" "));
    if (args[1] === "--get") return value;
    value = "true";
    return "";
  };
  await ensureLongPaths("/r", fake, "linux");
  assert.deepEqual(calls, []);
  await ensureLongPaths("/r", fake, "win32");
  await ensureLongPaths("/r", fake, "win32");
  assert.deepEqual(calls, ["config --get core.longpaths", "config core.longpaths true", "config --get core.longpaths"]);
});
