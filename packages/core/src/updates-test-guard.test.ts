import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { test } from "node:test";
import { updateBlockedUnderTest } from "./updates.js";

const repoRoot = resolve(import.meta.dirname, "../../..");

test("the update never touches the real repository root under tests or the UI check", () => {
  assert.equal(updateBlockedUnderTest(repoRoot, { NODE_ENV: "test" }), true);
  assert.equal(updateBlockedUnderTest(repoRoot, { KESHER_UI_CHECK: "1" }), true);
  assert.equal(updateBlockedUnderTest(repoRoot, { NODE_TEST_CONTEXT: "child-v8" }), true);
});

test("a temporary folder, or a normal run, is not blocked", () => {
  const tmp = mkdtempSync(join(tmpdir(), "kesher-upd-guard-"));
  mkdirSync(join(tmp, ".git"));
  assert.equal(updateBlockedUnderTest(tmp, { NODE_ENV: "test" }), false);
  assert.equal(updateBlockedUnderTest(repoRoot, {}), false);
});

test("Updater.apply refuses to run update.mjs in the real repository while testing", async () => {
  const { Updater } = await import("./updates.js");
  const u = new Updater(repoRoot, { version: "0.0.0", repo: "o/r", install: async () => undefined });
  const info = await u.version();
  if (info.install !== "git") return;
  await assert.rejects(u.apply(), /turned off under tests/);
});
