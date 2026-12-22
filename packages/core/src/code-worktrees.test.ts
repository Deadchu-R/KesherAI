import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, readFile, rm, writeFile, stat } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { CodeWorktrees, runGit, sessionRefPrefix } from "./code-worktrees.js";

async function makeRepo(): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), "kesher-code-"));
  const id = ["-c", "user.name=t", "-c", "user.email=t@localhost"];
  await runGit(dir, ["init", "-q"]);
  await writeFile(join(dir, "a.txt"), "one\n");
  await runGit(dir, ["add", "."]);
  await runGit(dir, [...id, "commit", "-qm", "first"]);
  return dir;
}

const exists = (p: string) => stat(p).then(() => true, () => false);

test("session ids are checked before they reach a path or a ref", () => {
  assert.equal(sessionRefPrefix("abc-1"), "refs/kesher-code/abc-1/");
  assert.throws(() => sessionRefPrefix("../x"));
  assert.throws(() => sessionRefPrefix("a b"));
});

test("two sessions on one repo: each undo restores only its own worktree", async () => {
  const repo = await makeRepo();
  const wt = new CodeWorktrees();
  try {
    const [a, b] = await Promise.all([wt.open("s1", repo), wt.open("s2", repo)]);
    assert.notEqual(a.dir, b.dir);
    await writeFile(join(a.dir, "a.txt"), "A edit\n");
    await writeFile(join(b.dir, "a.txt"), "B edit\n");
    await Promise.all([wt.snapshot("s1", "a1"), wt.snapshot("s2", "b1")]);

    await writeFile(join(a.dir, "a.txt"), "A broke it\n");
    await writeFile(join(a.dir, "new.txt"), "made after the point\n");
    await writeFile(join(b.dir, "a.txt"), "B later\n");

    const back = await wt.undo("s1");
    assert.equal(back.label, "a1");
    assert.equal(await readFile(join(a.dir, "a.txt"), "utf8"), "A edit\n");
    assert.equal(await exists(join(a.dir, "new.txt")), false);
    // Session 2 and the user's own checkout are untouched.
    assert.equal(await readFile(join(b.dir, "a.txt"), "utf8"), "B later\n");
    assert.equal(await readFile(join(repo, "a.txt"), "utf8"), "one\n");
    assert.equal((await runGit(repo, ["status", "--porcelain"])).out.trim(), "");

    await assert.rejects(wt.undo("s1", 9), /No undo point/);
    assert.equal(await wt.close("s1"), true);
    assert.equal(await exists(a.dir), false);
    assert.equal((await runGit(repo, ["for-each-ref", "refs/kesher-code/s1/"])).out.trim(), "");
    assert.notEqual((await runGit(repo, ["for-each-ref", "refs/kesher-code/s2/"])).out.trim(), "");
    await wt.close("s2");
  } finally {
    await rm(repo, { recursive: true, force: true });
  }
});
