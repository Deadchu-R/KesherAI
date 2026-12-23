import test from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, readdir, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { tidyCheckpointsIfDue, startCheckpointTidy, TIDY_TICK_MS } from "./checkpoint-tidy.js";
import { Checkpoints, storeIdFor } from "./checkpoints.js";
import { clearDriveStop, GENTLE, removeTree } from "./remove-folder.js";

const DAY = 24 * 3600_000;

test("checkpoint cleanup: daily across restarts, not while paused or with drive trouble", async (t) => {
  const dir = await mkdtemp(join(tmpdir(), "kesher-tidy-"));
  let now = 100 * DAY;
  const settings = { paused: true, worktreeCleanup: true };
  const repacks: boolean[] = [];
  // A new object each time, as after a restart: only the stamp file remembers.
  const look = () => tidyCheckpointsIfDue({ stamp: join(dir, "stamp"), settings: () => settings, now: () => now, cleanup: async (repack) => void repacks.push(repack()) });
  assert.equal(await look(), false, "paused");
  settings.paused = false;

  const unlink = GENTLE.unlink;
  t.after(() => {
    GENTLE.unlink = unlink;
    clearDriveStop();
  });
  await writeFile(join(dir, "f"), "x");
  GENTLE.unlink = () => Promise.reject(Object.assign(new Error("io"), { code: "EIO" }));
  await removeTree(join(dir, "f"));
  assert.equal(await look(), false, "drive trouble");
  clearDriveStop();

  assert.equal(await look(), true);
  now += DAY - 1;
  assert.equal(await look(), false, "ran less than a day ago");
  now += 1;
  settings.worktreeCleanup = false;
  assert.equal(await look(), true);
  assert.deepEqual(repacks, [true, false]);
});

test("checkpoint cleanup: nothing runs right after a start", (t) => {
  t.mock.timers.enable({ apis: ["setInterval"] });
  let looks = 0;
  startCheckpointTidy({ stamp: join(tmpdir(), "kesher-tidy-unused"), settings: () => (looks++, { paused: true }), cleanup: async () => assert.fail("paused") });
  t.mock.timers.tick(TIDY_TICK_MS - 1);
  assert.equal(looks, 0);
  t.mock.timers.tick(1);
  assert.equal(looks, 1);
});

test("checkpoint cleanup without repack: old checkpoints go, the store is not packed and the size cap waits", async (t) => {
  let now = Date.now() - 10 * DAY;
  const dir = await mkdtemp(join(tmpdir(), "kesher-tidy-cp-"));
  const cps = new Checkpoints(dir, { now: () => now, maxBytes: () => 1, minFreeBytes: 0, minGapMs: 0, compactEvery: 100 });
  if (!(await cps.hasGit())) return t.skip("git is not installed");
  const ws = await mkdtemp(join(tmpdir(), "kesher-tidy-ws-"));
  for (const [text, days] of [["old", 8], ["mid", 1], ["new", 1]] as const) {
    await writeFile(join(ws, "a.txt"), text);
    await cps.snapshot("c", ws, text);
    now += days * DAY;
  }
  const packs = () => readdir(join(dir, "shared", `${storeIdFor(ws)}.git`, "objects", "pack")).catch(() => [] as string[]);
  await cps.cleanup(undefined, () => false);
  assert.deepEqual((await cps.list("c")).map((c) => c.label), ["mid", "new"], "retention only, no size cap");
  assert.deepEqual(await packs(), []);
});
