import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { createSessionWorktree, setWorktreesRoot } from "./session-worktrees.js";
import { isTryFolder, retireTries } from "./task-tries.js";
import { TASK, git as run, guardedCoder, inboxFor, setup, sh } from "./inbox-test-kit.js";
import { rmRetry } from "./test-util.js";

const ID = "c-20261119-07";
const GB = 1024 ** 3;
const git = async (cwd: string, args: string[]) => sh(cwd, "-c", "user.name=t", "-c", "user.email=t@example.invalid", ...args);
const target = (p: string) => join(p, "apps", "kesherd", "target");

/** A project whose builds are ignored, with `n` earlier tries of one task, each with build output. */
async function tries(n: number) {
  const { root, repo } = await setup({ [ID]: TASK(ID, "opencode") });
  setWorktreesRoot(join(root, "drive-e"));
  await writeFile(join(repo, ".gitignore"), "target/\n.kesher/\n");
  await sh(repo, "add", "-A");
  await sh(repo, "commit", "-qm", "ignore");
  await sh(repo, "push", "-q", "origin", "main");
  const folders = [];
  for (let i = 1; i <= n; i++) {
    const w = await createSessionWorktree(repo, `codex-${ID}-${i + 1}`, git, { branch: `codex/${ID}-clear-r${i + 1}` });
    await build(w.path);
    folders.push(w);
  }
  return { root, repo, folders };
}

async function build(path: string) {
  await mkdir(join(target(path), "debug"), { recursive: true });
  await writeFile(join(target(path), "debug", "kesherd.bin"), "x".repeat(1000));
}

const done = async (root: string) => {
  setWorktreesRoot(undefined);
  await rmRetry(root);
};

test("a try folder is named for its task, not for a longer id", () => {
  assert.ok(isTryFolder("codex-h-fix-2", "h-fix"));
  assert.ok(isTryFolder("agy-r-20261229-11-3", "r-20261229-11"));
  assert.ok(!isTryFolder("agy-r-20261229-113-3", "r-20261229-11"));
  assert.ok(!isTryFolder("my-chat-r-20261229-11-3", "r-20261229-11"));
});

for (const free of [GB, 500 * GB]) {
  test(`several tries of a waiting task, ${free / GB} GB free: every build output goes, the work stays`, async () => {
    const { root, repo, folders } = await tries(3);
    try {
      await writeFile(join(folders[1]!.path, "new-work.ts"), "not committed\n");
      const { inbox } = inboxFor(repo, root, undefined, {}, undefined, { freeBytes: async () => free });
      await inbox.sync();
      await inbox.sweepWorktreesOnce();
      assert.deepEqual(folders.map((f) => existsSync(target(f.path))), [false, false, false]);
      assert.equal(await readFile(join(folders[1]!.path, "new-work.ts"), "utf8"), "not committed\n");
    } finally {
      await done(root);
    }
  });
}

test("nothing is deleted while a game runs", async () => {
  const { root, repo, folders } = await tries(2);
  try {
    const { inbox } = inboxFor(repo, root, undefined, {}, undefined, { freeBytes: async () => GB, gameActive: () => true });
    await inbox.sync();
    await inbox.sweepWorktreesOnce();
    assert.deepEqual(folders.map((f) => existsSync(target(f.path))), [true, true]);
  } finally {
    await done(root);
  }
});

test("a new try removes the earlier folders after saving their work; the running one keeps its build output", async () => {
  const { root, repo, folders } = await tries(3);
  try {
    const [clean, dirty, unpushed] = folders as [(typeof folders)[0], (typeof folders)[0], (typeof folders)[0]];
    await writeFile(join(dirty.path, "new-work.ts"), "not committed\n");
    await writeFile(join(unpushed.path, "own.ts"), "committed, not pushed\n");
    await git(unpushed.path, ["add", "own.ts"]);
    await git(unpushed.path, ["commit", "-qm", "own"]);
    let running = "";
    let started = () => {};
    const up = new Promise<void>((r) => (started = r));
    const { coder } = guardedCoder({ steps: [], hang: true });
    const inner = coder.run;
    coder.run = async (p) => {
      running = p.worktree;
      await build(running);
      started();
      return inner(p);
    };
    const { inbox } = inboxFor(repo, root, coder, {}, undefined, { freeBytes: async () => 20 * GB });
    await inbox.sync();
    const pump = inbox.pumpOpencode();
    await up;
    assert.deepEqual([clean, dirty, unpushed].map((f) => existsSync(f.path)), [false, false, false]);
    assert.equal(await sh(repo, "show", `${dirty.branch}-saved:new-work.ts`), "not committed");
    assert.equal(await sh(repo, "show", `${unpushed.branch}:own.ts`), "committed, not pushed");
    assert.equal((await run(repo, ["rev-parse", "--verify", "-q", `refs/heads/${clean.branch}`])).code, 0, "no branch is deleted");
    // An earlier try that still has a folder (kept, or made before this fix) while the new one runs.
    const late = await createSessionWorktree(repo, `codex-${ID}-9`, git, { branch: `codex/${ID}-clear-r9` });
    await build(late.path);
    await inbox.sweepWorktreesOnce();
    assert.ok(!existsSync(target(late.path)), "an earlier try of a running task loses its build output");
    assert.ok(existsSync(target(running)), "the running try is left alone");
    await inbox.stop(ID);
    await pump;
    await inbox.idle();
    assert.ok(!existsSync(target(running)), "a stopped try keeps no build output");
  } finally {
    await done(root);
  }
});

test("work the new try continues from is committed onto its own branch", async () => {
  const { root, repo, folders } = await tries(1);
  try {
    const [w] = folders as [(typeof folders)[0]];
    await writeFile(join(w.path, "half.ts"), "half done\n");
    const [r] = await retireTries(repo, git, { id: ID, continuesFrom: `refs/heads/${w.branch}` });
    assert.equal(r?.savedTo, w.branch);
    assert.equal(r?.removed, true);
    assert.equal(await sh(repo, "show", `${w.branch}:half.ts`), "half done");
  } finally {
    await done(root);
  }
});

test("work that cannot be saved keeps the folder: only its build output goes", async () => {
  const { root, repo, folders } = await tries(1);
  try {
    const [w] = folders as [(typeof folders)[0]];
    await mkdir(join(w.path, "inner"), { recursive: true });
    await sh(join(w.path, "inner"), "init", "-q");
    await writeFile(join(w.path, "inner", "only-here.ts"), "x\n");
    const [r] = await retireTries(repo, git, { id: ID });
    assert.equal(r?.removed, false);
    assert.match(r?.kept ?? "", /could not be saved/);
    assert.ok(existsSync(join(w.path, "inner", "only-here.ts")));
    assert.ok(!existsSync(target(w.path)));
  } finally {
    await done(root);
  }
});
