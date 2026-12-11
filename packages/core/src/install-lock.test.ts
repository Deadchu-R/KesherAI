import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtemp } from "node:fs/promises";
import { existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { acquireInstallLock, installLockHeld, installLockStale, pidAlive, releaseInstallLock, type LockNow } from "./install-lock.js";

const T0 = 1_000_000;
const base = (over: Partial<LockNow> = {}): LockNow => ({ now: T0 + 1000, running: "0.6.1", alive: () => true, lockMs: 600_000, graceMs: 120_000, ...over });
const rec = { pid: 4242, startedAt: T0, from: "0.6.1", to: "0.6.2" };

test("installLockStale: holds while the installer may run, frees on the new version, a gone process after the grace, or the full time", () => {
  assert.equal(installLockStale(undefined, base()), true, "no file");
  assert.equal(installLockStale(rec, base()), false, "fresh, owner alive");
  assert.equal(installLockStale(rec, base({ running: "0.6.2" })), true, "the new version runs");
  assert.equal(installLockStale(rec, base({ alive: () => false })), false, "owner gone but still within the grace: the installer may run");
  assert.equal(installLockStale(rec, base({ alive: () => false, now: T0 + 120_000 })), true, "owner gone and the grace over: the install failed");
  assert.equal(installLockStale(rec, base({ now: T0 + 600_000 })), true, "the full lock time is over");
  assert.equal(installLockStale({ ...rec, startedAt: "x" } as unknown as typeof rec, base()), true, "a broken file never blocks");
});

test("two processes: only one takes the lock; release frees it only for its owner", async () => {
  const file = join(await mkdtemp(join(tmpdir(), "kesher-lock-")), "install.lock");
  const mine = { pid: process.pid, startedAt: T0, from: "0.6.1", to: "0.6.2" };
  assert.equal(await acquireInstallLock(file, mine, base()), undefined, "the first takes it");
  const other = await acquireInstallLock(file, { ...mine, pid: 99999, startedAt: T0 + 5 }, base());
  assert.equal(other?.pid, process.pid, "the second is told who holds it");
  assert.equal((await installLockHeld(file, base()))?.to, "0.6.2");
  await releaseInstallLock(file, T0 + 5);
  assert.ok(existsSync(file), "a release with another start leaves the lock");
  await releaseInstallLock(file, T0);
  assert.equal(existsSync(file), false);
  assert.equal(await installLockHeld(file, base()), undefined);
});

test("a stale lock (the app back on the old version after the grace) is removed and taken again", async () => {
  const file = join(await mkdtemp(join(tmpdir(), "kesher-lock-")), "install.lock");
  await acquireInstallLock(file, rec, base());
  const later = base({ alive: () => false, now: T0 + 200_000 });
  assert.equal(await installLockHeld(file, later), undefined);
  assert.equal(existsSync(file), false, "the stale file is removed");
  assert.equal(await acquireInstallLock(file, { ...rec, startedAt: T0 + 200_000 }, later), undefined);
});

test("pidAlive: this process is alive", () => {
  assert.equal(pidAlive(process.pid), true);
});
