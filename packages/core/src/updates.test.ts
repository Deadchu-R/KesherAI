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
