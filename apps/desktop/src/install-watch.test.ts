import assert from "node:assert/strict";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { INSTALL_MARK, installerVersion, markInstallStarted, startInstallWatch } from "./install-watch.js";

test("installerVersion: from the file name, else the fallback", () => {
  assert.equal(installerVersion(join("x", "KesherAI-Setup-0.6.12.exe"), "0.6.1"), "0.6.12");
  assert.equal(installerVersion("setup.exe", "0.6.1"), "0.6.1");
  assert.equal(installerVersion("setup.exe"), undefined);
});

test("markInstallStarted writes the note; nothing without a version", async () => {
  const root = await mkdtemp(join(tmpdir(), "kesher-watch-"));
  try {
    assert.equal(markInstallStarted(root, "0.6.1", undefined), false);
    assert.equal(markInstallStarted(root, "0.6.1", "0.6.2", 5), true);
    assert.deepEqual(JSON.parse(await readFile(join(root, INSTALL_MARK), "utf8")), { from: "0.6.1", to: "0.6.2", at: 5 });
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("startInstallWatch runs a copy of the script from the data folder", async () => {
  const root = await mkdtemp(join(tmpdir(), "kesher-watch-"));
  const resources = await mkdtemp(join(tmpdir(), "kesher-res-"));
  try {
    const ran: string[][] = [];
    const spawn = (command: string, args: string[]) => void ran.push([command, ...args]);
    assert.equal(startInstallWatch({ root, resources, he: false, spawn }), false);
    await writeFile(join(resources, "kesher-install-watch.vbs"), "x");
    assert.equal(startInstallWatch({ root, resources, he: false, spawn }), true);
    assert.equal(ran[0]![0], "wscript.exe");
    assert.equal(ran[0]![1], join(root, "kesher-install-watch.vbs"));
    assert.equal(ran[0]![2], join(root, INSTALL_MARK));
  } finally {
    await rm(root, { recursive: true, force: true });
    await rm(resources, { recursive: true, force: true });
  }
});
