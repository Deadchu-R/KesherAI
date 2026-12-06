import assert from "node:assert/strict";
import { test } from "node:test";
import { SpawnStats, lowPriorityCategory, slowGitLine, spawnCategory } from "./spawn-stats.js";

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
  assert.equal(s.flush(), "[perf] spawns/min=4 top=git:show git:show=3 powershell=1");
  assert.equal(s.flush(), undefined);
});

test("background programs run at below-normal priority; the local model and the app do not", () => {
  for (const c of ["git", "git:worktree", "agy", "opencode", "pnpm", "powershell"]) assert.equal(lowPriorityCategory(c), true, c);
  for (const c of ["llama-server", "node", "electron", "ffmpeg", "other"]) assert.equal(lowPriorityCategory(c), false, c);
});

test("slowGitLine names git runs of 300 ms or more, and marks the ones that blocked the thread", () => {
  assert.equal(slowGitLine("git:status", 120, false), undefined);
  assert.equal(slowGitLine("git:worktree", 1234.4, false), "[perf] git op=worktree ms=1234");
  assert.equal(slowGitLine("git:rev-parse", 300, true), "[perf] git op=rev-parse ms=300 sync=1");
  assert.equal(slowGitLine("powershell", 5000, false), undefined);
});
