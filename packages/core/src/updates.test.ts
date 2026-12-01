import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdir, mkdtemp, readdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { installerPath } from "./updates.js";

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
