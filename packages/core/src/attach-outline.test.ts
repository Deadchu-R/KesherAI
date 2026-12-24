import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { zipSync } from "fflate";
import { folderOutline, sizeText, zipOutline } from "./attach-outline.js";

const emptyOutline = { lines: [], more: 0, files: 0, key: [] };

test("folderOutline lists folders first, skips ignored folders, and counts entries past the limit", async (t) => {
  const dir = await mkdtemp(join(tmpdir(), "attach-outline-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  assert.deepEqual(await folderOutline(dir), emptyOutline);

  await mkdir(join(dir, "src"));
  await mkdir(join(dir, "node_modules"));
  await writeFile(join(dir, "node_modules", "ignored.txt"), "ignored");
  await writeFile(join(dir, "src", "example.txt"), "abc");
  await writeFile(join(dir, "README.md"), "docs");

  assert.deepEqual(await folderOutline(dir, { max: 2 }), {
    lines: ["src/", "  example.txt (3 B)"], more: 1, files: 2, key: ["README.md"],
  });
  assert.deepEqual(await folderOutline(dir, { depth: 0 }), {
    lines: ["src/", "README.md (4 B)"], more: 0, files: 1, key: ["README.md"],
  });
  assert.deepEqual(await folderOutline(join(dir, "README.md")), emptyOutline);
});

test("zipOutline keeps archive order and finds project files beyond the line limit", () => {
  const data = zipSync({
    "src/": new Uint8Array(),
    "src/example.txt": Uint8Array.of(1),
    ".git/config": Uint8Array.of(2),
    "project/README.md": Uint8Array.of(3),
    "package.json": Uint8Array.of(4),
  });
  const before = data.slice();

  assert.deepEqual(zipOutline(data, 2), {
    lines: ["src/example.txt", "project/README.md"], more: 1, files: 3, key: ["project/README.md", "package.json"],
  });
  assert.deepEqual(data, before);
  assert.deepEqual(zipOutline(zipSync({})), emptyOutline);

  for (const invalid of [new Uint8Array(), data.slice(0, -1)]) {
    const copy = invalid.slice();
    assert.throws(() => zipOutline(invalid), /no zip directory/);
    assert.deepEqual(invalid, copy);
  }
});

test("sizeText formats zero and uses binary thresholds with the expected precision", () => {
  assert.equal(sizeText(0), "0 B");
  assert.equal(sizeText(1023), "1023 B");
  assert.equal(sizeText(1536), "2 KB");
  assert.equal(sizeText(1024 ** 2), "1.0 MB");
  assert.equal(sizeText(1.25 * 1024 ** 3), "1.3 GB");
});
