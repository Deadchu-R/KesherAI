import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { buildRepoMap, firstSentence } from "./gen-repo-map.mjs";

const repo = join(fileURLToPath(import.meta.url), "..", "..");

test("the first documented sentence, with LF or CRLF line ends", () => {
  assert.equal(firstSentence("/**\r\n * Does a thing.\r\n * More.\r\n */\r\nexport const a = 1;"), "Does a thing.");
  assert.equal(firstSentence("export const a = 1;"), "");
});

test("a long sentence is cut at a word end, never inside a quote, backtick or bracket", () => {
  const long = firstSentence('/** Made-up links in a model\'s answer (a small local model wrote "[play a song](download://music/a-very-long-name.mp3)" and more words) end. */');
  assert.ok(long.endsWith("…") && !long.includes('"') && !long.includes("(") && long.length <= 100, long);
  assert.equal(firstSentence("/** Runs `a. b` first. Then more. */"), "Runs `a. b` first.");
  const words = firstSentence(`/** ${"alpha beta gamma ".repeat(12)}done. */`);
  assert.ok(/ (alpha|beta|gamma)…$/.test(words) && words.length <= 100, words);
});

test("the map of this repo is identical between runs, short, forward-slashed and personal-detail free", () => {
  const a = buildRepoMap(repo);
  assert.equal(buildRepoMap(repo), a);
  const lines = a.split("\n").length;
  assert.ok(lines > 20 && lines <= 450, `lines: ${lines}`);
  assert.ok(!a.includes("\\") && !a.includes("\r"));
  assert.ok(!/\b[\w.-]+@[\w-]+\.[a-z]{2,}\b/i.test(a), "no email");
  assert.ok(a.includes("## packages/core") && a.includes("### packages/core/src/routes"));
});

test("a small fake repo: folder, purpose, key file with its exports", () => {
  const root = mkdtempSync(join(tmpdir(), "kesher-test-repomap-"));
  try {
    mkdirSync(join(root, "packages", "x", "src"), { recursive: true });
    writeFileSync(join(root, "packages", "x", "package.json"), JSON.stringify({ description: "Package X." }));
    writeFileSync(join(root, "packages", "x", "src", "index.ts"), "/** The entry. More. */\nexport function hello() {}\n");
    writeFileSync(join(root, "packages", "x", "src", "a.test.ts"), "export const t = 1;\n");
    const map = buildRepoMap(root);
    assert.match(map, /## packages\/x\n\nPackage X\./);
    assert.match(map, /- `src\/`: 1 source files/);
    assert.match(map, /`index\.ts`: The entry\. \[hello\]/);
    assert.ok(!map.includes("a.test.ts"));
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
