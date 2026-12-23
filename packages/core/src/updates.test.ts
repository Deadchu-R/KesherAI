import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdir, mkdtemp, readdir, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { assertInstallSpace, installerPath, installerPathAny, installSpaceError, isServerTrouble, MIN_INSTALL_FREE } from "./updates.js";

test("installerPath: one KesherAI folder, older installers deleted, the name cannot leave it", async () => {
  const root = await mkdtemp(join(tmpdir(), "kesher-inst-test-"));
  try {
    const dir = join(root, "kesher-installer");
    await mkdir(dir, { recursive: true });
    await writeFile(join(dir, "KesherAI-Setup-0.6.1.exe"), "old");
    await writeFile(join(root, "someone-elses.exe"), "not ours");
    const file = await installerPath("../KesherAI-Setup-0.6.2.exe", root);
    assert.equal(file, join(dir, "KesherAI-Setup-0.6.2.exe"));
    assert.deepEqual(await readdir(dir), []);
    assert.deepEqual(await readdir(root), ["kesher-installer", "someone-elses.exe"].sort());
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("install guard: refuses below 5 GB free on any drive the update uses, with a clear message", async () => {
  assert.equal(installSpaceError(6 * 1024 ** 3), undefined);
  assert.equal(installSpaceError(MIN_INSTALL_FREE), undefined);
  assert.match(installSpaceError(1.5 * 1024 ** 3) ?? "", /1\.5 GB free, at least 5 GB/);
  assert.match(installSpaceError(0) ?? "", /אין מספיק מקום/);
  const sizes: Record<string, number> = { "C:\\Temp": 2 * 1024 ** 3, "D:\\App": 500 * 1024 ** 3 };
  await assert.rejects(assertInstallSpace(Object.keys(sizes), async (p) => sizes[p]!), /Not enough free space/);
  await assertInstallSpace(["D:\\App"], async (p) => sizes[p]!);
  // A drive that cannot be read does not block the update.
  await assertInstallSpace(["X:\\gone"], async () => Promise.reject(new Error("ENOENT")));
});

test("assertInstallSpace: with the janitor run first, 3 GB are enough; the janitor runs only when short", async () => {
  const GB = 1024 ** 3;
  let free = 4 * GB;
  let ran = 0;
  // Short of 5 GB: the janitor runs, frees 0.5 GB, and 4.5 GB is above the 3 GB that is then needed.
  await assertInstallSpace(["C:\\Temp"], async () => free, async () => (ran++, (free += 0.5 * GB)));
  assert.equal(ran, 1);
  // Enough room: no janitor.
  free = 6 * GB;
  await assertInstallSpace(["C:\\Temp"], async () => free, async () => void ran++);
  assert.equal(ran, 1);
  // Still under 3 GB after the janitor: refused, with the 3 GB in the message.
  free = 2 * GB;
  await assert.rejects(assertInstallSpace(["C:\\Temp"], async () => free, async () => undefined), /2\.0 GB free, at least 3 GB/);
  // Without a janitor the 5 GB rule stays; a janitor that throws does not hide the check.
  free = 4 * GB;
  await assert.rejects(assertInstallSpace(["C:\\Temp"], async () => free), /at least 5 GB/);
  await assertInstallSpace(["C:\\Temp"], async () => free, async () => Promise.reject(new Error("locked")));
});

test("installerPath on the data drive: older installers in the system temp and the data drive's temp are removed too", async () => {
  const base = await mkdtemp(join(tmpdir(), "kesher-inst-test-"));
  try {
    const sys = join(base, "sys-temp");
    const data = join(base, "E", "KesherAI-data");
    for (const d of [join(sys, "kesher-installer"), join(data, "tmp", "kesher-installer")]) {
      await mkdir(d, { recursive: true });
      await writeFile(join(d, "KesherAI-Setup-0.6.588.exe"), "old");
    }
    await writeFile(join(sys, "someone-elses.exe"), "not ours");
    const file = await installerPath("KesherAI-Setup-0.6.590.exe", join(data, "installers"), [sys, join(data, "tmp"), join(data, "installers")]);
    assert.equal(file, join(data, "installers", "kesher-installer", "KesherAI-Setup-0.6.590.exe"));
    assert.deepEqual(await readdir(join(sys, "kesher-installer")), []);
    assert.deepEqual(await readdir(join(data, "tmp", "kesher-installer")), []);
    assert.deepEqual(await readdir(sys), ["kesher-installer", "someone-elses.exe"]);
    // A folder that was never made is no error.
    await installerPath("x.exe", join(data, "installers"), [join(base, "missing")]);
  } finally {
    await rm(base, { recursive: true, force: true });
  }
});

test("installerPath never empties a linked installer folder: refused as the target, skipped elsewhere", async () => {
  const base = await mkdtemp(join(tmpdir(), "kesher-inst-test-"));
  try {
    const mine = join(base, "mine");
    await mkdir(mine);
    await writeFile(join(mine, "photo.jpg"), "not ours");
    const linked = join(base, "linked");
    await mkdir(linked);
    await symlink(mine, join(linked, "kesher-installer"), "junction");
    await assert.rejects(installerPath("KesherAI-Setup-0.6.2.exe", linked), /is a link/);
    await installerPath("KesherAI-Setup-0.6.2.exe", join(base, "temp"), [linked]);
    assert.deepEqual(await readdir(mine), ["photo.jpg"]);
  } finally {
    await rm(base, { recursive: true, force: true });
  }
});

test("isServerTrouble: only a 5xx answer of the server, not a version or a size starting with 5", () => {
  assert.equal(isServerTrouble("Part 2 failed: the server answered 503."), true);
  assert.equal(isServerTrouble("העדכון לא הותקן: KesherAI-Setup-0.6.589.exe / not in the folder"), false);
  assert.equal(isServerTrouble("The download is 512 bytes, not 130000000."), false);
  assert.equal(isServerTrouble("the server answered 404"), false);
});

test("installerPathAny: a folder that cannot be made falls back to the next one", async () => {
  const base = await mkdtemp(join(tmpdir(), "inst-any-"));
  try {
    await writeFile(join(base, "blocker"), "x"); // a file where a folder is needed: mkdir fails
    const file = await installerPathAny("a.exe", [{ root: join(base, "blocker", "sub") }, { root: join(base, "ok") }]);
    assert.equal(file, join(base, "ok", "kesher-installer", "a.exe"));
    await assert.rejects(installerPathAny("a.exe", [{ root: join(base, "blocker", "sub") }]));
  } finally {
    await rm(base, { recursive: true, force: true });
  }
});
