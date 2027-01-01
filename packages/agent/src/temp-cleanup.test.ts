import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, renameSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { setTimeout as wait } from "node:timers/promises";
import { isOwnTempCleanup } from "./temp-cleanup.js";
import { dangerReason } from "./permissions.js";

/** A run folder with things that were there before the run, then things the run made. */
async function fixture() {
  const root = mkdtempSync(join(tmpdir(), "cleanup-"));
  const ws = join(root, "wt");
  for (const d of [join(ws, "src"), join(ws, "old-tmp"), join(ws, "data"), join(root, "out")]) mkdirSync(d, { recursive: true });
  writeFileSync(join(ws, "data", "keep.txt"), "keep");
  await wait(30);
  const since = Date.now();
  await wait(30);
  for (const d of [".kesher-tmp/sub", "src/tmp", "build", "moved-tmp", "linked-tmp", "my tmp"]) mkdirSync(join(ws, d), { recursive: true });
  writeFileSync(join(ws, ".kesher-tmp", "sub", "a.txt"), "a");
  renameSync(join(ws, "data"), join(ws, "moved-tmp", "data"));
  symlinkSync(join(root, "out"), join(ws, "linked-tmp", "out"), "junction");
  symlinkSync(join(root, "out"), join(ws, "tmp-link"), "junction");
  return { root, ws, since };
}

test("a run may remove, alone, a temporary folder it made (cmd and sh forms)", async () => {
  const { root, ws, since } = await fixture();
  try {
    for (const c of ["rmdir /S /Q .kesher-tmp", "rmdir /s /q .kesher-tmp 2>nul", "RD /Q /S .kesher-tmp >nul 2>&1", "rmdir /S /Q .\\.kesher-tmp\\", "rmdir /S /Q src\\tmp", 'rmdir /S /Q "my tmp"', 'rmdir /s /q "src/tmp"']) {
      assert.equal(isOwnTempCleanup(c, ws, since, "win32"), true, c);
    }
    for (const c of ["rm -rf .kesher-tmp", "rm -r ./src/tmp 2>/dev/null", "rm -fr 'my tmp'"]) {
      assert.equal(isOwnTempCleanup(c, ws, since, "linux"), true, c);
    }
    // A full path, in the form of the computer the test runs on.
    const full = join(ws, ".kesher-tmp");
    assert.equal(isOwnTempCleanup(process.platform === "win32" ? `rmdir /s /q "${full}"` : `rm -rf "${full}"`, ws, since), true, full);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("every other delete is left to the ordinary rules", async () => {
  const { root, ws, since } = await fixture();
  try {
    const windows = [
      "git status --short & rmdir /S /Q .kesher-tmp 2>nul & git status --short", "rmdir /S /Q .kesher-tmp && echo ok", "rmdir /S /Q .kesher-tmp\ndir",
      "cmd /c rmdir /S /Q .kesher-tmp", "rmdir /S /Q .kesher-tmp > log.txt", "rmdir /S /Q .kesher-tmp src", "rmdir /S /Q .kesher-tmp,src", "rmdir /S /Q src/tmp",
      "rmdir /S /Q old-tmp", "rmdir /S /Q build", "rmdir /S /Q moved-tmp", "rmdir /S /Q linked-tmp", "rmdir /S /Q tmp-link", "rmdir /S /Q missing-tmp",
      "rmdir /S /Q ..\\out", "rmdir /S /Q src\\..\\.kesher-tmp", "rmdir /S /Q C:\\Windows\\Temp", "rmdir /S /Q \\tmp", "rmdir /S /Q C:tmp", "rmdir /S /Q .kesher-tmp.",
      "rmdir /S /Q *tmp", "rmdir /S /Q %TEMP%", "rmdir /S /Q .kesher^-tmp", "rmdir /S /Q '.kesher-tmp'", "rmdir .kesher-tmp", "del /S /Q .kesher-tmp",
      "Remove-Item -Recurse -Force .kesher-tmp",
    ];
    for (const c of windows) assert.equal(isOwnTempCleanup(c, ws, since, "win32"), false, c);
    const other = ["rm -rf .kesher-tmp; ls", "rm -rf $TMPDIR", "rm -rf .kesher*", "rm -rf .\\.kesher-tmp", "rm -rf old-tmp", "rm -rf .", "rm -rf ../out", `rm -rf ${join(root, "out")}`, "sudo rm -rf .kesher-tmp", "rm -f .kesher-tmp"];
    for (const c of other) assert.equal(isOwnTempCleanup(c, ws, since, "linux"), false, c);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("a folder tree delete is flagged whichever switch comes first", () => {
  for (const command of ["rmdir /s /q build", "rmdir /q /s build", "rd /Q/S build", 'cmd /c "rd /q /s build"']) {
    assert.equal(dangerReason(command), "deletes a folder tree", command);
  }
  assert.equal(dangerReason("rmdir /q build"), undefined);
});
