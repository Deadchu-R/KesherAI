import assert from "node:assert/strict";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { healthFailure, isBadVersion, releaseHoldReason, silentInstallFailure, startDecision, UpdateGuard, type HealthResults } from "./update-guard.js";

const ok: HealthResults = { server: true, health: true, web: true, models: true };

test("healthFailure: passes when all answer; the hub only counts when it was up", () => {
  assert.equal(healthFailure(ok, false), undefined);
  assert.equal(healthFailure({ ...ok, web: false }, false), "the web page did not load");
  assert.equal(healthFailure({ ...ok, server: false, health: false }, false), "the server did not answer");
  assert.equal(healthFailure(ok, true), "the hub link did not come back");
  assert.equal(healthFailure({ ...ok, hub: true }, true), undefined);
});

test("startDecision and the bad-version skip", () => {
  assert.equal(startDecision({ bad: [] }, "0.6.2"), "none");
  assert.equal(startDecision({ bad: [], pending: { from: "0.6.1", to: "0.6.2", at: 0, hubUp: false } }, "0.6.2"), "check");
  assert.equal(startDecision({ bad: [], pending: { from: "0.6.1", to: "0.6.2", at: 0, hubUp: false } }, "0.6.1"), "not-installed");
  assert.equal(startDecision({ bad: ["0.6.2"], rollingBack: { from: "0.6.2", to: "0.6.1" } }, "0.6.1"), "rolled-back");
  assert.equal(isBadVersion({ bad: ["0.6.2"] }, "0.6.2"), true);
  assert.equal(isBadVersion({ bad: ["0.6.2"] }, "0.6.3"), false);
  assert.equal(isBadVersion({ bad: [] }, undefined), false);
});

test("releaseHoldReason: held until a version newer than the bad one runs", () => {
  assert.match(releaseHoldReason({ bad: ["0.6.10"] }, "0.6.9") ?? "", /0\.6\.10/);
  assert.match(releaseHoldReason({ bad: ["0.6.10"] }, "0.6.10") ?? "", /rolled back/);
  assert.equal(releaseHoldReason({ bad: ["0.6.10"] }, "0.6.11"), undefined);
});

