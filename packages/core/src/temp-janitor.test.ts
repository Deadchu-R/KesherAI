import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdir, mkdtemp, readdir, rm, symlink, utimes, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { holdTemp, isKesherTempName, isLegacyTestName, longPath, removeTree, sweepTemp } from "./temp-janitor.js";

test("isKesherTempName: KesherAI's own names only", () => {
  for (const n of ["kesher-shot-1.png", "kesher-yt-abc", "Kesher-Installer", "KesherAI-Setup-0.6.544.exe", "KesherAI Setup 0.6.12.exe", "KesherAI-Setup-0.6.544.exe.blockmap", "KesherAI-0.6.544.AppImage", "KesherAI-0.6.544-arm64.dmg"]) {
    assert.equal(isKesherTempName(n), true, n);
  }
  for (const n of ["", "kesher", "kesherfoo", "my-kesher-file", "KesherAI.exe", "KesherAI-notes.txt", "kesherai-x.tmp", "Setup-0.6.1.exe", "nsA1B2.tmp", "playwright_chromiumdev_profile-x", "__PSScriptPolicyTest_x.ps1", "chrome_drag1", "kesher-update-0123456789.json", "../kesher-x", "a/kesher-x"]) {
    assert.equal(isKesherTempName(n), false, n);
  }
});

