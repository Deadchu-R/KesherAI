import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { listGgufFiles } from "./gguf-scan.js";

test("listGgufFiles returns [] for a missing folder", () => {
  const root = mkdtempSync(join(tmpdir(), "gguf-scan-"));
  assert.deepEqual(listGgufFiles(join(root, "missing")), []);
});

test("listGgufFiles finds .gguf and .GGUF files in nested folders, sorted", () => {
  const root = mkdtempSync(join(tmpdir(), "gguf-scan-"));
  mkdirSync(join(root, "a"));
  mkdirSync(join(root, "b"));
  writeFileSync(join(root, "b", "UPPER.GGUF"), "");
  writeFileSync(join(root, "a", "small.gguf"), "");
  writeFileSync(join(root, "top.gguf"), "");
  assert.deepEqual(listGgufFiles(root), [
    join(root, "a", "small.gguf"),
    join(root, "b", "UPPER.GGUF"),
    join(root, "top.gguf"),
  ]);
});

test("listGgufFiles ignores files that are not .gguf", () => {
  const root = mkdtempSync(join(tmpdir(), "gguf-scan-"));
  writeFileSync(join(root, "notes.txt"), "");
  writeFileSync(join(root, "model.gguf.part"), "");
  writeFileSync(join(root, "model.bin"), "");
  writeFileSync(join(root, "model.gguf"), "");
  assert.deepEqual(listGgufFiles(root), [join(root, "model.gguf")]);
});

test("listGgufFiles skips hidden folders", () => {
  const root = mkdtempSync(join(tmpdir(), "gguf-scan-"));
  mkdirSync(join(root, ".hidden"));
  writeFileSync(join(root, ".hidden", "secret.gguf"), "");
  writeFileSync(join(root, "visible.gguf"), "");
  assert.deepEqual(listGgufFiles(root), [join(root, "visible.gguf")]);
});

test("listGgufFiles stops the walk at depth", () => {
  const root = mkdtempSync(join(tmpdir(), "gguf-scan-"));
  mkdirSync(join(root, "one", "two"), { recursive: true });
  writeFileSync(join(root, "root.gguf"), "");
  writeFileSync(join(root, "one", "child.gguf"), "");
  writeFileSync(join(root, "one", "two", "deep.gguf"), "");
  assert.deepEqual(listGgufFiles(root, 0), [join(root, "root.gguf")]);
  assert.deepEqual(listGgufFiles(root, 1), [
    join(root, "one", "child.gguf"),
    join(root, "root.gguf"),
  ]);
});
