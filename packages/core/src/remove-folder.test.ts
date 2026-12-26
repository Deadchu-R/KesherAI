import { test } from "node:test";
import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { existsSync } from "node:fs";
import { lstat, mkdir, mkdtemp, readFile, stat, symlink, utimes, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import { clearDriveStop, driveStopped, GENTLE, removeTree } from "./remove-folder.js";
import { createSessionWorktree, dropDeps, removeTaskFolder, removeWorktree, setWorktreesRoot, sweepWorktrees, type Git, type SweptWorktree } from "./session-worktrees.js";
import { cleanupWorktrees } from "./worktree-cleanup.js";
import { driveName, otherWorkDrive } from "./work-drive.js";

const run = promisify(execFile);
const git: Git = async (cwd, args) => (await run("git", ["-c", "user.name=t", "-c", "user.email=t@example.invalid", ...args], { cwd })).stdout;
const GB = 1024 ** 3;
const DAY = 24 * 3600_000;

async function project() {
  const root = await mkdtemp(join(tmpdir(), "kesher-rm-"));
  const repo = join(root, "proj");
  await git(root, ["init", "-q", "--bare", "-b", "main", join(root, "origin.git")]);
  await git(root, ["clone", "-q", join(root, "origin.git"), repo]);
  await git(repo, ["checkout", "-q", "-b", "main"]);
  await writeFile(join(repo, ".gitignore"), "node_modules/\n");
  await writeFile(join(repo, "a.txt"), "a\n");
  await git(repo, ["add", "-A"]);
  await git(repo, ["commit", "-qm", "init"]);
  await git(repo, ["push", "-q", "origin", "main"]);
  // A folder outside everything KesherAI owns: nothing may ever reach it.
  const outside = join(root, "outside");
  await mkdir(outside);
  await writeFile(join(outside, "keep.txt"), "mine\n");
  return { root, repo, outside };
}

/** Packages with a path well over 260 characters, and links that lead outside (a junction on Windows). */
async function packages(path: string, outside: string) {
  const deep = join(path, "node_modules", ".pnpm", ...Array<string>(12).fill("a-rather-long-package-name@1.2.3_peer"));
  await mkdir(deep, { recursive: true });
  await writeFile(join(deep, "big.bin"), "x");
  await symlink(outside, join(path, "node_modules", "linked"), "junction");
  await symlink(outside, join(deep, "linked"), "junction");
}

const kept = async (outside: string) => assert.equal(await readFile(join(outside, "keep.txt"), "utf8"), "mine\n");

test("removeTree takes long paths and removes links without entering them", async () => {
  const { root, outside } = await project();
  const dir = join(root, "doomed");
  await packages(dir, outside);
  await symlink(join(outside, "keep.txt"), join(dir, "file-link"), "file");
  assert.deepEqual(await removeTree(dir), { gone: true });
  await kept(outside);
  // The folder itself a junction: only the junction goes.
  const link = join(root, "link");
  await symlink(outside, link, "junction");
  assert.deepEqual(await removeTree(link), { gone: true });
  await assert.rejects(lstat(link));
  await kept(outside);
});

test("removeWorktree does not need `git worktree remove`, and refuses what it must keep", async () => {
  const { root, repo, outside } = await project();
  setWorktreesRoot(join(root, "worktrees"));
  try {
    const tooLong: Git = async (cwd, args) => {
      if (args.includes("remove")) throw new Error("error: failed to delete: Filename too long");
      return git(cwd, args);
    };
    const why: string[] = [];
    const onError = (e: string) => why.push(e);
    const wt = await createSessionWorktree(repo, "gcli-r-20261223-1-1", git);
    await packages(wt.path, outside);
    await writeFile(join(wt.path, "new.txt"), "not committed\n");
    assert.equal(await removeWorktree(tooLong, repo, wt.path, { onError }), false);
    await git(repo, ["worktree", "lock", wt.path]);
    assert.equal(await removeWorktree(tooLong, repo, wt.path, { force: true, onError }), false);
    await git(repo, ["worktree", "unlock", wt.path]);
    assert.equal(await removeWorktree(tooLong, repo, outside, { force: true, onError }), false, "not a worktree");
    assert.equal(await removeWorktree(tooLong, repo, repo, { force: true, onError }), false, "the checkout itself");
    assert.equal(why.length, 4, "every refusal is told");
    assert.equal(await removeWorktree(tooLong, repo, wt.path, { force: true, onError }), true);
    assert.equal(existsSync(wt.path), false);
    assert.equal(existsSync(`${wt.path}.deleting`), false);
    assert.doesNotMatch(await git(repo, ["worktree", "list"]), /gcli-r-20261223-1-1/);
    await kept(outside);
  } finally {
    setWorktreesRoot(undefined);
  }
});

test("dropDeps does not go through a linked package folder", async () => {
  const { root, outside } = await project();
  await mkdir(join(outside, "node_modules"));
  await writeFile(join(outside, "node_modules", "x"), "x");
  const checkout = join(root, "co");
  await mkdir(join(checkout, "packages"), { recursive: true });
  await git(checkout, ["init", "-q"]);
  await writeFile(join(checkout, ".gitignore"), "node_modules/\n");
  await symlink(outside, join(checkout, "packages", "linked"), "junction");
  await dropDeps(checkout, git);
  assert.equal(existsSync(join(outside, "node_modules", "x")), true);
});

test("the sweep finishes an interrupted removal and reports each removal at once", async () => {
  const { root, repo, outside } = await project();
  setWorktreesRoot(join(root, "worktrees"));
  try {
    const base = join(root, "worktrees", "proj");
    const cut = await createSessionWorktree(repo, "gcli-r-20261223-1-1", git);
    const reused = await createSessionWorktree(repo, "gcli-r-20261223-2-1", git);
    const worked = await createSessionWorktree(repo, "gcli-r-20261223-3-1", git);
    await packages(cut.path, outside);
    const note = async (path: string, ino?: number) => writeFile(`${path}.deleting`, JSON.stringify({ ino: ino ?? (await stat(path)).ino, at: Date.now(), force: false }));
    // Cut off: some files are already gone.
    await note(cut.path);
    await removeTree(join(cut.path, "a.txt"));
    // A note of an earlier folder of the same name, and new work after a note.
    await note(reused.path, 1);
    await note(worked.path);
    await new Promise((r) => setTimeout(r, 20));
    await writeFile(join(worked.path, "new.txt"), "new work\n");
    const seen: SweptWorktree[] = [];
    await sweepWorktrees(repo, git, { onRemoved: (w) => seen.push(w) });
    assert.deepEqual(seen, [{ path: join(base, "gcli-r-20261223-1-1"), resumed: true }]);
    assert.equal(existsSync(cut.path), false);
    for (const w of [reused, worked]) {
      assert.equal(existsSync(w.path), true);
      assert.equal(existsSync(`${w.path}.deleting`), false);
    }
    await kept(outside);
    // Each removal is told before the next folder is touched.
    const left: number[] = [];
    await removeTaskFolder(worked.path, { force: true });
    await git(repo, ["worktree", "prune"]);
    const two = await createSessionWorktree(repo, "gcli-r-20261223-4-1", git);
    await sweepWorktrees(repo, git, { now: Date.now() + 2 * DAY, freeBytes: async () => 500 * GB, onRemoved: () => left.push([reused, two].filter((w) => existsSync(w.path)).length) });
    assert.deepEqual(left, [1, 0]);
  } finally {
    setWorktreesRoot(undefined);
  }
});

test("leftovers git does not list: only task folders go, never a clone or another folder", async () => {
  const { root, repo, outside } = await project();
  setWorktreesRoot(join(root, "worktrees"));
  try {
    const base = join(root, "worktrees", "proj");
    const names = ["codex-r-20261208-36-2", "pool-gcli-1", "my-notes", "agy-r-20261208-1-1"];
    for (const n of names) await mkdir(join(base, n, "src"), { recursive: true });
    await packages(join(base, names[0]!), outside);
    await mkdir(join(base, "agy-r-20261208-1-1", ".git"));
    await symlink(outside, join(base, "gcli-r-20261208-2-1"), "junction");
    for (const n of names) await utimes(join(base, n), new Date(0), new Date(0));
    await sweepWorktrees(repo, git, { now: Date.now() + 2 * DAY });
    assert.deepEqual(names.filter((n) => existsSync(join(base, n))), ["my-notes", "agy-r-20261208-1-1"]);
    await kept(outside);
  } finally {
    setWorktreesRoot(undefined);
  }
});

test("a nearly full drive: safe task leftovers go without the day's wait", async () => {
  const { root, repo } = await project();
  setWorktreesRoot(join(root, "worktrees"));
  try {
    const done = await createSessionWorktree(repo, "gcli-r-20261223-1-1", git);
    const chat = await createSessionWorktree(repo, "fix-the-bug-12231200-ab12", git);
    const dirty = await createSessionWorktree(repo, "gcli-r-20261223-2-1", git);
    await writeFile(join(dirty.path, "new.txt"), "x");
    const own = await createSessionWorktree(repo, "gcli-r-20261223-3-1", git);
    await writeFile(join(own.path, "own.txt"), "x");
    await git(own.path, ["add", "-A"]);
    await git(own.path, ["commit", "-qm", "own"]);
    const soon = Date.now() + 3600_000;
    await sweepWorktrees(repo, git, { now: soon, freeBytes: async () => 40 * GB });
    assert.equal(existsSync(done.path), true, "not nearly full: it waits");
    await sweepWorktrees(repo, git, { now: soon, freeBytes: async () => 5 * GB });
    assert.equal(existsSync(done.path), false);
    for (const w of [chat, dirty, own]) assert.equal(existsSync(w.path), true, w.path);
  } finally {
    setWorktreesRoot(undefined);
  }
});

test("merged branches are judged by origin/main, also when the local main is far behind", async () => {
  const { root, repo } = await project();
  setWorktreesRoot(join(root, "worktrees"));
  try {
    const task = await createSessionWorktree(repo, "gcli-r-20261223-1-1", git);
    await writeFile(join(task.path, "done.txt"), "x");
    await git(task.path, ["add", "-A"]);
    await git(task.path, ["commit", "-qm", "done"]);
    // Merged on the server: origin/main has it, the local main does not.
    await git(task.path, ["push", "-q", "origin", "HEAD:main"]);
    const other = join(root, "other");
    await git(root, ["clone", "-q", join(root, "origin.git"), other]);
    await git(other, ["commit", "-qm", "later", "--allow-empty"]);
    await git(other, ["push", "-q", "origin", "HEAD:main"]);
    await git(repo, ["fetch", "-q", "origin"]);
    const chat = await createSessionWorktree(repo, "a-new-chat-12231200-ab12", git);
    const r = await cleanupWorktrees(repo, git);
    assert.deepEqual(r.removed.map((x) => [x.path.split(/[\\/]/).pop(), x.reason]), [["gcli-r-20261223-1-1", "merged"]]);
    assert.equal(existsSync(chat.path), true, "a new chat folder on the old local main has not started");
  } finally {
    setWorktreesRoot(undefined);
  }
});

test("the low-space warning looks at the task folders' drive too", async () => {
  assert.equal(await otherWorkDrive("e:\\KesherAI\\worktrees", "C:\\", "win32"), "E:\\");
  assert.equal(await otherWorkDrive("C:\\KesherAI\\worktrees", "C:\\", "win32"), undefined);
  assert.equal(await otherWorkDrive(undefined, "C:\\", "win32"), undefined);
  assert.equal(await otherWorkDrive(join(tmpdir(), "not-made-yet"), tmpdir()), undefined);
  assert.equal(driveName("E:\\"), "E:");
  assert.equal(driveName("/"), "/");
});

/** Runs `job` with some of {@link GENTLE} changed, then puts it back and forgets the drive trouble. */
async function gently(change: Partial<typeof GENTLE>, job: () => Promise<void>) {
  const was = { ...GENTLE };
  Object.assign(GENTLE, change);
  try {
    await job();
  } finally {
    Object.assign(GENTLE, was);
    clearDriveStop();
  }
}

/** A folder with `n` files. */
async function files(dir: string, n: number) {
  await mkdir(dir, { recursive: true });
  for (let i = 0; i < n; i++) await writeFile(join(dir, `f${i}`), "x");
}

const ioError = () => Promise.reject(Object.assign(new Error("i/o error"), { code: "EIO" }));

test("removals take turns, few files at once, with a rest after each batch and each folder", async () => {
  const { root } = await project();
  const [a, b] = [join(root, "a"), join(root, "b")];
  await files(a, 6);
  await files(b, 6);
  const log: string[] = [];
  let now = 0;
  let most = 0;
  const real = GENTLE.unlink;
  await gently({
    batch: 3,
    batchPauseMs: 7,
    folderPauseMs: 11,
    sleep: async (ms) => void log.push(`rest ${ms}`),
    unlink: async (p) => {
      most = Math.max(most, ++now);
      await new Promise((r) => setTimeout(r, 2));
      await real(p);
      now--;
      log.push(p.includes(`${a.slice(root.length)}`) ? "a" : "b");
    },
  }, async () => {
    assert.deepEqual(await Promise.all([removeTree(a), removeTree(b)]), [{ gone: true }, { gone: true }]);
  });
  assert.equal(most, 2);
  const order = log.filter((l) => l === "a" || l === "b").join("");
  assert.equal(order, "aaaaaabbbbbb", "one folder at a time");
  assert.equal(log.filter((l) => l === "rest 7").length, 4, "7 removals each: a rest after the 3rd and the 6th");
  assert.ok(log.indexOf("rest 11") > log.lastIndexOf("a") && log.indexOf("rest 11") < log.indexOf("b"), "a rest between the folders");
});

test("an I/O error stops the removals for a while", async () => {
  const { root } = await project();
  const dir = join(root, "a");
  await files(dir, 20);
  let tries = 0;
  await gently({ folderPauseMs: 0, unlink: () => (tries++, ioError()) }, async () => {
    const r = await removeTree(dir);
    assert.equal(r.gone, false);
    assert.match(r.error!, /drive trouble \(EIO/);
    assert.ok(tries <= GENTLE.parallel, `stopped at once, not after ${tries} files`);
    tries = 0;
    assert.equal((await removeTree(dir)).gone, false);
    assert.equal(tries, 0, "refused while stopped");
  });
  assert.equal(driveStopped(), undefined);
  assert.deepEqual(await removeTree(dir), { gone: true });
});

test("a call the drive does not answer stops the removals until it returns", async () => {
  const { root } = await project();
  const dir = join(root, "a");
  await files(dir, 1);
  let answer = () => {};
  await gently({ folderPauseMs: 0, opTimeoutMs: 200, cooldownMs: 0, unlink: () => new Promise<void>((r) => (answer = r)) }, async () => {
    const r = await removeTree(dir);
    assert.equal(r.gone, false);
    assert.match(r.error!, /no answer/);
    assert.ok(driveStopped(), "still stopped: the call has not returned");
    answer();
    await new Promise((res) => setImmediate(res));
    assert.equal(driveStopped(), undefined);
  });
});

test("the sweep stops at drive trouble and a later sweep finishes", async () => {
  const { root, repo } = await project();
  setWorktreesRoot(join(root, "worktrees"));
  try {
    const made = [await createSessionWorktree(repo, "gcli-r-20261223-1-1", git), await createSessionWorktree(repo, "gcli-r-20261223-2-1", git)];
    const sweep = (onFail?: (path: string) => void) => sweepWorktrees(repo, git, { now: Date.now() + 2 * DAY, freeBytes: async () => 500 * GB, ...(onFail ? { onFail } : {}) });
    const failed: string[] = [];
    await gently({ folderPauseMs: 0, unlink: ioError }, async () => {
      assert.deepEqual(await sweep((p) => failed.push(p)), []);
      assert.equal(failed.length, 1, "the second folder was not tried");
      assert.deepEqual(await sweep(), [], "skipped while stopped");
      for (const w of made) assert.equal(existsSync(join(w.path, "a.txt")), true);
    });
    await sweep();
    for (const w of made) assert.equal(existsSync(w.path), false);
  } finally {
    setWorktreesRoot(undefined);
  }
});
