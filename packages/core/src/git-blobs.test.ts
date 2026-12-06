import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { batchReader, pairReader, parseBatch } from "./git-blobs.js";
import { flushSpawnStats, installSpawnStats } from "./spawn-stats.js";
import { rmRetry } from "./test-util.js";

test("parseBatch reads sizes in bytes (Hebrew), skips missing and over-limit text", () => {
  const he = "שלום";
  const out = Buffer.concat([
    Buffer.from(`${"a".repeat(40)} blob ${Buffer.byteLength(he)}\n`), Buffer.from(he), Buffer.from("\n"),
    Buffer.from("x:nope missing\n"),
    Buffer.from(`${"b".repeat(40)} blob 5\nhello\n`),
  ]);
  const r = parseBatch(out, ["a", "x:nope", "b"], 6);
  assert.equal(r.get("a")?.text, undefined, "8 bytes is over the 6-byte limit");
  assert.equal(r.get("a")?.size, 8);
  assert.equal(r.has("x:nope"), false);
  assert.equal(r.get("b")?.text, "hello");
});

test("one batch process replaces two per file (measured: 30 files)", async () => {
  const repo = mkdtempSync(join(tmpdir(), "kesher-blobs-"));
  try {
    const g = (...a: string[]) => execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@example.invalid", ...a], { cwd: repo, stdio: "pipe" });
    g("init", "-q");
    const names: string[] = [];
    for (let i = 0; i < 30; i++) {
      writeFileSync(join(repo, `f${i}.md`), `קובץ ${i}\n`);
      names.push(`HEAD:f${i}.md`);
    }
    g("add", ".");
    g("commit", "-q", "-m", "x");
    names.push("HEAD:missing.md");

    // Before: one pair of git commands per file.
    let calls = 0;
    const pair = pairReader(async (cwd, args) => {
      calls++;
      try {
        return { code: 0, out: execFileSync("git", args, { cwd, encoding: "utf8" }) };
      } catch {
        return { code: 128, out: "" };
      }
    });
    const before = await pair(repo, names, 1024);
    const pairCalls = calls;

    // After: one process; the counter sees it.
    const stop = installSpawnStats(() => undefined, 3_600_000);
    flushSpawnStats();
    const after = await batchReader(() => "git")(repo, names, 1024);
    const line = flushSpawnStats() ?? "";
    stop();

    assert.equal(pairCalls, 61, "30 sizes + 30 bodies + the missing file's size");
    assert.match(line, /spawns\/min=1 top=git:cat-file git:cat-file=1/);
    assert.equal(after.size, 30);
    assert.equal(after.get("HEAD:f7.md")?.text, "קובץ 7\n");
    assert.equal(after.has("HEAD:missing.md"), false);
    assert.equal(before.get("HEAD:f7.md")?.text?.trim(), after.get("HEAD:f7.md")?.text?.trim());
    console.info(`[perf-measure] git processes for 30 files: before=${pairCalls} after=1`);
  } finally {
    await rmRetry(repo); // a git batch process may still hold the folder for a moment on Windows
  }
});

test("a spec with a line break is never sent", async () => {
  const r = await batchReader(() => "git")(tmpdir(), ["HEAD:a\nHEAD:b"], 10);
  assert.equal(r.size, 0);
});
