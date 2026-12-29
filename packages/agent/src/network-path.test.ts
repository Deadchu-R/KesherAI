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
  // Windows: a real network target (a name that never resolves). Elsewhere a doubled slash reaches the same local
  // file, which shows it was followed. "file": otherwise Windows looks at the target to choose the link's kind.
  await symlink(process.platform === "win32" ? "\\\\host.invalid\\share\\a.ts" : `/${join(root, "a.ts")}`, join(root, "far.ts"), "file");
  await symlink("a.ts", join(root, "near.ts"));
  await assert.rejects(resolveInWorkspace(root, "far.ts"), /another computer/);
  await assert.rejects(resolveInWorkspace(root, "//host.invalid/share/a.ts"), /another computer/);
  await assert.rejects(resolveInWorkspace(root, "\\\\host.invalid\\share\\a.ts"), /another computer/);
  assert.match(await resolveInWorkspace(root, "near.ts"), /near\.ts$/);
  assert.match(await resolveInWorkspace(root, "a.ts"), /a\.ts$/);
});
