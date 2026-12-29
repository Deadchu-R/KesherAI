import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, readdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { claimGroup, type GroupClaim, type GroupLock, type LockProbe } from "./group-lock.js";

const computer = (pid: number, living: number[], alive?: () => void): LockProbe => ({
  pid,
  now: () => 10_000_000,
  booted: () => 1_000_000,
  alive: (p) => {
    alive?.();
    return living.includes(p);
  },
});

function won(claim: GroupClaim): GroupLock {
  assert.ok("lock" in claim, "held by another owner");
  return claim.lock;
}

async function inFolder(run: (file: string, dir: string) => Promise<void>): Promise<void> {
  const dir = await mkdtemp(join(tmpdir(), "kesher-group-lock-"));
  try {
    await run(join(dir, "task-inbox.json"), dir);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

test("one owner until it gives the group up or dies", () =>
  inFolder(async (file, dir) => {
    const app = won(claimGroup(file, "app", computer(11, [11, 22])));
    const kesherd = computer(22, [11, 22]);
    const refused = claimGroup(file, "kesherd", kesherd);
    assert.ok("heldBy" in refused && refused.heldBy.owner === "app" && refused.heldBy.pid === 11);
    assert.equal(app.beat(), true);
    app.release();
    const mine = won(claimGroup(file, "kesherd", kesherd));
    assert.equal(mine.tookOver, undefined);
    const next = won(claimGroup(file, "app", computer(33, [33])));
    assert.equal(next.tookOver?.pid, 22);
    assert.deepEqual([next.held(), mine.held(), mine.beat()], [true, false, false]);
    mine.release();
    assert.equal(next.held(), true);
    assert.equal((await readdir(dir)).length, 1);
    next.release();
  }));

test("a heartbeat from before the boot is stale, and so is this process's id under another claim", () =>
  inFolder(async (file) => {
    await writeFile(`${file}.engine.4`, '{"owner":"kesherd","pid":11,"at":1000,"token":"old"}');
    const lock = won(claimGroup(file, "app", computer(22, [11, 22])));
    assert.equal(lock.tookOver?.pid, 11);
    lock.release();
    // As group_lock.rs writes it, with this process's id and a token it does not hold.
    await writeFile(`${file}.engine.9`, '{"owner":"kesherd","pid":22,"at":9000000,"token":"k22-1-0"}');
    const again = won(claimGroup(file, "app", computer(22, [22])));
    assert.ok("heldBy" in claimGroup(file, "kesherd", computer(22, [22])));
    again.release();
  }));

test("a claim that another one overtakes is refused", () =>
  inFolder(async (file) => {
    await writeFile(`${file}.engine.1`, '{"owner":"app","pid":11,"at":9000000,"token":"dead"}');
    let other: GroupLock | undefined;
    const slow = computer(22, [22, 33], () => {
      other ??= won(claimGroup(file, "app", computer(33, [22, 33])));
    });
    const claim = claimGroup(file, "kesherd", slow);
    assert.ok("heldBy" in claim && claim.heldBy.pid === 33);
    assert.equal(other?.held(), true);
    other?.release();
  }));

test("what cannot be read counts as held", () =>
  inFolder(async (file) => {
    for (const bad of ["", "{", "null", '{"owner":"other","pid":1,"at":1,"token":"t"}', '{"owner":"app","pid":-1,"at":1,"token":"t"}']) {
      await writeFile(`${file}.engine.1`, bad);
      assert.throws(() => claimGroup(file, "app"), /cannot be read/, bad);
    }
    await writeFile(`${file}.engine.1`, '{"owner":"kesherd","pid":11,"at":9000000,"token":"k","free":true}');
    won(claimGroup(file, "app", computer(22, [11]))).release();
  }));

test("this computer: its own claim holds against a second one", () =>
  inFolder(async (file) => {
    const lock = won(claimGroup(file, "app"));
    assert.ok("heldBy" in claimGroup(file, "kesherd"));
    lock.release();
    won(claimGroup(file, "kesherd")).release();
  }));
