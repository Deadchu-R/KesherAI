import { test } from "node:test";
import assert from "node:assert/strict";
import { link, mkdir, mkdtemp, readFile, readdir, rm, stat, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { hardlinkCopies, sameBytes } from "./disk-hardlink.js";
import { diskEnv } from "./disk-rules.js";

const skipWin = { skip: process.platform === "win32" && "fake Linux home on a Windows temp path" };

async function setup() {
  const base = await mkdtemp(join(tmpdir(), "kesher-hl-"));
  const home = join(base, "home");
  await mkdir(join(home, "proj", "a"), { recursive: true });
  await mkdir(join(home, "proj", "b"), { recursive: true });
  const e = diskEnv("linux", {}, home, join(base, "tmp"));
  return { base, home, e, p: (...x: string[]) => join(home, "proj", ...x) };
}

test("sameBytes: equal, different at the end, different size, chunk boundaries", async () => {
  const base = await mkdtemp(join(tmpdir(), "kesher-hl-"));
  try {
    const big = Buffer.alloc(300_000, 7);
    const other = Buffer.from(big);
    other[299_999] = 8;
    await writeFile(join(base, "a"), big);
    await writeFile(join(base, "b"), big);
    await writeFile(join(base, "c"), other);
    await writeFile(join(base, "d"), big.subarray(0, 100));
    await writeFile(join(base, "e"), "");
    await writeFile(join(base, "f"), "");
    assert.equal(await sameBytes(join(base, "a"), join(base, "b")), true);
    assert.equal(await sameBytes(join(base, "a"), join(base, "c")), false);
    assert.equal(await sameBytes(join(base, "a"), join(base, "d")), false);
    assert.equal(await sameBytes(join(base, "d"), join(base, "a")), false);
    assert.equal(await sameBytes(join(base, "e"), join(base, "f")), true);
  } finally {
    await rm(base, { recursive: true, force: true });
  }
});

test("hardlinkCopies: identical copies become one file; changed, linked, symlinked and protected ones are left alone", skipWin, async () => {
  const { base, e, p } = await setup();
  try {
    const data = Buffer.alloc(2000, 1);
    await writeFile(p("a", "keep.bin"), data);
    await writeFile(p("b", "same.bin"), data);
    await writeFile(p("b", "changed.bin"), Buffer.alloc(2000, 2));
    await writeFile(p("b", "shorter.bin"), Buffer.alloc(10, 1));
    await link(p("a", "keep.bin"), p("b", "already.bin"));
    await writeFile(p("b", "target.bin"), data);
    await symlink(p("b", "target.bin"), p("b", "sym.bin"));
    await writeFile(p("b", "disk.vhdx"), data);
    const out = await hardlinkCopies(
      p("a", "keep.bin"),
      [p("b", "same.bin"), p("b", "changed.bin"), p("b", "shorter.bin"), p("b", "already.bin"), p("b", "sym.bin"), p("b", "disk.vhdx"), p("b", "missing.bin")],
      2000,
      e,
    );
    assert.deepEqual(out.map((o) => [o.result, o.freed]), [["linked", 2000], ["skipped", 0], ["skipped", 0], ["skipped", 0], ["skipped", 0], ["skipped", 0], ["skipped", 0]]);
    assert.match(out[1]!.reason!, /different/);
    assert.match(out[2]!.reason!, /Changed/);
    assert.match(out[3]!.reason!, /same file/);
    assert.match(out[4]!.reason!, /plain file/);
    assert.match(out[5]!.reason!, /Protected/);
    assert.match(out[6]!.reason!, /Not found/);
    const k = await stat(p("a", "keep.bin"), { bigint: true });
    assert.equal((await stat(p("b", "same.bin"), { bigint: true })).ino, k.ino, "now the same file");
    assert.deepEqual(await readFile(p("b", "same.bin")), data);
    assert.equal((await stat(p("b", "changed.bin"))).size, 2000);
    assert.deepEqual((await readdir(p("b"))).filter((n) => n.startsWith(".kesher-link-")), [], "no temporary names left");
  } finally {
    await rm(base, { recursive: true, force: true });
  }
});

test("hardlinkCopies: a kept copy that changed or is protected stops everything", skipWin, async () => {
  const { base, e, p } = await setup();
  try {
    await writeFile(p("a", "keep.bin"), Buffer.alloc(100, 1));
    await writeFile(p("b", "x.bin"), Buffer.alloc(100, 1));
    const wrongSize = await hardlinkCopies(p("a", "keep.bin"), [p("b", "x.bin")], 99, e);
    assert.equal(wrongSize[0]!.result, "skipped");
    await writeFile(p("a", "keep.vhdx"), Buffer.alloc(100, 1));
    assert.equal((await hardlinkCopies(p("a", "keep.vhdx"), [p("b", "x.bin")], 100, e))[0]!.result, "skipped");
  } finally {
    await rm(base, { recursive: true, force: true });
  }
});
