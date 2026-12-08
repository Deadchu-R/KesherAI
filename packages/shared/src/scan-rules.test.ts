import { test } from "node:test";
import assert from "node:assert/strict";
import { formatScanReport, parseDiffAdded, scanAddedLines } from "./scan-rules.js";

const diff = [
  "diff --git a/packages/core/src/routes/x.ts b/packages/core/src/routes/x.ts",
  "--- a/packages/core/src/routes/x.ts",
  "+++ b/packages/core/src/routes/x.ts",
  "@@ -3,0 +4,3 @@",
  "+const a = readFileSync(p);",
  "+// eval(old) is fine in a comment",
  "+const out = execSync(`git ${arg}`);",
  "diff --git a/old.ts b/old.ts",
  "--- a/old.ts",
  "+++ /dev/null",
  "@@ -1 +0,0 @@",
  "-eval(x)",
  "diff --git a/packages/core/src/x.test.ts b/packages/core/src/x.test.ts",
  "--- a/packages/core/src/x.test.ts",
  "+++ b/packages/core/src/x.test.ts",
  "@@ -1,0 +1,1 @@",
  "+eval('1');",
].join("\n");

test("parseDiffAdded keeps the new line numbers and skips deleted files", () => {
  const files = parseDiffAdded(diff);
  assert.deepEqual(files.map((f) => f.path), ["packages/core/src/routes/x.ts", "packages/core/src/x.test.ts"]);
  assert.deepEqual(files[0]?.added.map((a) => a.line), [4, 5, 6]);
});

test("rules flag sync I/O in a route and a shell built from text, skip comments and tests", () => {
  const found = scanAddedLines(parseDiffAdded(diff));
  assert.deepEqual(found.map((f) => `${f.rule}:${f.line}`).sort(), ["shell-template:6", "sync-io-route:4", "sync-io-route:6"]);
});

test("weak random only counts in files that guard access", () => {
  const line = [{ line: 1, text: "const id = Math.random().toString(36);" }];
  assert.equal(scanAddedLines([{ path: "apps/web/src/Thing.tsx", added: line }]).length, 0);
  assert.equal(scanAddedLines([{ path: "packages/core/src/pair-code.ts", added: line }])[0]?.rule, "weak-random");
});

test("a secret compared with === is flagged, timingSafeEqual is not", () => {
  const f = (text: string) => scanAddedLines([{ path: "packages/core/src/a.ts", added: [{ line: 1, text }] }]).map((x) => x.rule);
  assert.deepEqual(f("if (token === expected) return true;"), ["secret-compare"]);
  assert.deepEqual(f("if (timingSafeEqual(a, b)) return true;"), []);
  assert.deepEqual(f("const tokenCount = 3;"), []);
});

test("the report groups by kind and says so when nothing was found", () => {
  assert.match(formatScanReport([])[0] ?? "", /No pattern findings/);
  const r = formatScanReport(scanAddedLines(parseDiffAdded(diff)));
  assert.equal(r[0], "security: 1");
  assert.ok(r.some((l) => l === "performance: 2"));
});
