import { test } from "node:test";
import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { existsSync, rmSync } from "node:fs";
import { mkdir, mkdtemp, rm, utimes, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import { createSessionWorktree, setWorktreesRoot, sweepWorktrees, type Git } from "./session-worktrees.js";
import { WorktreePool } from "./worktree-pool.js";
import { TASK, fakeCoder, inboxFor, setup, syncAndRun } from "./inbox-test-kit.js";

const run = promisify(execFile);
const git: Git = async (cwd, args) => (await run("git", ["-c", "user.name=t", "-c", "user.email=t@example.invalid", ...args], { cwd })).stdout;
const GB = 1024 ** 3;

/** A repo with an `origin`, ignoring packages and `dist`, but not `target` (a new Rust crate without its ignore line). */
async function project() {
  const root = await mkdtemp(join(tmpdir(), "kesher-space-"));
  const repo = join(root, "proj");
  await git(root, ["init", "-q", "--bare", "-b", "main", join(root, "origin.git")]);
  await git(root, ["clone", "-q", join(root, "origin.git"), repo]);
  await git(repo, ["checkout", "-q", "-b", "main"]);
  await writeFile(join(repo, ".gitignore"), "node_modules/\ndist/\n");
  await mkdir(join(repo, "src", "out"), { recursive: true });
  await writeFile(join(repo, "src", "out", "tracked.ts"), "a\n");
  await mkdir(join(repo, "apps", "kesherd"), { recursive: true });
  await writeFile(join(repo, "apps", "kesherd", "Cargo.toml"), "[package]\n");
  await git(repo, ["add", "-A"]);
  await git(repo, ["commit", "-qm", "init"]);
  await git(repo, ["push", "-q", "origin", "main"]);
  return { root, repo };
}

async function build(path: string) {
  for (const d of ["node_modules/pkg", "dist", "apps/kesherd/target/debug", "packages/core/dist"]) {
    await mkdir(join(path, d), { recursive: true });
    await writeFile(join(path, d, "big.bin"), "x".repeat(1000));
  }
  await writeFile(join(path, "apps", "kesherd", "target", "CACHEDIR.TAG"), "Signature: 8a477f597d28d172789f06886806bc55\n");
}

const built = (p: string) => ["node_modules", "dist", "apps/kesherd/target", "packages/core/dist"].filter((d) => existsSync(join(p, d)));

test("a nearly full drive while a task runs: other folders lose their build output, unsaved and unpushed work stays", async () => {
  const { root, repo } = await project();
  setWorktreesRoot(join(root, "worktrees"));
  try {
    const running = await createSessionWorktree(repo, "gcli-r-20261223-1-1", git);
    const finished = await createSessionWorktree(repo, "codex-r-20261223-2-1", git);
    const dirty = await createSessionWorktree(repo, "agy-r-20261223-3-1", git);
    const unpushed = await createSessionWorktree(repo, "ocgo-r-20261223-4-1", git);
    const waiting = await createSessionWorktree(repo, "gcli-r-20261223-5-1", git);
    for (const w of [running, finished, dirty, unpushed, waiting]) await build(w.path);
    await writeFile(join(dirty.path, "new-work.ts"), "not committed\n");
    await writeFile(join(unpushed.path, "own.ts"), "committed, not pushed\n");
    await git(unpushed.path, ["add", "own.ts"]);
    await git(unpushed.path, ["commit", "-qm", "own"]);
    const open = (p: string) => /-r-20261223-(1|5)-/.test(p);
    const o = { isBusy: open, isActive: (p: string) => /-r-20261223-1-/.test(p), freeBytes: async () => 2 * GB, now: Date.now() + 3 * 24 * 3600_000 };
    await sweepWorktrees(repo, git, o);
    assert.equal(built(running.path).length, 4, "the running task keeps everything");
    for (const w of [dirty, unpushed, waiting]) assert.deepEqual(built(w.path), [], w.path);
    assert.equal(existsSync(join(dirty.path, "new-work.ts")), true, "uncommitted work stays");
    assert.equal(existsSync(join(unpushed.path, "own.ts")), true, "unpushed work stays");
    assert.equal(existsSync(join(dirty.path, "src", "out", "tracked.ts")), true, "a tracked folder named like output stays");
    // A closed task with uncommitted work keeps it too.
    await sweepWorktrees(repo, git, { ...o, isClosed: (p) => /-r-20261223-3-/.test(p) });
    assert.equal(existsSync(join(dirty.path, "new-work.ts")), true);
    assert.equal(existsSync(finished.path), false, "finished, clean and pushed: the folder goes");
  } finally {
    setWorktreesRoot(undefined);
    await rm(root, { recursive: true, force: true });
  }
});

test("with room, a finished task folder loses its build output at once and keeps its packages", async () => {
  const { root, repo } = await project();
  setWorktreesRoot(join(root, "worktrees"));
  try {
    const finished = await createSessionWorktree(repo, "codex-r-20261223-2-1", git);
    await build(finished.path);
    await writeFile(join(finished.path, "keep.ts"), "x\n");
    await sweepWorktrees(repo, git, { freeBytes: async () => 500 * GB });
    assert.deepEqual(built(finished.path), ["node_modules"]);
  } finally {
    setWorktreesRoot(undefined);
    await rm(root, { recursive: true, force: true });
  }
});

test("with room, a pool slot loses its build output only when its branch's task is closed and it is not in use", async () => {
  const { root, repo } = await project();
  setWorktreesRoot(join(root, "worktrees"));
  try {
    const slot = async (n: number, task: string) => {
      const w = await createSessionWorktree(repo, `pool-codex-${n}`, git, { branch: `codex/${task}-fix` });
      await build(w.path);
      await writeFile(join(w.path, "new-work.ts"), "not committed\n");
      return w;
    };
    const closed = await slot(1, "r-20261223-2");
    const open = await slot(2, "r-20261223-3");
    const busy = await slot(3, "r-20261223-4");
    const isClosed = (p: string) => /r-20261223-(2|4)-/.test(p);
    await sweepWorktrees(repo, git, { isClosed, isBusy: (p) => p === busy.path || p.endsWith("pool-codex-3"), freeBytes: async () => 500 * GB });
    assert.deepEqual(built(closed.path), ["node_modules"], "closed: build output goes, packages stay");
    assert.equal(existsSync(join(closed.path, "new-work.ts")), true, "uncommitted work stays");
    assert.equal(built(open.path).length, 4, "an open task's slot keeps everything");
    assert.equal(built(busy.path).length, 4, "a slot in use keeps everything");
  } finally {
    setWorktreesRoot(undefined);
    await rm(root, { recursive: true, force: true });
  }
});

test("by default only the newest 5 idle folders keep their packages", async () => {
  const { root, repo } = await project();
  setWorktreesRoot(join(root, "worktrees"));
  try {
    const made: string[] = [];
    for (let n = 1; n <= 7; n++) {
      const w = await createSessionWorktree(repo, `codex-r-20261223-${n}-1`, git);
      await build(w.path);
      await writeFile(join(w.path, "keep.ts"), "x\n");
      const at = new Date(Date.now() - (8 - n) * 60_000);
      await utimes(w.path, at, at);
      made.push(w.path);
    }
    await sweepWorktrees(repo, git, { freeBytes: async () => 500 * GB });
    assert.deepEqual(made.map((p) => existsSync(join(p, "node_modules"))), [false, false, true, true, true, true, true]);
  } finally {
    setWorktreesRoot(undefined);
    await rm(root, { recursive: true, force: true });
  }
});

test("a failed worktree list removes nothing (every folder would look forgotten)", async () => {
  const { root, repo } = await project();
  setWorktreesRoot(join(root, "worktrees"));
  try {
    const w = await createSessionWorktree(repo, "codex-r-20261223-2-1", git);
    const broken: Git = async (cwd, args) => {
      if (args.includes("list")) throw new Error("No space left on device");
      return git(cwd, args);
    };
    assert.deepEqual(await sweepWorktrees(repo, broken, { now: Date.now() + 30 * 24 * 3600_000 }), []);
    assert.equal(existsSync(w.path), true);
  } finally {
    setWorktreesRoot(undefined);
    await rm(root, { recursive: true, force: true });
  }
});

test("a pool slot in use is busy also by the path git prints", async () => {
  const { root, repo } = await project();
  setWorktreesRoot(join(root, "worktrees"));
  try {
    const pool = new WorktreePool(git, { log: () => undefined });
    const wt = await pool.take(repo, "codex", "t1", { branch: "codex/t1", base: "main" });
    assert.ok(wt);
    assert.equal(pool.isBusy(`${wt.path}/`), true);
    if (process.platform === "win32") assert.equal(pool.isBusy(wt.path.replace(/\\/g, "/")), true);
  } finally {
    setWorktreesRoot(undefined);
    await rm(root, { recursive: true, force: true });
  }
});

const GIT_FULL = "fatal: could not create work tree dir: No space left on device";

test("the inbox waits for room with a clear note, then starts by itself; a full-drive failure goes back in line", async () => {
  const { root, repo: inboxRepo } = await setup({ "c-20261223-01": TASK("c-20261223-01", "opencode", "size: S\n") });
  const { coder, runs } = fakeCoder();
  let free = 2 * GB;
  const { inbox } = inboxFor(inboxRepo, root, coder, {}, undefined, { freeBytes: async () => free });
  try {
    await syncAndRun(inbox);
    let t = await inbox.task("c-20261223-01");
    assert.equal(t.status, "waiting");
    assert.match(t.note ?? "", /2 GB free.*ממתינה למקום/s);
    assert.equal(runs.length, 0);
    assert.equal((await inbox.spaceStatus()).waiting, true);
    // Room again: the next tick starts it. The work folder fails once on a full drive.
    free = 100 * GB;
    const priv = inbox as unknown as { taskWorktree: (...a: unknown[]) => Promise<unknown> };
    const real = priv.taskWorktree.bind(inbox);
    let fails = 1;
    priv.taskWorktree = (...a) => (fails-- > 0 ? Promise.reject(new Error(GIT_FULL)) : real(...a));
    await inbox.spaceTick();
    await inbox.idle();
    await inbox.pumpOpencode();
    await inbox.idle();
    assert.ok(fails < 1, "the full drive was hit");
    assert.equal(runs.length, 1);
    t = await inbox.task("c-20261223-01");
    assert.equal(t.status, "done", t.note);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
