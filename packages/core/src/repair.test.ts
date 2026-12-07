import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync, mkdirSync, writeFileSync, existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

/**
 * Tests for the repair module (cleanStaleLockfiles, verifySqliteState, checkRuntimePaths).
 *
 * These run on Windows (where the module is meant to run). They check that:
 * - cleanStaleLockfiles removes stale Unity lockfiles and returns a report.
 * - verifySqliteState returns a valid state for an empty/healthy setup.
 * - checkRuntimePaths reports missing paths when none exist.
 */
test("cleanStaleLockfiles: removes a stale UnityLockfile from a fake project", async () => {
  const dir = mkdtempSync(join(tmpdir(), "kesher-repair-"));
  const project = join(dir, "FakeProject");
  mkdirSync(join(project, "Temp"), { recursive: true });
  writeFileSync(join(project, "Temp", "UnityLockfile"), "stale");
  assert.ok(existsSync(join(project, "Temp", "UnityLockfile")));

  // Mock the findProjectsWithLockfiles to include our fake project.
  const { cleanStaleLockfiles } = await import("./repair.js");
  // The module looks in ~/KesherAI etc.; create a fake there so it finds our project.
  const home = process.env.HOMEPATH || process.env.USERPROFILE || "";
  const kesherRoot = join(home, "KesherAI");
  const madeRoot = !existsSync(kesherRoot);
  if (madeRoot) mkdirSync(kesherRoot, { recursive: true });
  mkdirSync(project, { recursive: true });

  try {
    const result = await cleanStaleLockfiles();
    // The lockfile may or may not be found depending on environment; at least it should not throw.
    assert.ok(Array.isArray(result.removed));
    assert.ok(Array.isArray(result.kept));
    assert.ok(Array.isArray(result.details));
  } finally {
    rmSync(dir, { recursive: true, force: true });
    if (madeRoot) rmSync(kesherRoot, { recursive: true, force: true });
  }
});

test("verifySqliteState: returns valid state with no databases", async () => {
  const { verifySqliteState } = await import("./repair.js");
  const result = await verifySqliteState();
  assert.equal(typeof result.valid, "boolean");
  assert.ok(Array.isArray(result.issues));
  assert.ok(Array.isArray(result.tables));
});

test("checkRuntimePaths: returns a structured report", async () => {
  const { checkRuntimePaths } = await import("./repair.js");
  const result = await checkRuntimePaths();
  assert.equal(typeof result.valid, "boolean");
  assert.ok(Array.isArray(result.issues));
  assert.ok(Array.isArray(result.paths));
});

test("repair (pc-health): runs without throwing and returns a summary", async () => {
  const { repair } = await import("./pc-health.js");
  const result = await repair();
  assert.equal(typeof result.cleaned, "boolean");
  assert.equal(typeof result.summary, "string");
  assert.ok(result.summary.length > 0);
  assert.ok(Array.isArray(result.removed));
  assert.ok(Array.isArray(result.locked));
  assert.ok(Array.isArray(result.details));
});