import { test } from "node:test";
import assert from "node:assert/strict";
import { caseCollisions, comparablePath, isInsideAnyRoot, isWindowsUnsafeName } from "./worktree-safety.js";

test("reserved and unsafe Windows names are found", () => {
  for (const n of ["con", "NUL.txt", "com1", "LPT9", "a.", "a ", "a:b", "a?b", ""]) assert.equal(isWindowsUnsafeName(n), true, n);
  for (const n of ["console", "fix-login-1120", "com10", "a.b"]) assert.equal(isWindowsUnsafeName(n), false, n);
});

test("comparablePath unifies separators, the long prefix and case", () => {
  assert.equal(comparablePath("C:\\Work\\Repo\\", true), "c:/work/repo");
  assert.equal(comparablePath("\\\\?\\C:\\Work\\Repo", true), "c:/work/repo");
  assert.equal(comparablePath("\\\\?\\UNC\\srv\\share\\a", true), "//srv/share/a");
  assert.equal(comparablePath("C:\\a\\..\\b", false), "C:/b");
  assert.equal(comparablePath("/a/b/../c/", false), "/a/c");
});

test("isInsideAnyRoot accepts only strict children", () => {
  assert.equal(isInsideAnyRoot("C:\\wt\\repo\\task-1", ["c:/WT/repo"], true), true);
  assert.equal(isInsideAnyRoot("\\\\?\\C:\\wt\\repo\\task-1", ["C:\\wt\\repo"], true), true);
  assert.equal(isInsideAnyRoot("C:\\wt\\repo", ["C:\\wt\\repo"], true), false);
  assert.equal(isInsideAnyRoot("C:\\wt\\repo-other\\x", ["C:\\wt\\repo"], true), false);
  assert.equal(isInsideAnyRoot("C:\\wt\\repo\\..\\x", ["C:\\wt\\repo"], true), false);
  assert.equal(isInsideAnyRoot("C:\\", ["C:\\wt"], true), false);
  assert.equal(isInsideAnyRoot("/w/Repo/a", ["/w/repo"], false), false);
  assert.equal(isInsideAnyRoot("/w/repo/a", ["/w/repo"], false), true);
});

test("caseCollisions groups names that differ only by case", () => {
  assert.deepEqual(caseCollisions(["Fix", "fix", "other"]), [["Fix", "fix"]]);
  assert.deepEqual(caseCollisions(["a", "b"]), []);
});
