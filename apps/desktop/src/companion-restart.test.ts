import assert from "node:assert/strict";
import { mkdtemp, readFile, writeFile } from "node:fs/promises";
import { existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { MARK_MAX_AGE_MS, companionLauncher, markCompanionForRestart, pidAlive, restartCompanionIfMarked } from "./companion-restart.js";

const dir = () => mkdtemp(join(tmpdir(), "kesher-comp-restart-"));
const running = (root: string, pid = 4321) => writeFile(join(root, "companion.json"), JSON.stringify({ port: 47831, token: "a".repeat(64), pid }));

test("a note is written only while the Companion runs", async () => {
  const root = await dir();
  assert.equal(await markCompanionForRestart(root, { alive: () => true }), false);
  await running(root);
  assert.equal(await markCompanionForRestart(root, { alive: () => false }), false);
  assert.equal(existsSync(join(root, "companion-restart.json")), false);
  assert.equal(await markCompanionForRestart(root, { alive: (p) => p === 4321, now: () => 100 }), true);
  assert.deepEqual(JSON.parse(await readFile(join(root, "companion-restart.json"), "utf8")), { at: 100 });
});

test("the new KesherAI starts the Companion once, only from a fresh note and only when it is not running", async () => {
  const root = await dir();
  let starts = 0;
  const d = { alive: () => false, launch: () => void starts++, now: () => 1000 };
  assert.equal(await restartCompanionIfMarked(root, d), false);
  await writeFile(join(root, "companion-restart.json"), JSON.stringify({ at: 500 }));
  assert.equal(await restartCompanionIfMarked(root, d), true);
  assert.equal(starts, 1);
  assert.equal(existsSync(join(root, "companion-restart.json")), false);
  assert.equal(await restartCompanionIfMarked(root, d), false);
  // A stale note and a Companion that already runs start nothing, and the note is removed.
  await writeFile(join(root, "companion-restart.json"), JSON.stringify({ at: 1000 - MARK_MAX_AGE_MS - 1 }));
  assert.equal(await restartCompanionIfMarked(root, d), false);
  await writeFile(join(root, "companion-restart.json"), JSON.stringify({ at: 900 }));
  await running(root);
  assert.equal(await restartCompanionIfMarked(root, { ...d, alive: () => true }), false);
  assert.equal(starts, 1);
  assert.equal(existsSync(join(root, "companion-restart.json")), false);
});

test("a broken note or file starts nothing, and the launcher is found only on Windows", async () => {
  const root = await dir();
  await writeFile(join(root, "companion-restart.json"), "{nope");
  assert.equal(await restartCompanionIfMarked(root, { alive: () => false, launch: () => assert.fail("no start") }), false);
  await writeFile(join(root, "companion.json"), JSON.stringify({ pid: "x" }));
  assert.equal(await markCompanionForRestart(root, { alive: () => true }), false);
  assert.equal(pidAlive(process.pid), true);
  assert.equal(companionLauncher(root, "win32"), undefined);
  await writeFile(join(root, "kesher-companion.vbs"), "");
  assert.equal(companionLauncher(root, "win32"), join(root, "kesher-companion.vbs"));
  assert.equal(companionLauncher(root, "linux"), undefined);
});
