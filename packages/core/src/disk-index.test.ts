import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { browse, buildIndex, loadIndex, saveIndex } from "./disk-index.js";
import { diskEnv } from "./disk-rules.js";

test("index: totals add up, big files and folders kept, browse sorts by size and walks the path", async () => {
  const root = await mkdtemp(join(tmpdir(), "kesher-didx-"));
  try {
    await mkdir(join(root, "a", "b"), { recursive: true });
    await mkdir(join(root, "small"));
    await writeFile(join(root, "a", "b", "big.bin"), Buffer.alloc(20 * 1024 ** 2));
    await writeFile(join(root, "a", "mid.bin"), Buffer.alloc(10 * 1024 ** 2));
    await writeFile(join(root, "small", "s.bin"), Buffer.alloc(100));
    await writeFile(join(root, "top.bin"), Buffer.alloc(5));
    const idx = await buildIndex(root, { concurrency: 4 });
    const e = diskEnv();
    assert.equal(idx.tree.b, 30 * 1024 ** 2 + 105);
    assert.equal(idx.partial, false);
    const top = browse(idx, undefined, e)!;
    assert.deepEqual(top.entries.map((x) => x.name), ["a", "…"], "small folder and small file are folded into the rest");
    assert.equal(top.entries[1]!.bytes, 105);
    const b = browse(idx, join(root, "a", "b"), e)!;
    assert.deepEqual(b.entries.map((x) => [x.name, x.kind]), [["big.bin", "file"]]);
    assert.equal(b.crumbs.length, 3);
    assert.equal(b.parent, join(root, "a"));
    assert.equal(browse(idx, join(root, "nope"), e), undefined);
    assert.equal(browse(idx, tmpdir(), e), undefined, "outside the scanned root");
    await saveIndex(root, idx);
    assert.equal((await loadIndex(root))?.tree.b, idx.tree.b);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("index: the entry limit marks it partial", async () => {
  const root = await mkdtemp(join(tmpdir(), "kesher-didx-"));
  try {
    for (let i = 0; i < 20; i++) await writeFile(join(root, `f${i}`), "x");
    assert.equal((await buildIndex(root, { maxEntries: 5 })).partial, true);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});
