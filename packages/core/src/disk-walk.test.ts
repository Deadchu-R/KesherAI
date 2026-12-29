import { test } from "node:test";
import assert from "node:assert/strict";
import { chmod, lstat, mkdir, mkdtemp, readdir, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { runDiskFixes, purgeTrash, readLedger, type FixDeps } from "./disk-fix.js";
import { diskEnv, toRec, DISK_RULES, type DiskRec } from "./disk-rules.js";
import { buildIndex } from "./disk-index.js";
import { bytesOf, deleteTree } from "./disk-walk.js";

const exists = (p: string) => lstat(p).then(() => true, () => false);
/** Junctions need no rights on Windows; elsewhere the type is ignored. */
const link = (target: string, at: string) => symlink(target, at, "junction");

/** A folder to delete with links to a folder outside it, at the top and deep down. */
async function setup() {
  const base = await mkdtemp(join(tmpdir(), "kesher-walk-"));
  const out = join(base, "outside");
  const top = join(base, "top");
  await mkdir(out);
  await writeFile(join(out, "keep.txt"), Buffer.alloc(9000));
  await mkdir(join(top, "a", "b"), { recursive: true });
  await writeFile(join(top, "f"), Buffer.alloc(100));
  for (let i = 0; i < 40; i++) await writeFile(join(top, "a", "b", `f${i}`), Buffer.alloc(10));
  await link(out, join(top, "a", "b", "deep-link"));
  await link(out, join(top, "top-link"));
  return { base, out, top };
}

test("measure and delete do not follow links: only the link goes, its target stays and is not counted", async () => {
  const { base, out, top } = await setup();
  try {
    assert.equal(await bytesOf(top), 500);
    const idx = await buildIndex(top);
    assert.deepEqual([idx.tree.b, idx.tree.c], [500, 41], "the scan does not follow links either");
    assert.deepEqual(await deleteTree(top), { bytes: 500 });
    assert.equal(await exists(top), false);
    assert.equal(await exists(join(out, "keep.txt")), true);
    assert.deepEqual(await deleteTree(top), { bytes: 0 }, "already gone");
    await link(out, top);
    assert.deepEqual(await deleteTree(top), { bytes: 0 }, "the path itself is a link");
    assert.equal(await exists(join(out, "keep.txt")), true);
  } finally {
    await rm(base, { recursive: true, force: true });
  }
});

const noRoot = { skip: (process.platform === "win32" || process.getuid?.() === 0) && "needs a folder that refuses deletion" };

test("what cannot be removed stays, the rest goes, and only what went is counted", noRoot, async () => {
  const { base, top } = await setup();
  try {
    await chmod(join(top, "a", "b"), 0o555);
    const r = await deleteTree(top);
    assert.equal(r.bytes, 100);
    assert.ok(r.error);
    assert.equal((await readdir(join(top, "a", "b"))).length, 41);
  } finally {
    await chmod(join(top, "a", "b"), 0o755);
    await rm(base, { recursive: true, force: true });
  }
});

test("cleaning a safe place keeps the folder and what links point at; a quarantine move takes the index size only while unchanged", { skip: process.platform === "win32" && "fake Linux home on a Windows temp path" }, async () => {
  const { base, out } = await setup();
  try {
    const home = join(base, "home");
    const data = join(base, "data");
    const cache = join(home, ".cache", "pip");
    const nm = join(home, "proj", "node_modules");
    await mkdir(data);
    await mkdir(cache, { recursive: true });
    await mkdir(nm, { recursive: true });
    await writeFile(join(cache, "a.whl"), Buffer.alloc(1000));
    await link(out, join(cache, "link"));
    await writeFile(join(nm, "i.js"), Buffer.alloc(500));
    const e = diskEnv("linux", {}, home, join(base, "tmp"));
    const d: FixDeps = { dataRoot: data, e };
    const rec = (id: string, path: string): DiskRec => toRec(DISK_RULES.find((r) => r.id === id)!, path, "dir", 7777, e);
    const cleaned = await runDiskFixes([rec("pkg-cache", cache)], false, d);
    assert.equal(cleaned.freed, 1000);
    assert.deepEqual(await readdir(cache), []);
    assert.equal(await exists(join(out, "keep.txt")), true);
    // Changed since the index: measured.
    const old = await runDiskFixes([rec("node-modules", nm)], true, { ...d, indexAt: 1 });
    assert.equal(old.done[0]!.bytes, 500);
    await mkdir(nm);
    await writeFile(join(nm, "i.js"), Buffer.alloc(30));
    const fresh = await runDiskFixes([rec("node-modules", nm)], true, { ...d, indexAt: Date.now() + 60_000 });
    assert.equal(fresh.done[0]!.bytes, 7777);
    assert.equal(fresh.freed, 0, "moved aside is not freed");
    // Freed is what the purge really deleted, not what the ledger estimated.
    assert.equal(await purgeTrash(d, true), 530);
    assert.ok((await readLedger(data)).filter((x) => x.mode === "quarantined").every((x) => x.state === "purged"));
  } finally {
    await rm(base, { recursive: true, force: true });
  }
});
