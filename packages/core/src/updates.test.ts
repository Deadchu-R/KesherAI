import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdir, mkdtemp, readdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { assertInstallSpace, installerPath, installSpaceError, MIN_INSTALL_FREE } from "./updates.js";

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
