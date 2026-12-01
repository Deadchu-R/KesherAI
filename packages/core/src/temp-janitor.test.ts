import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdir, mkdtemp, readdir, rm, symlink, utimes, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { isKesherTempName, sweepTemp } from "./temp-janitor.js";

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
    assert.equal(r.bytes, 10);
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
