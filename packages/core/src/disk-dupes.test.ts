import { test } from "node:test";
import assert from "node:assert/strict";
import { link, mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { EDGE_BYTES, findDuplicates, groupsOf } from "./disk-dupes.js";

test("groupsOf: keeps groups of two or more, drops undefined keys", () => {
  assert.deepEqual(groupsOf([1, 2, 3, 4, 5], (n) => (n === 5 ? undefined : String(n % 2))), [[1, 3], [2, 4]]);
});

test("findDuplicates: same content found; same size or same edges with a different middle are not; hard links count once", async () => {
  const dir = await mkdtemp(join(tmpdir(), "kesher-dupes-"));
  try {
    await mkdir(join(dir, "a", "deep"), { recursive: true });
    await mkdir(join(dir, "b"));
    const size = EDGE_BYTES * 4;
    const same = Buffer.alloc(size, 7);
    const middle = Buffer.from(same);
    middle[size / 2] = 9; // same first and last 4 KB, different middle
    await writeFile(join(dir, "a", "one.bin"), same);
    await writeFile(join(dir, "a", "deep", "two.bin"), same);
    await writeFile(join(dir, "b", "three.bin"), same);
    await writeFile(join(dir, "b", "middle.bin"), middle);
    await writeFile(join(dir, "b", "other.bin"), Buffer.alloc(size, 1));
    await writeFile(join(dir, "b", "small.bin"), Buffer.alloc(10, 7));
    await link(join(dir, "a", "one.bin"), join(dir, "b", "hardlink.bin")).catch(() => undefined);
    const r = await findDuplicates([join(dir, "a"), join(dir, "b")], { minBytes: 1024 });
    assert.equal(r.groups.length, 1);
    const g = r.groups[0]!;
    assert.equal(g.files.length, 3);
    const names = g.files.map((f) => f.path.split(/[\\/]/).pop()!);
    assert.ok(names.includes("two.bin") && names.includes("three.bin"));
    assert.equal(names.filter((n) => n === "one.bin" || n === "hardlink.bin").length, 1);
    assert.ok(!g.files.some((f) => /middle|other|small/.test(f.path)));
    assert.equal(g.wasted, size * 2);
    assert.equal(r.wasted, size * 2);
    assert.equal(r.partial, false);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test("findDuplicates: copies inside KesherAI's quarantine are not offered", async () => {
  const dir = await mkdtemp(join(tmpdir(), "kesher-dupes-"));
  try {
    await mkdir(join(dir, ".kesher_trash", "id1"), { recursive: true });
    const same = Buffer.alloc(EDGE_BYTES * 4, 3);
    await writeFile(join(dir, "keep.bin"), same);
    await writeFile(join(dir, ".kesher_trash", "id1", "keep.bin"), same);
    const r = await findDuplicates([dir], { minBytes: 1024 });
    assert.equal(r.groups.length, 0);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});
