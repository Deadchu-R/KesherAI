import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { resolveLogFile } from "./log-open.js";

/** A home folder with a game project, a source file, a key file and a file outside the home. */
function setup() {
  const base = mkdtempSync(join(tmpdir(), "kesher-logopen-"));
  const home = join(base, "home");
  const outside = join(base, "outside");
  const project = join(home, "Game");
  mkdirSync(join(project, "Assets", "Scripts"), { recursive: true });
  mkdirSync(outside, { recursive: true });
  writeFileSync(join(project, "Assets", "Scripts", "Player.cs"), "class Player {}\n");
  writeFileSync(join(project, "Assets", "secret.cs"), "x\n");
  writeFileSync(join(outside, "Other.cs"), "x\n");
  return { base, home, project, outside };
}

test("resolveLogFile: a relative path is found under a project, an absolute one inside home", async () => {
  const t = setup();
  try {
    const rel = await resolveLogFile("Assets/Scripts/Player.cs", [t.project], t.home);
    assert.ok(rel.endsWith(join("Assets", "Scripts", "Player.cs")));
    assert.equal(await resolveLogFile(join(t.project, "Assets", "Scripts", "Player.cs"), [], t.home), rel);
    // Backslashes from a Windows log work on any system.
    assert.equal(await resolveLogFile("Assets\\Scripts\\Player.cs", [t.project], t.home), rel);
  } finally {
    rmSync(t.base, { recursive: true, force: true });
  }
});

test("resolveLogFile: refuses what is outside home and projects, '..', switches, key-like names and folders", async () => {
  const t = setup();
  try {
    await assert.rejects(resolveLogFile(join(t.outside, "Other.cs"), [], t.home), /not on this computer/);
    await assert.rejects(resolveLogFile("../outside/Other.cs", [t.project], t.home), /No such file/);
    await assert.rejects(resolveLogFile("--help", [t.project], t.home), /No such file/);
    await assert.rejects(resolveLogFile("", [t.project], t.home), /No such file/);
    await assert.rejects(resolveLogFile("Assets/secret.cs", [t.project], t.home), /key or password/);
    await assert.rejects(resolveLogFile("Assets/Scripts", [t.project], t.home), /not on this computer/);
    await assert.rejects(resolveLogFile("Assets/Missing.cs", [t.project], t.home), /not on this computer/);
  } finally {
    rmSync(t.base, { recursive: true, force: true });
  }
});
