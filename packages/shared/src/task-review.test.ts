import assert from "node:assert/strict";
import { test } from "node:test";
import { activeDecision, hasReview, parseUnifiedDiff, reviewActions } from "./task-review.js";

const DIFF = [
  "diff --git a/src/a.ts b/src/a.ts",
  "index 111..222 100644",
  "--- a/src/a.ts",
  "+++ b/src/a.ts",
  "@@ -1,2 +1,3 @@",
  " one",
  "-two",
  "+two!",
  "+three",
  "diff --git a/img/x.png b/img/x.png",
  "new file mode 100644",
  "index 000..333",
  "Binary files /dev/null and b/img/x.png differ",
  "diff --git a/old name.md b/new name.md",
  "similarity index 90%",
  "rename from old name.md",
  "rename to new name.md",
  "--- a/old name.md",
  "+++ b/new name.md",
  "@@ -1 +1 @@",
  "-x",
  "+y",
  "diff --git a/gone.txt b/gone.txt",
  "deleted file mode 100644",
  "--- a/gone.txt",
  "+++ /dev/null",
  "@@ -1 +0,0 @@",
  "-bye",
  "",
].join("\n");

test("parseUnifiedDiff lists files with counts, statuses and patches; binary files have no patch", () => {
  const r = parseUnifiedDiff(DIFF);
  assert.equal(r.totalFiles, 4);
  assert.equal(r.truncated, false);
  const [a, bin, ren, del] = r.files;
  assert.deepEqual([a?.path, a?.added, a?.removed, a?.status], ["src/a.ts", 2, 1, "modified"]);
  assert.ok(a?.patch?.startsWith("@@ -1,2 +1,3 @@") && !a.patch.includes("index 111"));
  assert.deepEqual([bin?.path, bin?.binary, bin?.status, bin?.patch], ["img/x.png", true, "added", undefined]);
  assert.deepEqual([ren?.path, ren?.oldPath, ren?.status], ["new name.md", "old name.md", "renamed"]);
  assert.deepEqual([del?.path, del?.status, del?.removed], ["gone.txt", "deleted", 1]);
});

test("parseUnifiedDiff caps one patch at a line boundary, the total, and the file count", () => {
  const big = ["diff --git a/b.txt b/b.txt", "--- a/b.txt", "+++ b/b.txt", "@@ -0,0 +1,50 @@", ...Array.from({ length: 50 }, (_, i) => `+line ${i}`)].join("\n");
  const cut = parseUnifiedDiff(big, { files: 10, patchChars: 100, totalChars: 1000 });
  const f = cut.files[0]!;
  assert.equal(f.truncated, true);
  assert.ok(f.patch!.length <= 100 && !f.patch!.endsWith("\n"));
  assert.equal(f.added, 50, "counts still cover the whole file");
  const two = parseUnifiedDiff(big + "\n" + big.replace(/b\.txt/g, "c.txt"), { files: 10, patchChars: 5000, totalChars: 200 });
  assert.equal(two.files[1]?.patch, undefined);
  assert.equal(two.files[1]?.truncated, true);
  assert.equal(two.truncated, true);
  const many = parseUnifiedDiff(DIFF, { files: 2, patchChars: 5000, totalChars: 5000 });
  assert.equal(many.files.length, 2);
  assert.equal(many.totalFiles, 4);
  assert.equal(many.truncated, true);
});

test("which answers are open, and an old answer stops counting once the task ends again", () => {
  assert.deepEqual(reviewActions({ status: "done", branch: "agy/t1-x", pushed: true }), { approve: true, reject: true, changes: true });
  assert.deepEqual(reviewActions({ status: "done", branch: "agy/t1-x" }), { approve: true, reject: true, changes: false });
  assert.deepEqual(reviewActions({ status: "partial", branch: "agy/t1-x-partial", pushed: true }), { approve: false, reject: true, changes: true });
  assert.deepEqual(reviewActions({ status: "running", branch: "b" }), { approve: false, reject: false, changes: false });
  const answered = { status: "done", branch: "b", pushed: true, endedAt: 10, ownerReview: { decision: "approved" as const, at: 20, by: "pc" } };
  assert.equal(reviewActions(answered).approve, false);
  const again = { ...answered, endedAt: 30 };
  assert.equal(activeDecision(again), undefined);
  assert.equal(reviewActions(again).approve, true);
  assert.equal(hasReview({ status: "waiting", branch: "b" }), false);
  assert.equal(hasReview({ status: "declined", branch: "b", endedAt: 5, ownerReview: { decision: "rejected", at: 5, by: "pc" } }), true);
});
