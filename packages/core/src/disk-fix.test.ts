import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdir, mkdtemp, readFile, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { elevatedScript, mountedVolumeRoot, purgeTrash, trashRoot, readLedger, runDiskFixes, undoDiskFix, type FixDeps } from "./disk-fix.js";
import { diskEnv, toRec, DISK_RULES, type DiskRec } from "./disk-rules.js";

const exists = (p: string) => stat(p).then(() => true, () => false);

/** A fake Linux home: ~/.cache/pip (safe), proj/node_modules (check), Documents (protected). */
async function setup() {
  const base = await mkdtemp(join(tmpdir(), "kesher-dfix-"));
  const home = join(base, "home");
  const data = join(base, "data");
  await mkdir(data);
  await mkdir(join(home, ".cache", "pip"), { recursive: true });
  await mkdir(join(home, "proj", "node_modules", "x"), { recursive: true });
  await mkdir(join(home, "Documents"), { recursive: true });
  await writeFile(join(home, ".cache", "pip", "a.whl"), Buffer.alloc(1000));
  await writeFile(join(home, "proj", "node_modules", "x", "i.js"), Buffer.alloc(500));
  await writeFile(join(home, "Documents", "thesis.docx"), "precious");
  const e = diskEnv("linux", {}, home, join(base, "tmp"));
  const d: FixDeps = { dataRoot: data, e };
  const rule = (id: string) => DISK_RULES.find((r) => r.id === id)!;
  const rec = (id: string, path: string, over: Partial<DiskRec> = {}): DiskRec => ({ ...toRec(rule(id), path, "dir", 1000, e), ...over });
  return { base, home, d, e, rec };
}

test("safe place is cleaned for good without asking; the folder stays; the ledger says so", { skip: process.platform === "win32" && "fake Linux home on a Windows temp path" }, async () => {
  const { base, home, d, rec } = await setup();
  try {
    const r = await runDiskFixes([rec("pkg-cache", join(home, ".cache", "pip"))], false, d);
    assert.deepEqual(r.failed, []);
    assert.equal(r.done[0]!.mode, "cleaned");
    assert.equal(r.freed, 1000);
    assert.equal(await exists(join(home, ".cache", "pip")), true);
    assert.equal(await exists(join(home, ".cache", "pip", "a.whl")), false);
    assert.equal((await readLedger(d.dataRoot))[0]!.mode, "cleaned");
  } finally {
    await rm(base, { recursive: true, force: true });
  }
});

test("check place needs confirm, then goes to quarantine and can be undone; purge frees it after 7 days", { skip: process.platform === "win32" && "fake Linux home on a Windows temp path" }, async () => {
  const { base, home, d, rec } = await setup();
  try {
    const nm = join(home, "proj", "node_modules");
    const no = await runDiskFixes([rec("node-modules", nm)], false, d);
    assert.match(no.failed[0]!.error, /confirm/i);
    assert.equal(await exists(nm), true);
    const yes = await runDiskFixes([rec("node-modules", nm)], true, d);
    assert.equal(yes.done[0]!.mode, "quarantined");
    assert.equal(await exists(nm), false);
    const id = (await readLedger(d.dataRoot))[0]!.id;
    assert.deepEqual(await undoDiskFix(id, d), { ok: true, path: nm });
    assert.equal(await exists(join(nm, "x", "i.js")), true);
    assert.equal((await undoDiskFix(id, d)).ok, false, "already undone");
    // Again, then purge: too early keeps it, 8 days later removes it.
    await runDiskFixes([rec("node-modules", nm)], true, { ...d, now: () => Date.now() + 5 });
    assert.equal(await purgeTrash(d), 0);
    assert.equal(await purgeTrash({ ...d, now: () => Date.now() + 8 * 86_400_000 }), 500);
    assert.equal((await undoDiskFix(id, d)).ok, false, "purged: nothing to restore");
  } finally {
    await rm(base, { recursive: true, force: true });
  }
});

test("safety: protected folders, never and advice recs, links and the elevated list are refused", { skip: process.platform === "win32" && "fake Linux home on a Windows temp path" }, async () => {
  const { base, home, d, e, rec } = await setup();
  try {
    // A rule that would match, but the guard (user folder) says no: even a doctored "safe" rec is stopped.
    const docs = rec("user-temp", join(home, "Documents"), { risk: "safe", action: "clean" });
    const vh = rec("vhdx", join(home, "disk.vhdx"));
    const adv = rec("hiberfil", join(home, "hiberfil.sys"), { risk: "check", action: "quarantine" });
    const fakeAdmin = rec("user-temp", join(home, "proj"), { admin: true });
    const r = await runDiskFixes([docs, vh, adv, fakeAdmin], true, { ...d, e, elevated: async () => assert.fail("must not run") });
    assert.equal(r.done.length, 0);
    assert.equal(r.failed.length, 4);
    assert.equal(await exists(join(home, "Documents", "thesis.docx")), true);
    assert.equal(await exists(join(home, "proj")), true);
  } finally {
    await rm(base, { recursive: true, force: true });
  }
});

