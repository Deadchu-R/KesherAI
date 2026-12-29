import assert from "node:assert/strict";
import { test } from "node:test";
import { caseCollisions, comparablePath, isInsideAnyRoot, isWindowsUnsafeName } from "./worktree-safety.js";
import { readGolden, writeGolden } from "../../../tools/identity/golden.mjs";

const NAMES = ["", "con", "CON", "prn.txt", "aux.", "nul", "com1", "com0", "lpt9.a.b", "com10", "console", "con\n.x", "con.a\nb", "a.", "a ", "a", ".a", "a<b", "a>b", "a:b", 'a"b', "a|b", "a?b", "a*b", "a\\b", "a/b", "a\tb", "a\u001fb", "שם", "a..b"];
const PATHS = [
  "", ".", "..", "/", "//", "/w/root", "/w/root/", "/w/root/x", "/w/root-other", "/w/root/../x", "/w/root/./a//b/", "/..", "/../..", "a/../..", "../a/b/..", "./a", "w/root",
  "C:\\", "C:/", "c:\\Work\\Root", "C:\\work\\root\\x", "C:\\work\\root\\..\\..\\..\\..", "C:/work//root/./x/", "C:\\work\\root ", "C:work", "C:", "\\\\", "\\\\server", "\\\\server\\", "\\\\server\\share", "\\\\server\\share\\", "\\\\server\\share\\a\\..\\..", "\\\\server\\share\\dir\\x", "\\\\\\server\\share", "//server/share/x",
  "\\\\?\\C:\\work\\root\\x", "\\\\?\\UNC\\server\\share\\x", "\\\\?\\unc\\Server\\Share", "\\\\?\\", "/w/ROOT/x", "/w/root/x\\y", "\\w\\root\\x", "C:\\work\\root-other", "D:\\work\\root\\x",
];
const ROOTS = [["/w/root"], ["C:\\work\\root"], ["\\\\server\\share"], ["\\\\server\\share\\dir"], ["/"], ["C:\\"], [""], ["."], [], ["/nope", "/w"]];

test("worktree_safety identity fixture matches TypeScript", () => {
  const cases: unknown[] = [];
  for (const n of NAMES) cases.push({ op: "unsafe", in: n, out: isWindowsUnsafeName(n) });
  for (const p of PATHS) cases.push({ op: "comparable", in: p, out: [comparablePath(p, false), comparablePath(p, true)] });
  for (const roots of ROOTS) cases.push({ op: "inside", in: roots, out: PATHS.map((p) => `${+isInsideAnyRoot(p, roots, false)}${+isInsideAnyRoot(p, roots, true)}`) });
  cases.push({ op: "paths", in: PATHS, out: PATHS.length });
  for (const names of [[], ["a"], ["a", "a"], ["Fix", "fix", "FIX", "x", "Y", "y"], ["שם", "שם"]]) cases.push({ op: "collisions", in: names, out: caseCollisions(names) });
  if (process.env.KESHER_GOLDEN_WRITE === "1") writeGolden("worktree_safety", cases);
  assert.deepEqual(readGolden("worktree_safety").map((c) => JSON.stringify(c)), cases.map((c) => JSON.stringify(c)));
});
