import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import type { TaskInboxDeps } from "./inbox-runner.js";
import { git, inboxFor, sh, syncAndRun } from "./inbox-test-kit.js";
import { detectCodeFolders, detectMainBranch, taskBaseRef } from "./project-layout.js";
import { INBOX_DEFAULTS } from "./task-inbox.js";

/** A clone of a bare origin whose first branch is `branch`, with the given files committed and pushed. */
async function project(branch: string, files: Record<string, string>) {
  const root = mkdtempSync(join(tmpdir(), "kesher-layout-"));
  const origin = join(root, "origin.git");
  const repo = join(root, "repo");
  await sh(root, "init", "--quiet", "--bare", "-b", branch, origin);
  await sh(root, "clone", "--quiet", origin, repo);
  await sh(repo, "checkout", "-q", "-b", branch);
  for (const [path, text] of Object.entries(files)) {
    mkdirSync(dirname(join(repo, path)), { recursive: true });
    writeFileSync(join(repo, path), text);
  }
  await sh(repo, "add", "-A");
  await sh(repo, "commit", "-q", "-m", "init");
  await sh(repo, "push", "-q", "origin", branch);
  return { root, origin, repo };
}

test("the main branch: main when it is there, else the remote's default, else master", async () => {
  const { root, repo } = await project("master", { "src/a.py": "a = 1\n" });
  try {
    assert.equal(await detectMainBranch(git, repo), "master");
    assert.equal(await taskBaseRef(git, repo, "origin/main"), "refs/remotes/origin/master");
    assert.equal(await taskBaseRef(git, repo, "origin/release"), "refs/remotes/origin/release");
    assert.equal(await taskBaseRef(git, repo, "abc1234"), "abc1234");
    // The remote's default wins over master; "release" is never taken for it.
    await sh(repo, "push", "-q", "origin", "master:trunk", "master:release");
    await sh(repo, "remote", "set-head", "origin", "trunk");
    assert.equal(await detectMainBranch(git, repo), "trunk");
    await sh(repo, "remote", "set-head", "origin", "release");
    assert.equal(await detectMainBranch(git, repo), "master");
    // A project that has main behaves as before.
    await sh(repo, "push", "-q", "origin", "master:main");
    assert.equal(await detectMainBranch(git, repo), "main");
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("no remote branch at all: main, as before", async () => {
  assert.equal(await detectMainBranch(async () => ({ code: 1, out: "" }), "x"), "main");
});

test("code folders: KesherAI's own repository gets the list it had", () => {
  assert.deepEqual(detectCodeFolders(join(dirname(fileURLToPath(import.meta.url)), "..", "..", "..")), INBOX_DEFAULTS.allowedPaths);
});

test("code folders: src, Python packages, and nothing for a project that shows none", () => {
  const root = mkdtempSync(join(tmpdir(), "kesher-folders-"));
  try {
    assert.deepEqual(detectCodeFolders(root), []);
    assert.deepEqual(detectCodeFolders(undefined), []);
    for (const file of ["src/a.ts", "tests/t.py", "mypkg/__init__.py", "scripts/__init__.py", "node_modules/x/i.js", "assets/a.png", "packages/x/readme.md"]) {
      mkdirSync(dirname(join(root, file)), { recursive: true });
      writeFileSync(join(root, file), "");
    }
    assert.deepEqual(detectCodeFolders(root), ["src/**", "tests/**", "mypkg/**"]);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("a task runs in a project whose branch is master and code is in src, and master is left alone", async () => {
  const { root, origin, repo } = await project("master", { "src/a.ts": "export const a = 1;\n" });
  const inboxClone = join(root, "writer");
  await sh(root, "clone", "--quiet", origin, inboxClone);
  await sh(inboxClone, "checkout", "-q", "--orphan", "kesher-inbox");
  await sh(inboxClone, "rm", "-rfq", ".");
  mkdirSync(join(inboxClone, "tasks"), { recursive: true });
  // No allowed_paths and no base: both come from the project.
  writeFileSync(join(inboxClone, "tasks", "c-20261227-01.md"), "---\nid: c-20261227-01\ntitle: Change a\nexecutor: opencode\nrisk: low\nsize: S\ncheck: git status\n---\n\n## Goal\nChange a.\n");
  await sh(inboxClone, "add", "-A");
  await sh(inboxClone, "commit", "-q", "-m", "tasks");
  await sh(inboxClone, "push", "-q", "origin", "kesher-inbox");
  const master = await sh(repo, "rev-parse", "origin/master");
  const coder: NonNullable<TaskInboxDeps["coder"]> = {
    ready: () => true,
    models: async () => ["opencode-go/mimo-v2.6-flash"],
    free: {},
    run: async ({ worktree, onStep }) => {
      writeFileSync(join(worktree, "src", "a.ts"), "export const a = 2;\n");
      onStep(1);
      return { text: "" };
    },
  };
  const { inbox } = inboxFor(repo, root, coder, { baseCheck: "" });
  try {
    await syncAndRun(inbox);
    const t = await inbox.task("c-20261227-01");
    assert.deepEqual([t.status, t.pushed, t.allowedPaths], ["done", true, ["src/**"]], t.note);
    assert.match(t.branch, /^ocgo\//);
    assert.equal(await sh(origin, "rev-parse", "master"), master, "the main branch is not touched");
  } finally {
    await inbox.idle();
    rmSync(root, { recursive: true, force: true });
  }
});

test("an install from before the detection keeps the standing list", async () => {
  const root = mkdtempSync(join(tmpdir(), "kesher-kept-"));
  try {
    mkdirSync(join(root, "src"), { recursive: true });
    const paths = async (more: Record<string, unknown>) => (await inboxFor(root, root, undefined, more).inbox.state(true)).settings.allowedPaths;
    assert.deepEqual(await paths({}), ["src/**"]);
    assert.deepEqual(await paths({ detectPaths: false }), INBOX_DEFAULTS.allowedPaths);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
