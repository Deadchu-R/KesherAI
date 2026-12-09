import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import type { InboxTaskView } from "@kesher/shared";
import { git, sh } from "./inbox-test-kit.js";
import { applyDecision, cleanChangeNote, decisionRefusal, keepExpired, readReview } from "./task-review.js";

const task = (over: Partial<InboxTaskView> = {}): InboxTaskView =>
  ({ id: "t1", title: "Add a button", executor: "local", risk: "low", from: "claude", base: "main", allowedPaths: [], forbiddenPaths: [], check: "", maxMinutes: 5, maxFiles: 5, goal: "g", status: "done", runBy: "local", branch: "agy/t1-add", pushed: false, ...over }) as InboxTaskView;

/** A repo with `main` and a work branch that edits, adds a binary and adds a file whose text names a home folder. */
async function repoWithBranch(): Promise<string> {
  const dir = mkdtempSync(join(tmpdir(), "kesher-review-"));
  await sh(dir, "init", "-q", "-b", "main");
  writeFileSync(join(dir, "a.txt"), "one\ntwo\n");
  await sh(dir, "add", "."); await sh(dir, "commit", "-qm", "base");
  await sh(dir, "checkout", "-qb", "agy/t1-add");
  writeFileSync(join(dir, "a.txt"), "one\ntwo\nthree\n");
  writeFileSync(join(dir, "bin.dat"), Buffer.from([0, 1, 2, 0, 255]));
  mkdirSync(join(dir, "d"));
  writeFileSync(join(dir, "d", "n.md"), "see /home/someone/project/x\n");
  await sh(dir, "add", "."); await sh(dir, "commit", "-qm", "work");
  await sh(dir, "checkout", "-q", "main");
  return dir;
}

test("readReview reads the branch against its base: files, counts, binary listed only, no personal path", async () => {
  const dir = await repoWithBranch();
  const r = await readReview(git, dir, task(), { username: "someone", home: "/home/someone" });
  assert.equal(r.source, "git");
  assert.deepEqual(r.files.map((f) => f.path).sort(), ["a.txt", "bin.dat", "d/n.md"]);
  const bin = r.files.find((f) => f.path === "bin.dat")!;
  assert.equal(bin.binary, true);
  assert.equal(bin.patch, undefined);
  assert.equal(r.files.find((f) => f.path === "a.txt")!.added, 1);
  const text = JSON.stringify(r);
  assert.ok(!text.includes("someone"), "the user name never shows");
  assert.ok(text.includes("~/project/x"));
  assert.ok(!text.includes(dir), "no folder path of this computer");
  assert.deepEqual(r.actions, { approve: true, reject: true, changes: false });
});

test("readReview refuses a branch name that is not a plain ref and falls back to the stored diff", async () => {
  const dir = await repoWithBranch();
  const stored = "diff --git a/z.ts b/z.ts\n--- a/z.ts\n+++ b/z.ts\n@@ -1 +1 @@\n-a\n+b\n";
  for (const branch of ["--output=/tmp/pwned", "agy/missing"]) {
    const r = await readReview(git, dir, task({ branch, diff: stored, files: [{ path: "z.ts", added: 1, removed: 1 }] }));
    assert.equal(r.source, "stored");
    assert.equal(r.files[0]?.path, "z.ts");
  }
});

test("the three answers change the task: approve marks it, reject declines and keeps the branch, changes needs a note", () => {
  const t = task({ pushed: true, endedAt: 100 });
  assert.equal(decisionRefusal(t, "approved"), undefined);
  assert.match(decisionRefusal(task({ status: "partial", pushed: true }), "approved") ?? "", /finished/);
  assert.match(decisionRefusal(task({ status: "running" }), "rejected") ?? "", /no finished work/);
  applyDecision(t, "approved", "pc", 200);
  assert.equal(t.status, "done");
  assert.equal(t.ownerReview?.decision, "approved");
  assert.match(t.note ?? "", /nothing was merged/);
  assert.match(decisionRefusal(t, "rejected") ?? "", /already answered/);

  const r = task({ pushed: true, endedAt: 100 });
  const rev = applyDecision(r, "rejected", "phone-1", 1000, { keepDays: 2 });
  assert.equal(r.status, "declined");
  assert.equal(rev.keepUntil, 1000 + 2 * 86_400_000);
  assert.equal(keepExpired(r, 1000), false);
  assert.equal(keepExpired(r, 1000 + 2 * 86_400_000), true);

  assert.throws(() => cleanChangeNote("   "), /Write what to change/);
  assert.equal(cleanChangeNote("make it\u0000 blue"), "make it  blue");
  assert.equal(cleanChangeNote("x".repeat(5000)).length, 2000);
});