test("UpdateGuard: a failed check marks the version bad, notifies once and runs the kept installer", async () => {
  const dir = await mkdtemp(join(tmpdir(), "kesher-guard-"));
  try {
    const installer = join(dir, "KesherAI-Setup-0.6.1.exe");
    await writeFile(installer, "x");
    let version = "0.6.1";
    let t = 0;
    const notes: string[] = [];
    const ran: string[] = [];
    const g = new UpdateGuard({
      file: join(dir, "guard.json"),
      version: async () => version,
      hubUp: () => false,
      probe: async () => ({ ...ok, models: false }),
      previous: async () => ({ version: "0.6.1", file: installer }),
      reinstall: async (f) => void ran.push(f),
      notify: (n) => void notes.push(n.title),
      now: () => t,
      windowMs: 30_000,
      sleep: async (ms) => void (t += ms),
      everyMs: 10_000,
    });
    await g.beforeInstall("0.6.2");
    version = "0.6.2";
    assert.equal(await g.onStart(), "check");
    assert.equal(g.isBad("0.6.2"), true);
    assert.deepEqual(ran, [installer]);
    assert.equal(notes.length, 1);
    assert.match(notes[0]!, /Update 0\.6\.2 rolled back: the model list did not answer/);
    assert.equal(g.view().lastRollback?.reinstalled, true);
    assert.ok(g.releaseHoldNow());
    // After the old version starts again, the rollback is finished and nothing more happens.
    version = "0.6.1";
    assert.equal(await g.onStart(), "rolled-back");
    assert.equal(notes.length, 1);
    assert.equal(JSON.parse(await readFile(join(dir, "guard.json"), "utf8")).rollingBack, undefined);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test("UpdateGuard: a passing check keeps the version", async () => {
  const dir = await mkdtemp(join(tmpdir(), "kesher-guard-"));
  try {
    let version = "0.6.1";
    let probes = 0;
    const g = new UpdateGuard({
      file: join(dir, "guard.json"),
      version: async () => version,
      hubUp: () => true,
      probe: async () => (++probes < 3 ? { ...ok, hub: false } : { ...ok, hub: true }),
      previous: async () => undefined,
      reinstall: async () => assert.fail("no rollback"),
      notify: () => assert.fail("no note"),
      sleep: async () => undefined,
    });
    await g.beforeInstall("0.6.2");
    version = "0.6.2";
    await g.onStart();
    assert.equal(g.checking, "passed");
    assert.equal(g.isBad("0.6.2"), false);
    assert.equal(probes, 3);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test("silentInstallFailure: only an older running version counts", () => {
  assert.equal(silentInstallFailure({ to: "0.6.2" }, "0.6.1"), true);
  assert.equal(silentInstallFailure({ to: "0.6.2" }, "0.6.3"), false, "a newer version installed by hand is not a failure");
});

test("UpdateGuard: an installer that ended silently is recorded and told once at the next start", async () => {
  const dir = await mkdtemp(join(tmpdir(), "kesher-guard-"));
  try {
    let version = "0.6.1";
    const notes: string[] = [];
    const deps = {
      file: join(dir, "guard.json"),
      version: async () => version,
      hubUp: () => false,
      probe: async () => ok,
      previous: async () => undefined,
      reinstall: async () => assert.fail("no rollback"),
      notify: (n: { title: string }) => void notes.push(n.title),
      now: () => 5_000,
      sleep: async () => undefined,
    };
    const g = new UpdateGuard(deps);
    await g.beforeInstall("0.6.2");
    // The app quit for the installer; the installer ended without installing, and the old version starts again.
    assert.equal(await new UpdateGuard(deps).onStart(), "not-installed");
    assert.equal(notes.length, 1);
    assert.match(notes[0]!, /Update 0\.6\.2 did not install/);
    const again = new UpdateGuard(deps);
    assert.equal(await again.onStart(), "none", "told once");
    assert.equal(notes.length, 1);
    assert.deepEqual(again.view().lastNotInstalled, { from: "0.6.1", to: "0.6.2", startedAt: 5_000, at: 5_000 });
    assert.equal(again.isBad("0.6.2"), false, "a silent failure does not mark the version bad (Retry stays possible)");
    // A later install that works clears the note.
    await again.beforeInstall("0.6.2");
    version = "0.6.2";
    assert.equal(await again.onStart(), "check");
    assert.equal(again.view().lastNotInstalled, undefined);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test("UpdateGuard: a failure the updater already told drops the pending install (no second note)", async () => {
  const dir = await mkdtemp(join(tmpdir(), "kesher-guard-"));
  try {
    const notes: string[] = [];
    const deps = {
      file: join(dir, "guard.json"),
      version: async () => "0.6.1",
      hubUp: () => false,
      probe: async () => ok,
      previous: async () => undefined,
      reinstall: async () => undefined,
      notify: (n: { title: string }) => void notes.push(n.title),
    };
    const g = new UpdateGuard(deps);
    await g.beforeInstall("0.6.2");
    await g.installFailedNow();
    assert.equal(g.view().lastNotInstalled?.to, "0.6.2");
    assert.equal(await new UpdateGuard(deps).onStart(), "none");
    assert.equal(notes.length, 0);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test("UpdateGuard: the desktop's note of a kept installer that did not install is told once", async () => {
  const dir = await mkdtemp(join(tmpdir(), "kesher-guard-"));
  try {
    const notes: string[] = [];
    const g = new UpdateGuard({
      file: join(dir, "guard.json"),
      version: async () => "0.6.1",
      hubUp: () => false,
      probe: async () => ok,
      previous: async () => undefined,
      reinstall: async () => undefined,
      notify: (n) => void notes.push(n.title),
    });
    const mark = join(dir, "install-started.json");
    await writeFile(mark, JSON.stringify({ from: "0.6.1", to: "0.6.2", at: 1 }));
    assert.equal(await g.onStart(), "not-installed");
    assert.equal(g.view().lastNotInstalled?.to, "0.6.2");
    assert.equal(notes.length, 1);
    assert.equal(await g.onStart(), "none");
    // A failure the updater already told removes the note.
    await writeFile(mark, JSON.stringify({ from: "0.6.1", to: "0.6.3", at: 2 }));
    await g.installFailedNow();
    assert.equal(await g.onStart(), "none");
    assert.equal(notes.length, 1);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});
