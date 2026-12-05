import assert from "node:assert/strict";
import { test } from "node:test";
import { SpawnStats, spawnCategory } from "./spawn-stats.js";

test("spawnCategory names git commands, PowerShell and other programs", () => {
  assert.equal(spawnCategory("git", ["-c", "core.quotepath=false", "show", "abc"]), "git:show");
  assert.equal(spawnCategory("C:\\Program Files\\Git\\cmd\\git.exe", ["cat-file", "-s", "x"]), "git:cat-file");
  assert.equal(spawnCategory("git add -- a.md"), "git:add");
  assert.equal(spawnCategory("powershell.exe", ["-NoProfile"]), "powershell");
  assert.equal(spawnCategory("pwsh"), "powershell");
  assert.equal(spawnCategory("/usr/bin/pnpm.cmd", ["install"]), "pnpm");
  assert.equal(spawnCategory(""), "other");
});

test("SpawnStats lists the biggest first and resets after a flush", () => {
  const s = new SpawnStats();
  assert.equal(s.flush(), undefined);
  for (let i = 0; i < 3; i++) s.note("git:show");
  s.note("powershell");
  assert.equal(s.flush(), "[perf] spawns/min=4 git:show=3 powershell=1");
  assert.equal(s.flush(), undefined);
});
