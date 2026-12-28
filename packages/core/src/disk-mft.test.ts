import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdir, mkdtemp, readFile, rm, symlink, writeFile } from "node:fs/promises";
import { existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createHash } from "node:crypto";
import { buildIndexFast, buildIndexMft, defaultPinnedScanner, verifyPinnedScanner, driveLetterOf, elevateWithPowerShell, findDiskScanner, isDiskIndex, mftFiles, readGrowth, readLiveIndex, stopWatch, unsafeOutputReason, type Elevate } from "./disk-mft.js";
import type { DiskIndex } from "./disk-index.js";

/** A pinned copy that passed its check (the check itself is tested at the end). */
const trusted = async () => true;

/** What the helper writes for a tiny drive. */
const helperIndex = (at = "2026-12-05T10:00:00.000Z"): DiskIndex => ({ at, ms: 1200, root: "C:\\", engine: "mft", entries: 3, partial: false, tree: { n: "C:\\", b: 300, c: 2, o: { b: 300, c: 2 } } });

/** A fake "elevated start" that writes what the helper would, from its own arguments. */
const fakeHelper = (write: (out: string) => Promise<void>): { elevate: Elevate; calls: string[][] } => {
  const calls: string[][] = [];
  return {
    calls,
    elevate: async (_exe, args) => {
      calls.push(args);
      void write(args[args.indexOf("--out") + 1]!);
    },
  };
};

test("disk-mft: the helper is looked for on Windows only, next to the app first", () => {
  assert.equal(findDiskScanner("linux", "/res", () => true), undefined);
  assert.equal(findDiskScanner("darwin", "/res", () => true), undefined);
  assert.equal(findDiskScanner("win32", "/res", (p) => p.replaceAll("\\", "/").startsWith("/res")), join("/res", "disk-scan", "kesher-disk-scan.exe"));
  assert.equal(findDiskScanner("win32", "/res", () => false), undefined, "no helper packed: the walker is used");
});

test("disk-mft: only plain drive letters are scanned by the helper", () => {
  assert.equal(driveLetterOf("C:\\"), "C");
  assert.equal(driveLetterOf("d:"), "D");
  assert.equal(driveLetterOf("E:/"), "E");
  for (const r of ["C:\\Users", "\\\\server\\share\\", "/", "/mnt/c", ""]) assert.equal(driveLetterOf(r), undefined, r);
});

