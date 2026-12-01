import assert from "node:assert/strict";
import { mkdir, mkdtemp, rm, stat, utimes, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { layoutFor } from "./data-drive.js";
import { findLeftovers, RETENTION, runRetention, sweepOldest, testFolderPid } from "./retention.js";
import { KesherConfigSchema } from "./config.js";

const H = 3600_000;
async function item(dir: string, name: string, bytes: number, ageMs: number, now: number) {
  await mkdir(dir, { recursive: true });
  const f = join(dir, name);
  await writeFile(f, "x".repeat(bytes));
  const t = new Date(now - ageMs);
  await utimes(f, t, t);
  return f;
}
const exists = (p: string) => stat(p).then(() => true, () => false);

test("the rules match the documented policy and the checkpoint defaults", () => {
  assert.equal(RETENTION.temp.maxAgeMs, 2 * H);
  assert.equal(RETENTION.downloads.maxAgeMs, 30 * 24 * H);
  assert.equal(RETENTION.logs.maxAgeMs, 14 * 24 * H);
  assert.equal(RETENTION.logs.maxBytes, 500 * 1024 ** 2);
  const cfg = KesherConfigSchema.parse({});
  assert.equal(cfg.checkpoints.retentionDays * 24 * H, RETENTION.checkpoints.maxAgeMs);
  assert.equal(cfg.checkpoints.maxGb * 1024 ** 3, RETENTION.checkpoints.maxBytes);
});

test("sweepOldest removes by age, then the oldest while over the size limit", async () => {
  const dir = await mkdtemp(join(tmpdir(), "kesher-test-ret-"));
  try {
    const now = Date.now();
    const old = await item(dir, "old", 10, 20 * H, now);
    const mid = await item(dir, "mid", 100, 3 * H, now);
    const fresh = await item(dir, "fresh", 100, 1 * H, now);
    const r = await sweepOldest(dir, { maxAgeMs: 10 * H, maxBytes: 150 }, { now });
    assert.deepEqual(r.removed.sort(), ["mid", "old"]);
    assert.equal(r.bytes, 110);
    assert.ok(!(await exists(old)) && !(await exists(mid)) && (await exists(fresh)));
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test("runRetention cleans logs, downloads and installers by their rules and reports bytes", async () => {
  const root = await mkdtemp(join(tmpdir(), "kesher-test-ret-"));
  try {
    const now = Date.now();
    const l = layoutFor(root, "E:", false);
    await item(l.logs, "old.log", 7, 15 * 24 * H, now);
    const keep = await item(l.logs, "new.log", 7, 1 * H, now);
    await item(l.downloads, "p.part", 5, 31 * 24 * H, now);
    await item(l.installers, "setup.exe", 3, 2 * 24 * H, now);
    const f = await runRetention(l, { kinds: ["logs", "downloads", "installers"], now });
    assert.deepEqual([f.logs, f.downloads, f.installers], [7, 5, 3]);
    assert.ok(await exists(keep));
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("a dead test run's kesher-test folder is removed at once; a live one is kept", async () => {
  const root = await mkdtemp(join(tmpdir(), "kesher-test-ret-"));
  try {
    const l = layoutFor(root, "E:", false);
    await item(join(l.tmp, "kesher-test-4242-aaa"), "f", 4, 0, Date.now());
    await item(join(l.tmp, "kesher-test-4343-bbb"), "f", 4, 0, Date.now());
    assert.equal(testFolderPid("kesher-test-4242-aaa"), 4242);
    assert.equal(testFolderPid("other"), undefined);
    await runRetention(l, { kinds: ["testTemp"], alive: (p) => p === 4343 });
    assert.ok(!(await exists(join(l.tmp, "kesher-test-4242-aaa"))));
    assert.ok(await exists(join(l.tmp, "kesher-test-4343-bbb")));
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("findLeftovers lists quiet items in the data temp and never deletes them", async () => {
  const root = await mkdtemp(join(tmpdir(), "kesher-test-ret-"));
  try {
    const now = Date.now();
    const l = layoutFor(root, "E:", false);
    const quiet = await item(l.tmp, "frames", 9, 30 * 60_000, now);
    await item(l.tmp, "busy", 9, 1000, now);
    const out = await findLeftovers(l, { now, isOwn: () => false });
    assert.deepEqual(out, [{ name: "frames", bytes: 9 }]);
    assert.ok(await exists(quiet));
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});