test("sweepTemp: deletes only old KesherAI items, never others, never links, never fresh work", async () => {
  const dir = await mkdtemp(join(tmpdir(), "janitor-test-"));
  try {
    const now = Date.now();
    const old = new Date(now - 3 * 24 * 3600_000);
    const put = async (name: string, when: Date, isDir = false) => {
      const p = join(dir, name);
      if (isDir) await mkdir(p);
      else await writeFile(p, "12345");
      await utimes(p, when, when);
      return p;
    };
    await put("kesher-shot-old.png", old);
    await put("KesherAI-Setup-0.6.1.exe", old);
    const oldDir = await put("kesher-frames-old", old, true);
    await writeFile(join(oldDir, "f.jpg"), "x");
    await utimes(join(oldDir, "f.jpg"), old, old);
    await utimes(oldDir, old, old);
    // A folder whose own time is old, but something inside it changed now: in use.
    const busy = await put("kesher-runner-busy", old, true);
    await writeFile(join(busy, "plugin-runner.mjs"), "x");
    await utimes(busy, old, old);
    await put("kesher-shot-new.png", new Date(now));
    await put("other-app-cache.bin", old);
    await put("kesher-update-0123456789.json", old);
    const outside = await mkdtemp(join(tmpdir(), "janitor-outside-"));
    await writeFile(join(outside, "keep.txt"), "x");
    let linked = false;
    try {
      await symlink(outside, join(dir, "kesher-link"), "dir");
      linked = true;
    } catch {
      // Windows without the right to make links: the link case is skipped.
    }

    const r = await sweepTemp({ dir, now });
    assert.deepEqual(r.removed.sort(), ["KesherAI-Setup-0.6.1.exe", "kesher-frames-old", "kesher-shot-old.png"]);
    assert.equal(r.bytes, 11); // two 5-byte files and the 1 byte inside the folder
    const left = (await readdir(dir)).sort();
    assert.deepEqual(left, ["kesher-runner-busy", "kesher-shot-new.png", "kesher-update-0123456789.json", "other-app-cache.bin", ...(linked ? ["kesher-link"] : [])].sort());
    assert.deepEqual(await readdir(outside), ["keep.txt"]);
    await rm(outside, { recursive: true, force: true });
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test("sweepTemp: a missing temp folder is not an error", async () => {
  const r = await sweepTemp({ dir: join(tmpdir(), "janitor-missing-does-not-exist") });
  assert.deepEqual(r, { removed: [], bytes: 0, failed: [] });
});

const HOUR = 3600_000;

/** Makes a folder or file in `dir` with a given age. */
async function put(dir: string, name: string, ageMs: number, now: number, isDir = false): Promise<string> {
  const p = join(dir, name);
  if (isDir) await mkdir(p);
  else await writeFile(p, "1234");
  const at = new Date(now - ageMs);
  await utimes(p, at, at);
  return p;
}

test("sweepTemp: the age rule is 2 hours by default", async () => {
  const dir = await mkdtemp(join(tmpdir(), "janitor-age-"));
  try {
    const now = Date.now();
    await put(dir, "kesher-a-3h", 3 * HOUR, now);
    await put(dir, "kesher-b-1h", HOUR, now);
    const r = await sweepTemp({ dir, now });
    assert.deepEqual(r.removed, ["kesher-a-3h"]);
    assert.deepEqual(await readdir(dir), ["kesher-b-1h"]);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test("sweepTemp: a folder a running task holds is never deleted, and is deleted once released", async () => {
  const dir = await mkdtemp(join(tmpdir(), "janitor-held-"));
  try {
    const now = Date.now();
    const owned = await put(dir, "kesher-owned", 9 * HOUR, now, true);
    const release = holdTemp(owned);
    assert.deepEqual((await sweepTemp({ dir, now })).removed, []);
    release();
    assert.deepEqual((await sweepTemp({ dir, now })).removed, ["kesher-owned"]);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test("legacy test folders: worker-XXXXXX / main-XXXXXX with config.json go, a look-alike without it stays", async () => {
  assert.equal(isLegacyTestName("worker-AmIstX"), true);
  assert.equal(isLegacyTestName("worker-AmIstX.key"), true);
  for (const n of ["worker-AmIst", "worker-AmIstXY", "workers-AmIstX", "my-worker-AmIstX", "worker-"]) assert.equal(isLegacyTestName(n), false, n);
  const dir = await mkdtemp(join(tmpdir(), "janitor-legacy-"));
  try {
    const now = Date.now();
    const mine = await put(dir, "worker-AmIstX", 5 * HOUR, now, true);
    await writeFile(join(mine, "config.json"), "{}");
    await utimes(join(mine, "config.json"), new Date(now - 5 * HOUR), new Date(now - 5 * HOUR));
    await utimes(mine, new Date(now - 5 * HOUR), new Date(now - 5 * HOUR));
    await put(dir, "worker-AmIstX.key", 5 * HOUR, now);
    await put(dir, "main-Zz9Zz9", 5 * HOUR, now, true); // someone else's folder of that shape: no config.json
    await put(dir, "worker-orphn1.key", 5 * HOUR, now); // its folder is gone
    const r = await sweepTemp({ dir, now });
    // The .key file goes with its folder (the folder is deleted first, so the file's folder is gone when it is looked at).
    assert.deepEqual(r.removed.sort(), ["worker-AmIstX", "worker-AmIstX.key", "worker-orphn1.key"]);
    assert.deepEqual(await readdir(dir), ["main-Zz9Zz9"]);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test("longPath: the Windows extended-length form, other paths unchanged", () => {
  assert.equal(longPath("C:\\Users\\x\\AppData\\Local\\Temp\\kesher-a"), "\\\\?\\C:\\Users\\x\\AppData\\Local\\Temp\\kesher-a");
  assert.equal(longPath("C:/Temp/kesher-a"), "\\\\?\\C:\\Temp\\kesher-a");
  assert.equal(longPath("\\\\?\\C:\\Temp\\x"), "\\\\?\\C:\\Temp\\x");
  assert.equal(longPath("/tmp/kesher-a"), "/tmp/kesher-a");
});

test("removeTree: Windows deletes through the long path; a read-only refusal is retried once; a locked item throws", async () => {
  const seen: string[] = [];
  await removeTree("C:\\Temp\\kesher-x", { plat: "win32", rmFn: async (p) => void seen.push(p) });
  assert.deepEqual(seen, ["\\\\?\\C:\\Temp\\kesher-x"]);

  const dir = await mkdtemp(join(tmpdir(), "janitor-ro-"));
  try {
    const target = join(dir, "kesher-ro");
    await mkdir(target);
    let calls = 0;
    await removeTree(target, { plat: "linux", rmFn: async (p) => {
      if (++calls === 1) throw Object.assign(new Error("read-only"), { code: "EPERM" });
      await rm(p, { recursive: true, force: true });
    } });
    assert.equal(calls, 2);
    assert.deepEqual(await readdir(dir), []);
    await assert.rejects(removeTree(target, { plat: "linux", rmFn: async () => Promise.reject(Object.assign(new Error("locked"), { code: "EBUSY" })) }), /locked/);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test("sweepTemp: a locked item is skipped (reported failed), the others still go, the next sweep retries", async () => {
  const dir = await mkdtemp(join(tmpdir(), "janitor-lock-"));
  try {
    const now = Date.now();
    await put(dir, "kesher-locked", 5 * HOUR, now);
    await put(dir, "kesher-free", 5 * HOUR, now);
    let locked = true;
    const rmFn = async (p: string) => {
      if (locked && p.endsWith("kesher-locked")) throw Object.assign(new Error("in use"), { code: "EBUSY" });
      await rm(p, { recursive: true, force: true });
    };
    const first = await sweepTemp({ dir, now, rmFn });
    assert.deepEqual(first.removed, ["kesher-free"]);
    assert.deepEqual(first.failed, ["kesher-locked"]);
    locked = false;
    assert.deepEqual((await sweepTemp({ dir, now, rmFn })).removed, ["kesher-locked"]);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});
