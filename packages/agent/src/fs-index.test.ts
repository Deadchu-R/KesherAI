import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { rmRetry } from "../../core/src/test-util.js";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { FsIndex } from "./fs-index.js";

async function until(check: () => boolean, ms = 4_000): Promise<boolean> {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    if (check()) return true;
    await new Promise((r) => setTimeout(r, 25));
  }
  return check();
}

test("scans a large tree fast, skips build folders and keeps no contents", async () => {
  const root = await mkdtemp(join(tmpdir(), "kesher-fs-"));
  try {
    const dirs = 60;
    const per = 100;
    for (let d = 0; d < dirs; d++) {
      const dir = join(root, "src", `m${d}`);
      await mkdir(dir, { recursive: true });
      await Promise.all(Array.from({ length: per }, (_, i) => writeFile(join(dir, `f${i}.ts`), `export function f${i}() {}\n`)));
    }
    await mkdir(join(root, "node_modules", "x"), { recursive: true });
    await writeFile(join(root, "node_modules", "x", "index.js"), "");
    await mkdir(join(root, ".git"), { recursive: true });
    await writeFile(join(root, ".git", "HEAD"), "");

    const index = new FsIndex(root);
    const stats = await index.scan();
    assert.equal(stats.files, dirs * per);
    assert.equal(index.get("node_modules/x/index.js"), undefined);
    assert.equal(index.get(".git/HEAD"), undefined);
    assert.equal(stats.partial, false);
    // The goal is >5,000 files/s; the test machine may be slow or busy, so only a floor is enforced here.
    assert.ok(stats.filesPerSec > 1_000, `files/s ${stats.filesPerSec}`);
    if (process.env.KESHER_FS_BENCH) console.log("kesher-fs scan", stats);
    assert.deepEqual(index.find("m3/f7.ts"), ["src/m3/f7.ts"]);
  } finally {
    await rmRetry(root);
  }
});

test("symbols are parsed on demand and cached by size and mtime (LRU)", async () => {
  const root = await mkdtemp(join(tmpdir(), "kesher-fs-"));
  try {
    for (let i = 0; i < 3; i++) await writeFile(join(root, `a${i}.ts`), `export class A${i} {}\n`);
    let parses = 0;
    const index = new FsIndex(root, { symbolCache: 2, parser: (text) => (parses++, [text.trim()]) });
    await index.scan();
    assert.equal(index.stats().symbolFiles, 0);
    assert.deepEqual(await index.symbols("a0.ts"), ["export class A0 {}"]);
    await index.symbols("a0.ts");
    assert.equal(parses, 1);
    await index.symbols("a1.ts");
    await index.symbols("a2.ts");
    assert.equal(index.stats().symbolFiles, 2);
    await index.symbols("a0.ts");
    assert.equal(parses, 4);
    assert.deepEqual(await index.symbols("missing.ts"), []);
  } finally {
    await rmRetry(root);
  }
});

test("the default parser finds code_map symbols", async () => {
  const root = await mkdtemp(join(tmpdir(), "kesher-fs-"));
  try {
    await writeFile(join(root, "p.py"), "class Player:\n    def jump(self):\n        pass\n");
    const index = new FsIndex(root);
    await index.scan();
    assert.deepEqual(await index.symbols("p.py"), ["class Player", "jump()"]);
  } finally {
    await rmRetry(root);
  }
});

test("maxFiles marks the index partial", async () => {
  const root = await mkdtemp(join(tmpdir(), "kesher-fs-"));
  try {
    for (let i = 0; i < 10; i++) await writeFile(join(root, `f${i}.txt`), "");
    const stats = await new FsIndex(root, { maxFiles: 4 }).scan();
    assert.equal(stats.files, 4);
    assert.equal(stats.partial, true);
  } finally {
    await rmRetry(root);
  }
});

test("the watcher applies new, changed and removed files and folders", async () => {
  const root = await mkdtemp(join(tmpdir(), "kesher-fs-"));
  const index = new FsIndex(root, { debounceMs: 30 });
  try {
    await writeFile(join(root, "keep.ts"), "");
    await index.scan();
    const stop = index.watch();
    assert.equal(index.stats().watching, true);
    await writeFile(join(root, "new.ts"), "export const x = 1;\n");
    assert.ok(await until(() => index.get("new.ts") !== undefined), "new file seen");
    await mkdir(join(root, "sub", "deep"), { recursive: true });
    await writeFile(join(root, "sub", "deep", "d.ts"), "");
    assert.ok(await until(() => index.get("sub/deep/d.ts") !== undefined), "new folder walked");
    await rm(join(root, "sub"), { recursive: true, force: true });
    assert.ok(await until(() => index.get("sub/deep/d.ts") === undefined), "removed folder dropped");
    await rm(join(root, "new.ts"));
    assert.ok(await until(() => index.get("new.ts") === undefined), "removed file dropped");
    assert.equal(index.get("keep.ts")?.size, 0);
    stop();
    assert.equal(index.stats().watching, false);
  } finally {
    index.unwatch();
    await rmRetry(root);
  }
});
