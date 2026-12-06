import { test } from "node:test";
import assert from "node:assert/strict";
import { installerFor } from "./updates.js";

/** The file names electron-builder makes by default for a release, as the Reinstall button sees them. */
const RELEASE = [
  "KesherAI Setup 0.6.574.exe",
  "KesherAI Setup 0.6.574.exe.blockmap",
  "KesherAI-0.6.574-arm64.dmg",
  "KesherAI-0.6.574.dmg",
  "KesherAI-0.6.574.AppImage",
  "KesherAI-0.6.574.deb",
  "latest.yml",
];

test("reinstall picks the right installer on every platform", () => {
  assert.equal(installerFor(RELEASE, "win32", "x64"), "KesherAI Setup 0.6.574.exe");
  assert.equal(installerFor(RELEASE, "win32", "arm64"), "KesherAI Setup 0.6.574.exe");
  assert.equal(installerFor(RELEASE, "darwin", "arm64"), "KesherAI-0.6.574-arm64.dmg");
  assert.equal(installerFor(RELEASE, "linux", "x64", true), "KesherAI-0.6.574.AppImage");
  assert.equal(installerFor(RELEASE, "linux", "x64", false), "KesherAI-0.6.574.deb");
});

test("an Intel Mac never gets the Apple-silicon image, whatever the order", () => {
  assert.equal(installerFor(RELEASE, "darwin", "x64"), "KesherAI-0.6.574.dmg");
  assert.equal(installerFor([...RELEASE].reverse(), "darwin", "x64"), "KesherAI-0.6.574.dmg");
  // Only an arm64 image exists: better than nothing (it is shown as the one found).
  assert.equal(installerFor(["KesherAI-0.6.574-arm64.dmg"], "darwin", "x64"), "KesherAI-0.6.574-arm64.dmg");
});

test("no installer in the release gives nothing, not a wrong file", () => {
  assert.equal(installerFor(["latest.yml", "KesherAI Setup 0.6.574.exe.blockmap"], "win32", "x64"), undefined);
  assert.equal(installerFor(["latest.yml"], "darwin", "arm64"), undefined);
  assert.equal(installerFor(["latest.yml"], "linux", "x64", false), undefined);
});
