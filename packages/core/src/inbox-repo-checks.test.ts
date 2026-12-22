import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { failureLine, generateCommand, lintCommand } from "./inbox-repo-checks.js";

const repo = (files: Record<string, string>) => {
  const dir = mkdtempSync(join(tmpdir(), "kesher-repochecks-"));
  for (const [f, text] of Object.entries(files)) {
    mkdirSync(join(dir, f, ".."), { recursive: true });
    writeFileSync(join(dir, f), text);
  }
  return dir;
};

test("inbox repo checks: the generate script is used only when the pnpm repo has it", async () => {
  const pkg = JSON.stringify({ scripts: { "inbox:generate": "node gen.mjs" } });
  assert.deepEqual(await generateCommand(repo({ "package.json": pkg, "pnpm-lock.yaml": "" })), ["pnpm", "-s", "run", "inbox:generate"]);
  assert.equal(await generateCommand(repo({ "package.json": pkg })), undefined);
  assert.equal(await generateCommand(repo({ "package.json": "{}", "pnpm-lock.yaml": "" })), undefined);
  assert.equal(await generateCommand(repo({ "package.json": "not json", "pnpm-lock.yaml": "" })), undefined);
});

test("inbox repo checks: lint gets the changed code files, never .claude/, deleted or oddly named ones", () => {
  const files = { "pnpm-lock.yaml": "", "eslint.config.js": "", "a.ts": "", "-x.mjs": "", "b.md": "", ".claude/c.js": "", "d e.js": "" };
  const dir = repo(files);
  assert.deepEqual(lintCommand(dir, [...Object.keys(files).slice(2), "gone.ts"]), ["pnpm", "-s", "exec", "eslint", "--no-warn-ignored", "./a.ts", "./-x.mjs"]);
  assert.equal(lintCommand(dir, ["b.md"]), undefined);
  assert.equal(lintCommand(repo({ "pnpm-lock.yaml": "", "a.ts": "" }), ["a.ts"]), undefined);
});

test("inbox repo checks: the failure line is short and has no worktree path", () => {
  assert.equal(failureLine("/w/t/a.ts\n\n  1:1  error  x is unused\n", "/w/t"), "./a.ts | 1:1 error x is unused");
});