test("disk-mft: the helper's index is used when it arrives and has the right shape", async () => {
  const dir = await mkdtemp(join(tmpdir(), "kesher-mft-"));
  try {
    const h = fakeHelper((out) => writeFile(out, JSON.stringify(helperIndex())));
    const idx = await buildIndexFast("C:\\", { mft: { binary: "x.exe", verify: trusted, dir, watchMinutes: 30, elevate: h.elevate, pollMs: 5, stopWaitMs: 0 } });
    assert.equal(idx.engine, "mft");
    assert.equal(idx.tree.b, 300);
    assert.deepEqual(h.calls[0], ["index", "--root", "C:", "--out", mftFiles(dir, "C").out, "--watch-minutes", "30"]);
    // A second scan first asks the running watch to stop.
    const h2 = fakeHelper(async (out) => {
      assert.ok(!existsSync(out), "the old index is cleared before the new scan");
      await writeFile(out, JSON.stringify(helperIndex("2026-12-05T11:00:00.000Z")));
    });
    let stopSeen = false;
    const elevate: Elevate = async (exe, args) => {
      stopSeen = !existsSync(mftFiles(dir, "C").stop); // the stop file is gone again by the time the new helper starts
      return h2.elevate(exe, args);
    };
    const again = await buildIndexMft("C:\\", { binary: "x.exe", verify: trusted, dir, elevate, pollMs: 5, stopWaitMs: 0 });
    assert.equal(again?.at, "2026-12-05T11:00:00.000Z");
    assert.ok(stopSeen);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test("disk-mft: every failure falls back to the walker cleanly", async () => {
  const dir = await mkdtemp(join(tmpdir(), "kesher-mft-"));
  try {
    // Q: (not C:) so the fallback walk on a Windows CI machine is of a drive that is normally absent, not the system drive.
    const walkerOnly = async (mft: Parameters<typeof buildIndexFast>[1]["mft"], root = "Q:\\") => {
      const idx = await buildIndexFast(root, { mft, maxMs: 2000 });
      assert.equal(idx.engine, "walker");
      return idx;
    };
    const base = { binary: "x.exe", verify: trusted, dir, pollMs: 5, stopWaitMs: 0 };
    // The prompt was declined.
    await walkerOnly({ ...base, elevate: () => Promise.reject(new Error("The operation was canceled by the user.")) });
    // Not NTFS: the helper wrote why.
    await walkerOnly({ ...base, elevate: fakeHelper((out) => writeFile(out.replace(/\.json$/, ".error.json"), '{"code":"not-ntfs"}')).elevate });
    // Garbage instead of an index, and nothing at all: both end at the wait limit.
    await walkerOnly({ ...base, maxWaitMs: 50, elevate: fakeHelper((out) => writeFile(out, '{"tree":"no"}')).elevate });
    await walkerOnly({ ...base, maxWaitMs: 50, elevate: async () => undefined });
    // A folder, not a drive: the helper is not even started.
    let started = false;
    const folder = await mkdtemp(join(tmpdir(), "kesher-mft-walk-"));
    await writeFile(join(folder, "a.bin"), Buffer.alloc(10));
    const idx = await walkerOnly({ ...base, elevate: async () => void (started = true) }, folder);
    assert.equal(idx.tree.b, 10);
    assert.equal(started, false);
    await rm(folder, { recursive: true, force: true });
    // No helper on this PC: no `mft` options at all.
    await walkerOnly(undefined);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test("disk-mft: live index, growth and stop files", async () => {
  const dir = await mkdtemp(join(tmpdir(), "kesher-mft-"));
  try {
    const f = mftFiles(dir, "C");
    assert.equal(await readLiveIndex(dir, "C", ""), undefined);
    await writeFile(f.out, JSON.stringify(helperIndex("2026-12-05T10:05:00.000Z")));
    assert.equal((await readLiveIndex(dir, "C", "2026-12-05T10:00:00.000Z"))?.at, "2026-12-05T10:05:00.000Z", "newer: picked up");
    assert.equal(await readLiveIndex(dir, "C", "2026-12-05T10:05:00.000Z"), undefined, "same: kept");
    await writeFile(f.growth, JSON.stringify({ since: "a", at: "b", items: [{ path: "C:\\x.log", grew: 5, bytes: 9 }, { path: 3 }, null] }));
    assert.deepEqual(await readGrowth(dir, "C"), { since: "a", at: "b", items: [{ path: "C:\\x.log", grew: 5, bytes: 9 }] });
    await writeFile(f.growth, "not json");
    assert.equal(await readGrowth(dir, "C"), undefined);
    await stopWatch(dir, "C");
    assert.equal(await readFile(f.stop, "utf8"), "");
    assert.equal(isDiskIndex({ ...helperIndex(), engine: "other" }), false);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test("disk-mft: arguments that could break out of their quotes are refused before any prompt", async () => {
  await assert.rejects(elevateWithPowerShell("x.exe", ["--out", 'C:\\a" & calc & ".json']), /unsafe/);
  await assert.rejects(elevateWithPowerShell("x.exe", ["--root", "C:\\"]), /unsafe/);
});

/** A fake `lstat` answer. */
const kind = (k: "link" | "dir" | "file") => ({ isSymbolicLink: () => k === "link", isDirectory: () => k === "dir", isFile: () => k === "file" });

test("disk-mft: the helper's folder and files must not be links (it writes with the highest rights)", async () => {
  const seen: Record<string, ReturnType<typeof kind> | undefined> = { d: kind("dir"), "d/out": kind("file") };
  const stat = (p: string) => (p in seen ? Promise.resolve(seen[p]!) : Promise.reject(Object.assign(new Error("x"), { code: "ENOENT" })));
  assert.equal(await unsafeOutputReason("d", ["d/out", "d/missing"], stat), undefined);
  seen["d/out"] = kind("link");
  assert.match((await unsafeOutputReason("d", ["d/out"], stat))!, /plain file/);
  seen["d/out"] = kind("dir");
  assert.match((await unsafeOutputReason("d", ["d/out"], stat))!, /plain file/);
  seen.d = kind("link");
  assert.match((await unsafeOutputReason("d", [], stat))!, /plain folder/);
  delete seen.d;
  assert.match((await unsafeOutputReason("d", [], stat))!, /plain folder/);
  assert.match((await unsafeOutputReason("d", [], () => Promise.reject(Object.assign(new Error("x"), { code: "EACCES" }))))!, /could not be checked/);
});

test("disk-mft: a link planted in place of the output means no elevated start", async () => {
  const base = await mkdtemp(join(tmpdir(), "kesher-mft-link-"));
  try {
    const real = join(base, "real");
    await mkdir(real);
    const dir = join(base, "data");
    try {
      await symlink(real, dir, "dir");
    } catch {
      return; // no permission to make links here (some Windows set-ups): the fake-stat test above covers the logic
    }
    let started = false;
    const idx = await buildIndexMft("C:\\", { binary: "x.exe", verify: trusted, dir, pollMs: 5, stopWaitMs: 0, elevate: async () => void (started = true) });
    assert.equal(idx, undefined);
    assert.equal(started, false);
  } finally {
    await rm(base, { recursive: true, force: true });
  }
});

test("disk-mft: the pinned copy is the one started, and only when its SHA-256 matches the installer's record", async () => {
  const dir = await mkdtemp(join(tmpdir(), "kesher-pin-"));
  const out = await mkdtemp(join(tmpdir(), "kesher-mft-"));
  try {
    const pin = { exe: join(dir, "kesher-disk-scan.exe"), hashFile: join(dir, "kesher-disk-scan.sha256") };
    await writeFile(pin.exe, "fake helper");
    await writeFile(pin.hashFile, `${createHash("sha256").update("fake helper").digest("hex")}\n`);
    assert.equal(await verifyPinnedScanner(pin), true);
    let started: string | undefined;
    const h = fakeHelper((o) => writeFile(o, JSON.stringify(helperIndex())));
    const elevate: Elevate = async (exe, args) => {
      started = exe;
      return h.elevate(exe, args);
    };
    const run = () => buildIndexMft("C:\\", { binary: "packed.exe", dir: out, pin, elevate, pollMs: 5, stopWaitMs: 0 });
    assert.equal((await run())?.engine, "mft");
    assert.equal(started, pin.exe, "the pinned copy runs, not the packed one");
    // Swapped after the install: refused, nothing elevated.
    started = undefined;
    await writeFile(pin.exe, "swapped helper");
    assert.equal(await verifyPinnedScanner(pin), false);
    assert.equal(await run(), undefined);
    // Missing copy, malformed record, missing record.
    await rm(pin.exe);
    assert.equal(await run(), undefined);
    await writeFile(pin.exe, "fake helper");
    await writeFile(pin.hashFile, "not a hash");
    assert.equal(await verifyPinnedScanner(pin), false);
    await rm(pin.hashFile);
    assert.equal(await run(), undefined);
    assert.equal(started, undefined, "no elevated start was made");
  } finally {
    await rm(dir, { recursive: true, force: true });
    await rm(out, { recursive: true, force: true });
  }
  assert.match(defaultPinnedScanner({ ProgramFiles: "D:\\PF" }).exe, /^D:\\PF\\KesherAI\\disk-scan\\kesher-disk-scan\.exe$/);
});