test("elevated script is built from known ids only, quotes paths, drops unknown ids", () => {
  const e = diskEnv("win32", { SystemDrive: "C:", SystemRoot: "C:\\Windows" }, "C:\\Users\\me");
  const s = elevatedScript(["win-temp", "win-memory-dmp", "evil'; Remove-Item C:\\ -Recurse; '"], e);
  assert.match(s, /Get-ChildItem -LiteralPath 'C:\\Windows\\Temp' -Force \| Remove-Item/);
  assert.match(s, /Remove-Item -LiteralPath 'C:\\Windows\\MEMORY\.DMP' -Force/);
  assert.equal(s.includes("evil"), false);
  assert.equal(s.split("\n").length, 3);
});

test("the ledger file is one JSON object per line", { skip: process.platform === "win32" && "fake Linux home on a Windows temp path" }, async () => {
  const { base, home, d, rec } = await setup();
  try {
    await runDiskFixes([rec("pkg-cache", join(home, ".cache", "pip"))], false, d);
    for (const line of (await readFile(join(d.dataRoot, "disk-fix-log.jsonl"), "utf8")).trim().split("\n")) JSON.parse(line);
  } finally {
    await rm(base, { recursive: true, force: true });
  }
});

test("the same place quarantined twice within one millisecond keeps two records, and both are purged", { skip: process.platform === "win32" && "fake Linux home on a Windows temp path" }, async () => {
  const { base, home, d, rec } = await setup();
  try {
    const nm = join(home, "proj", "node_modules");
    const frozen: FixDeps = { ...d, now: () => 1_000_000 };
    await runDiskFixes([rec("node-modules", nm)], true, frozen);
    await mkdir(nm);
    await writeFile(join(nm, "j.js"), Buffer.alloc(30));
    await runDiskFixes([rec("node-modules", nm)], true, frozen);
    assert.equal(new Set((await readLedger(d.dataRoot)).map((x) => x.id)).size, 2);
    assert.equal(await purgeTrash(frozen, true), 530);
  } finally {
    await rm(base, { recursive: true, force: true });
  }
});

test("quarantine lives on the same volume: mounted volumes get their own .kesher_trash, the system drive uses the data folder", () => {
  const lin = { plat: "linux" as const, home: "/home/someone" };
  assert.equal(mountedVolumeRoot("/media/someone/USB/proj/node_modules", lin), "/media/someone/USB");
  assert.equal(mountedVolumeRoot("/run/media/someone/Data/a/b", lin), "/run/media/someone/Data");
  assert.equal(mountedVolumeRoot("/mnt/games/x", lin), "/mnt/games");
  assert.equal(mountedVolumeRoot("/media/other/USB/x", lin), undefined, "another user's mount is not this one");
  assert.equal(mountedVolumeRoot("/mnt/games", lin), undefined, "the volume root itself is not quarantined");
  assert.equal(mountedVolumeRoot("/home/someone/proj", lin), undefined);
  assert.equal(mountedVolumeRoot("/mnt/games/../../etc/x", lin), undefined, "dot-dot is resolved first");
  const mac = { plat: "darwin" as const, home: "/Users/someone" };
  assert.equal(mountedVolumeRoot("/Volumes/Backup/proj/target", mac), "/Volumes/Backup");
  assert.equal(mountedVolumeRoot("/Volumes/Macintosh HD/Users/x/y", mac), undefined, "the boot volume is the system drive");
  assert.equal(mountedVolumeRoot("/Volumes/.hidden/x/y", mac), undefined);
  assert.equal(mountedVolumeRoot("D:\\a\\b", { plat: "win32", home: "C:\\Users\\someone" }), undefined);
  const e = diskEnv("linux", {}, "/home/someone", "/tmp");
  assert.equal(trashRoot("/media/someone/USB/proj/node_modules", { dataRoot: "/data", e }), "/media/someone/USB/.kesher_trash");
  assert.equal(trashRoot("/home/someone/proj/node_modules", { dataRoot: "/data", e }), join("/data", "disk-trash"));
});

test("undo and purge refuse a ledger record whose trash path only shares the quarantine folder's name prefix", { skip: process.platform === "win32" && "fake Linux home on a Windows temp path" }, async () => {
  const { base, home, d } = await setup();
  try {
    const evil = join(d.dataRoot, "disk-trash-evil", "1-a");
    await mkdir(evil, { recursive: true });
    await writeFile(join(evil, "keep.txt"), "x");
    const path = join(home, "proj", "gone");
    await writeFile(join(d.dataRoot, "disk-fix-log.jsonl"), JSON.stringify({ id: "forged", at: 1, path, rule: "r", bytes: 1, mode: "quarantined", trash: join(evil, "gone"), by: "person" }) + "\n");
    assert.equal((await undoDiskFix("forged", d)).ok, false);
    assert.equal(await purgeTrash(d, true), 0);
    assert.equal(await exists(join(evil, "keep.txt")), true, "nothing outside the quarantine folder is removed");
  } finally {
    await rm(base, { recursive: true, force: true });
  }
});
