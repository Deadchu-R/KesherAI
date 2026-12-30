import { test } from "node:test";
import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { existsSync } from "node:fs";
import { mkdir, mkdtemp, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import { GENTLE, clearDriveStop, removeTree } from "./remove-folder.js";
import { createSessionWorktree, dropRebuildable, setWorktreesRoot, sweepWorktrees, type Git } from "./session-worktrees.js";
import { cleanupWorktrees } from "./worktree-cleanup.js";
import { TASK, fakeCoder, inboxFor, setup, syncAndRun } from "./inbox-test-kit.js";
import { rmRetry } from "./test-util.js";

const run = promisify(execFile);
const git: Git = async (cwd, args) => (await run("git", ["-c", "user.name=t", "-c", "user.email=t@example.invalid", ...args], { cwd })).stdout;
const GB = 1024 ** 3;

async function file(path: string, ...parts: string[]) {
  const full = join(path, ...parts);
  await mkdir(join(full, ".."), { recursive: true });
  await writeFile(full, "x\n");
  return full;
}

/** A project with an `origin`, on a work branch beside main. */
async function project() {
  setWorktreesRoot(undefined);
  const root = await mkdtemp(join(tmpdir(), "kesher-full-"));
  const repo = join(root, "proj");
  await git(root, ["init", "-q", "--bare", "-b", "main", join(root, "origin.git")]);
  await git(root, ["clone", "-q", join(root, "origin.git"), repo]);
  await git(repo, ["checkout", "-q", "-b", "main"]);
  await writeFile(join(repo, ".gitignore"), ".kesher/\nnode_modules/\ntarget/\ndist/\n");
  await file(repo, "vendor", "node_modules", "kept.js");
  await git(repo, ["add", "-A"]);
  await git(repo, ["add", "-f", "vendor/node_modules/kept.js"]);
  await git(repo, ["commit", "-qm", "init"]);
  await git(repo, ["push", "-q", "origin", "main"]);
  await git(repo, ["checkout", "-q", "-b", "work"]);
  return { root, repo };
}

async function commit(path: string, name: string) {
  await file(path, name);
  await git(path, ["add", name]);
  await git(path, ["commit", "-qm", name]);
}

test("work already in the current work branch counts as merged; a commit only local branches hold keeps its branch", async () => {
  const { root, repo } = await project();
  try {
    const local = await createSessionWorktree(repo, "codex-r-20261226-1-1", git);
    const pushed = await createSessionWorktree(repo, "codex-r-20261226-2-1", git);
    const open = await createSessionWorktree(repo, "codex-r-20261226-3-1", git);
    const chat = await createSessionWorktree(repo, "a-chat-12260000-ab12", git);
    await commit(local.path, "local.ts");
    await commit(pushed.path, "pushed.ts");
    await commit(open.path, "open.ts");
    await git(repo, ["push", "-q", "origin", pushed.branch]);
    await git(repo, ["merge", "-q", "--no-ff", "-m", "m", local.branch, pushed.branch]);
    const r = await cleanupWorktrees(repo, git);
    assert.deepEqual(r.removed.map((x) => x.reason), ["merged", "merged"]);
    assert.equal(existsSync(local.path) || existsSync(pushed.path), false);
    assert.ok(existsSync(open.path), "unmerged work stays");
    assert.ok(existsSync(chat.path), "a chat that has not committed yet keeps its folder");
    const branches = await git(repo, ["branch", "--format=%(refname:short)"]);
    assert.match(branches, new RegExp(local.branch), "only the local work branch holds it: the branch stays");
    assert.doesNotMatch(branches, new RegExp(pushed.branch));
  } finally {
    await rmRetry(root);
  }
});

test("an ended task's folder loses only ignored rebuildable folders, never through a link, never the main copy", async () => {
  const { root, repo } = await project();
  try {
    const main = await file(repo, "node_modules", "dep", "index.js");
    const src = await file(repo, "shared", "source.ts");
    const wt = await createSessionWorktree(repo, "gcli-r-20261226-4-1", git);
    await file(wt.path, "node_modules", "pkg", "a.js");
    await file(wt.path, "apps", "k", "target", "debug", "bin");
    await file(wt.path, "apps", "web", "dist", "x.js");
    const unsaved = await file(wt.path, "apps", "web", "new.ts");
    // A folder with a build's name that git does not ignore is the task's own work.
    const out = await file(wt.path, "out", "notes.md");
    await symlink(join(repo, "shared"), join(wt.path, "node_modules", "linked"), "junction");
    await mkdir(join(wt.path, "apps", "other"), { recursive: true });
    await symlink(join(repo, "node_modules"), join(wt.path, "apps", "other", "node_modules"), "junction");
    assert.equal(await dropRebuildable(repo, wt.path, git), true);
    for (const gone of ["apps/k/target", "apps/web/dist", "node_modules/pkg"]) assert.equal(existsSync(join(wt.path, ...gone.split("/"))), false, gone);
    for (const kept of [main, src, unsaved, out, join(wt.path, "vendor", "node_modules", "kept.js")]) assert.equal(existsSync(kept), true, kept);
    assert.equal(await dropRebuildable(repo, repo, git), false, "never the user's own checkout");
    assert.equal(existsSync(main), true);
  } finally {
    await rmRetry(root);
  }
});

test("a folder git lists from behind a junction is left alone, also when it leads inside the checkout", async () => {
  const { root, repo } = await project();
  try {
    const wt = await createSessionWorktree(repo, "gcli-r-20261226-7-1", git);
    await symlink(join(wt.path, "vendor"), join(wt.path, "alias"), "junction");
    // git for Windows walks into a junction and lists what is behind it; said here by hand, so every system checks it.
    const windows: Git = async (cwd, args) => (await git(cwd, args)) + (args.includes("--ignored") ? "alias/node_modules/\0" : "");
    await dropRebuildable(repo, wt.path, windows);
    assert.equal(existsSync(join(wt.path, "vendor", "node_modules", "kept.js")), true);
  } finally {
    await rmRetry(root);
  }
});

test("nearly full drive: idle folders lose their packages, the running one keeps everything", async () => {
  const { root, repo } = await project();
  try {
    const running = await createSessionWorktree(repo, "gcli-r-20261226-5-1", git);
    const idle = await createSessionWorktree(repo, "gcli-r-20261226-6-1", git);
    for (const w of [running, idle]) {
      await file(w.path, "node_modules", "pkg", "a.js");
      await commit(w.path, "own.ts");
    }
    await sweepWorktrees(repo, git, { isBusy: (p) => p.includes("-20261226-5-"), freeBytes: async () => GB });
    assert.equal(existsSync(join(running.path, "node_modules")), true);
    assert.equal(existsSync(join(idle.path, "node_modules")), false);
    assert.equal(existsSync(join(idle.path, "own.ts")), true);
  } finally {
    await rmRetry(root);
  }
});

/** A coder whose run installs packages and leaves a file outside the task's paths, so its folder is kept. */
async function blockedRun(free: () => number) {
  const { root, repo } = await setup({ "c-20261226-01": TASK("c-20261226-01", "opencode", "size: S\n") });
  await writeFile(join(repo, ".git", "info", "exclude"), "node_modules/\n");
  const { coder } = fakeCoder();
  const inner = coder.run;
  let folder = "";
  coder.run = async (o) => {
    folder = o.worktree;
    await file(o.worktree, "node_modules", "pkg", "a.js");
    await file(o.worktree, "tools", "kept.ts");
    return inner(o);
  };
  // A saved `false` from before the switch was removed changes nothing.
  const kit = inboxFor(repo, root, coder, { worktreeCleanup: false }, undefined, { freeBytes: async () => free() });
  await syncAndRun(kit.inbox);
  return { ...kit, root, folder: () => folder };
}

test("a task that ends unmerged on a nearly full drive keeps its source and loses its packages", async () => {
  const k = await blockedRun(() => 40 * GB);
  try {
    assert.equal((await k.inbox.task("c-20261226-01")).status, "partial");
    assert.equal(existsSync(join(k.folder(), "tools", "kept.ts")), true, "uncommitted or unpushed work stays");
    assert.equal(existsSync(join(k.folder(), "node_modules")), false);
  } finally {
    await rmRetry(k.root);
  }
});

test("drive errors pause the cleanup: said once, and it resumes by itself", async (t) => {
  const k = await blockedRun(() => 40 * GB);
  const unlink = GENTLE.unlink;
  t.after(() => {
    GENTLE.unlink = unlink;
    clearDriveStop();
  });
  try {
    const f = await file(k.root, "f");
    GENTLE.unlink = () => Promise.reject(Object.assign(new Error("io"), { code: "EIO" }));
    await removeTree(f);
    await k.inbox.spaceTick();
    await k.inbox.spaceTick();
    assert.equal(k.notes.filter((n) => n.includes("Cleanup paused")).length, 1);
    assert.equal((await k.inbox.spaceStatus()).cleanupPaused, true);
    assert.equal((await k.inbox.state(true)).cleanupPaused, true);
    GENTLE.unlink = unlink;
    clearDriveStop();
    await k.inbox.spaceTick();
    assert.equal((await k.inbox.spaceStatus()).cleanupPaused, undefined);
  } finally {
    await rmRetry(k.root);
  }
});
