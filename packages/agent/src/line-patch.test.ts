import { test } from "node:test";
import assert from "node:assert/strict";
import { createTwoFilesPatch, formatPatch } from "diff";
import { changedLines, linePatch, MAX_DIFF_EDITS } from "./line-patch.js";
import { undoHunk } from "./tools.js";

const many = (word: string, n: number) => Array.from({ length: n }, (_, i) => `${word} ${i}\n`).join("");

test("past the limit a rewrite, a new file and an emptied one read as the full search would write them", () => {
  const n = MAX_DIFF_EDITS + 1;
  for (const [before, after] of [
    [many("old", n), many("new", n)],
    ["", many("new", n)],
    [many("old", n), ""],
    [`x\ny\n${many("old", n)}z`, `x\ny\n${many("new", n)}z`],
  ] as const) {
    assert.equal(formatPatch(linePatch("a/f", "b/f", before, after)), createTwoFilesPatch("a/f", "b/f", before, after, "", "", { context: 3 }));
  }
});

test("a huge rewrite is one hunk, found quickly, and it can be put back", () => {
  const before = `keep\n${many("old", 30_000)}end\n`;
  const after = `keep\n${many("new", 30_000)}end\n`;
  const started = performance.now();
  const patch = linePatch("a", "b", before, after);
  assert.deepEqual(changedLines(before, after), { added: 30_000, removed: 30_000 });
  // The full search takes minutes here; the bound is far above what a slow machine needs.
  assert.ok(performance.now() - started < 20_000);
  assert.equal(patch.hunks.length, 1);
  assert.equal(undoHunk(before, after, 0), before);
  assert.equal(undoHunk(before, after, 1), undefined);
});
