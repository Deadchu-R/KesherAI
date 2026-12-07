import { test } from "node:test";
import assert from "node:assert/strict";
import { join, resolve, sep } from "node:path";
import { RequestLogGate, isUpdaterInstaller } from "./host-guards.js";

test("a path is logged once per window and the remembered paths stay capped", () => {
  const g = new RequestLogGate(1000, 3);
  assert.equal(g.shouldLog("/a", 0), true);
  assert.equal(g.shouldLog("/a", 500), false);
  assert.equal(g.shouldLog("/a", 1500), true);
  for (let i = 0; i < 50; i++) g.shouldLog(`/x/${i}`, 2000 + i);
  assert.ok(g.size <= 3);
});

test("only a file inside the installer folder may be run as an update", () => {
  const data = resolve("/data/kesher");
  assert.equal(isUpdaterInstaller(join(data, "kesher-installer", "Setup.exe"), data), true);
  assert.equal(isUpdaterInstaller(join(data, "kesher-installer", "..", "config.json"), data), false);
  assert.equal(isUpdaterInstaller(resolve("/tmp/evil.exe"), data), false);
  assert.equal(isUpdaterInstaller(join(data, "kesher-installer"), data), false);
  assert.equal(isUpdaterInstaller("relative/Setup.exe", data), false);
  assert.equal(isUpdaterInstaller("E:\\KesherAI-data\\installers\\kesher-installer\\Setup.exe".replace(/\\/g, sep), data), process.platform === "win32");
  assert.equal(isUpdaterInstaller(resolve("/x/KesherAI-data/installers/kesher-installer/Setup.exe"), data), true);
  assert.equal(isUpdaterInstaller(resolve("/x/KesherAI-data/installers/kesher-installer/../../config.json"), data), false);
  assert.equal(isUpdaterInstaller(undefined, data), false);
});
