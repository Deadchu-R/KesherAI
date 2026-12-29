import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { resolveInWorkspace } from "./workspace.js";

test("a project path never leads to another computer, directly or through a link", async (t) => {
  const root = await mkdtemp(join(tmpdir(), "kesher-net-path-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  await writeFile(join(root, "a.ts"), "x");
  // Doubled slash: a network path on Windows; on Linux it reaches the same file, which shows it was followed.
  await symlink(`/${join(root, "a.ts")}`, join(root, "far.ts"));
  await symlink("a.ts", join(root, "near.ts"));
  await assert.rejects(resolveInWorkspace(root, "far.ts"), /another computer/);
  await assert.rejects(resolveInWorkspace(root, "//host.invalid/share/a.ts"), /another computer/);
  await assert.rejects(resolveInWorkspace(root, "\\\\host.invalid\\share\\a.ts"), /another computer/);
  assert.match(await resolveInWorkspace(root, "near.ts"), /near\.ts$/);
  assert.match(await resolveInWorkspace(root, "a.ts"), /a\.ts$/);
});
