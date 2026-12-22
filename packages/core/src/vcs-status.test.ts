import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, mkdir } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { findLoreRoot, parseLoreStatus } from "./vcs-status.js";

test("parseLoreStatus reads branch, revision and files", () => {
  const s = parseLoreStatus("branch: main\nrevision: 42\nM src/a.ts\nmodified: b.ts\n? new.txt\n");
  assert.equal(s.branch, "main");
  assert.equal(s.revision, "42");
  assert.deepEqual(s.files.map((f) => [f.state, f.path]), [["M", "src/a.ts"], ["M", "b.ts"], ["?", "new.txt"]]);
});

test("a .lore folder is found from a subfolder", async () => {
  const d = await mkdtemp(join(tmpdir(), "vcs-"));
  await mkdir(join(d, ".lore"));
  await mkdir(join(d, "sub"));
  assert.equal(await findLoreRoot(join(d, "sub")), d);
});
