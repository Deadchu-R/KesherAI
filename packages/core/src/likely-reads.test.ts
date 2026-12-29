import { test } from "node:test";
import assert from "node:assert/strict";
import { likelyReads, readWhole } from "./likely-reads.js";

test("the files a task names, their tests and its single-file paths", () => {
  const tree = ["src/a.ts", "src/a.test.ts", "src/b.ts", "src/c.ts", "docs/card.md", "x/index.ts", "y/index.ts", "z/index.ts", "w/index.ts"];
  const got = likelyReads({ title: "Fix a.ts", goal: "Not index.ts, not gone.ts. See ./src/b.ts.", source: "docs/card.md", allowedPaths: ["src/c.ts", "src/**"] }, tree);
  assert.deepEqual(got.sort(), ["docs/card.md", "src/a.test.ts", "src/a.ts", "src/b.ts", "src/c.ts"]);
});

test("a long document is searched, not read whole, so it does not choose the executor", () => {
  assert.ok(!readWhole("docs/WORK_LIST.md", "x\n".repeat(700)));
  assert.ok(readWhole("docs/research/r.md", "x\n".repeat(100)));
  assert.ok(readWhole("src/big.test.ts", "x\n".repeat(700)));
  assert.ok(!readWhole("a.bin", "a\0b"));
});
