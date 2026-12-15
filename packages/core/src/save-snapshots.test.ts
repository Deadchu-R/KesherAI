import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, mkdir, readFile, rm, utimes, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { packBundle, retryDelay, SaveSnapshots, unpackBundle, type SnapshotCloud } from "./save-snapshots.js";

/** A cloud kept in memory; `online` switches it off and on. */
function fakeCloud() {
  const files = new Map<string, Buffer>();
  const c = {
    online: true,
    connected: true,
    files,
    async upload(path: string) {
      if (!c.online) throw new Error("fetch failed");
      const id = `f${files.size + 1}`;
      files.set(id, await readFile(path));
      return id;
    },
    async download(id: string) {
      return files.get(id)!;
    },
  };
  return c satisfies SnapshotCloud;
}

test("save snapshots: queued while offline, retried later, restored with hash and conflict checks", async () => {
  const dir = await mkdtemp(join(tmpdir(), "ksnap-"));
  try {
    const saves = join(dir, "saves");
    await mkdir(join(saves, "slot"), { recursive: true });
    await writeFile(join(saves, "slot", "a.sav"), "level 1");
    let now = Date.parse("2026-12-12T10:00:00Z");
    const cloud = fakeCloud();
    cloud.online = false;
    const snaps = new SaveSnapshots(join(dir, "store"), () => cloud, () => now);

    // A game exit: the snapshot is taken, the upload fails and stays queued with a wait.
    await snaps.setGames([{ name: "Quest", exe: "Quest.exe", folder: saves }]);
    const seen = new Set(["quest.exe"]);
    const [first] = await snaps.checkExits(new Set(), seen);
    assert.ok(first);
    await snaps.flush();
    let state = await snaps.list();
    assert.equal(state.queue.length, 1);
    assert.equal(state.queue[0]!.tries, 1);
    assert.equal(state.queue[0]!.nextAt, now + retryDelay(1));

    // Back online, after the wait: uploaded.
    cloud.online = true;
    now += retryDelay(1);
    assert.equal(await snaps.flush(), 1);
    state = await snaps.list();
    assert.equal(state.queue.length, 0);
    assert.ok(state.snapshots[0]!.driveId);

    // Unchanged content takes no new snapshot.
    assert.equal(await snaps.capture("Quest", saves), undefined);

    // The saves change after the snapshot: a restore warns first and writes nothing.
    now += 60_000;
    await writeFile(join(saves, "slot", "a.sav"), "level 2");
    await utimes(join(saves, "slot", "a.sav"), new Date(now), new Date(now));
    const warned = await snaps.restore(first.id);
    assert.equal(warned.restored, false);
    assert.equal(warned.conflicts[0]!.kind, "newer-local");
    assert.equal(await readFile(join(saves, "slot", "a.sav"), "utf8"), "level 2");

    // Forced: the current saves are snapshotted first, then the old ones come back.
    const done = await snaps.restore(first.id, { force: true });
    assert.equal(done.restored, true);
    assert.ok(done.backupId);
    assert.equal(await readFile(join(saves, "slot", "a.sav"), "utf8"), "level 1");

    // The local copy is damaged: the Drive copy is used after its hash is checked.
    await writeFile(join(dir, "store", "Quest", `${first.id}.ksnap`), "broken");
    await writeFile(join(saves, "slot", "a.sav"), "level 3");
    const fromDrive = await snaps.restore(first.id, { force: true });
    assert.equal(fromDrive.restored, true);
    assert.equal(await readFile(join(saves, "slot", "a.sav"), "utf8"), "level 1");
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test("save snapshots: a damaged file or an unsafe name is refused", () => {
  const data = Buffer.from("x");
  const good = packBundle({ game: "g", folder: "/s", createdAt: "t" }, [{ rel: "a", size: 1, sha256: "2d711642b726b04401627ca9fbac32f5c8530fb1903cc4db02258717921a4881", mtime: 0, data }]);
  assert.equal(unpackBundle(good).files[0]!.rel, "a");
  const bad = Buffer.from(good);
  bad[bad.length - 1] = 0x79;
  assert.throws(() => unpackBundle(bad), /hash/);
  const unsafe = packBundle({ game: "g", folder: "/s", createdAt: "t" }, [{ rel: "../a", size: 1, sha256: "x", mtime: 0, data }]);
  assert.throws(() => unpackBundle(unsafe), /not safe/);
});
