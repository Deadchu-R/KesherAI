import assert from "node:assert/strict";
import { test } from "node:test";
import { strToU8, zipSync } from "fflate";
import { inspectZip, readZip, safeEntryName, ZipRefused } from "./safe-zip.js";

const zip = (files: Record<string, string>) => zipSync(Object.fromEntries(Object.entries(files).map(([k, v]) => [k, strToU8(v)])));

test("safeEntryName keeps names inside the folder", () => {
  assert.equal(safeEntryName("a/b.txt"), "a/b.txt");
  assert.equal(safeEntryName("dir/"), "dir");
  for (const bad of ["../x", "a/../../x", "/etc/passwd", "C:/x", "a\\b", "a//b", "./a", "a\0b", ""]) assert.equal(safeEntryName(bad), undefined, bad);
  // Windows-only traps: an alternate data stream, a name Windows trims, a control character.
  for (const bad of ["a.js:hidden", "x/C:y", "a.js.", "dir /a", "a\x01b", "...."]) assert.equal(safeEntryName(bad), undefined, bad);
  assert.equal(safeEntryName("a/.hidden/b.c.d"), "a/.hidden/b.c.d", "a dot inside or at the start of a name is fine");
});

test("a normal archive is read", () => {
  const files = readZip(zip({ "manifest.json": "{}", "server/index.js": "x" }));
  assert.deepEqual([...files.keys()].sort(), ["manifest.json", "server/index.js"]);
  assert.equal(new TextDecoder().decode(files.get("server/index.js")), "x");
});

test("a path that leaves the folder is refused before anything is inflated", () => {
  assert.throws(() => readZip(zip({ "../evil.txt": "x" })), ZipRefused);
  assert.throws(() => readZip(zip({ "/abs.txt": "x" })), ZipRefused);
});

test("a symbolic link entry is refused", () => {
  const link = zipSync({ "link": [strToU8("/etc/passwd"), { os: 3, attrs: 0o120777 << 16 }] });
  assert.throws(() => inspectZip(link), /symbolic link/);
  // The same name as a plain file (Unix host, regular mode) is fine.
  const plain = zipSync({ "file": [strToU8("x"), { os: 3, attrs: 0o100644 << 16 }] });
  assert.equal(inspectZip(plain).length, 1);
});

test("size and count limits", () => {
  const big = zip({ "a.bin": "x".repeat(2000) });
  assert.throws(() => inspectZip(big, { archive: 10, files: 10, file: 10_000, total: 10_000 }), /too big/);
  assert.throws(() => inspectZip(big, { archive: 1e6, files: 10, file: 1000, total: 10_000 }), /too big/);
  assert.throws(() => inspectZip(zip({ "a": "1", "b": "2", "c": "3" }), { archive: 1e6, files: 2, file: 1000, total: 10_000 }), /too many files/);
  assert.throws(() => inspectZip(zip({ "a": "x".repeat(600), "b": "x".repeat(600) }), { archive: 1e6, files: 9, file: 1000, total: 1000 }), /too big once unpacked/);
});

test("a file that is not a ZIP, and one with a password, are refused", () => {
  assert.throws(() => readZip(strToU8("not a zip at all, just some text")), /not a valid ZIP/);
  const z = zip({ "a": "1" });
  // Set the "encrypted" flag (bit 0) in the central directory entry.
  const at = z.findIndex((_, i) => z[i] === 0x50 && z[i + 1] === 0x4b && z[i + 2] === 0x01 && z[i + 3] === 0x02);
  z[at + 8] = 1;
  assert.throws(() => readZip(z), /password/);
});
