import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { listGgufFiles } from "./gguf-scan.js";

let root: string | undefined;

before(async () => {
  root = await mkdtemp(join(tmpdir(), "kesher-gguf-"));
  await mkdir(join(root, "nested", "deep"), { recursive: true });
  await writeFile(join(root, "base.gguf"), "");
  await writeFile(join(root, "readme.txt"), "");
  await writeFile(join(root, "nested", "model.gguf"), "");
  await writeFile(join(root, "nested", "model.gguf.bak"), "");
  await writeFile(join(root, "nested", "deep", "model.GGUF"), "");
});

after(async () => {
  if (root !== undefined) await rm(root, { recursive: true, force: true });
});

test("lists only GGUF files in the root and nested folders", () => {
  assert.ok(root);
  assert.deepEqual(listGgufFiles(root), [
    join(root, "base.gguf"),
    join(root, "nested", "deep", "model.GGUF"),
    join(root, "nested", "model.gguf"),
  ]);
});

test("limits traversal to the requested depth below the root", () => {
  assert.ok(root);
  assert.deepEqual(listGgufFiles(root, 0), [join(root, "base.gguf")]);
  assert.deepEqual(listGgufFiles(root, 1), [
    join(root, "base.gguf"),
    join(root, "nested", "model.gguf"),
  ]);
});

test("returns an empty list for a missing root", () => {
  assert.ok(root);
  assert.deepEqual(listGgufFiles(join(root, "missing")), []);
});
