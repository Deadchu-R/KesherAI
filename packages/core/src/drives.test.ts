import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdir, mkdtemp, rm, symlink, utimes, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { driveFor, parseLinuxMounts, parseMacMount, parseWinDrivesJson, parseWmicCsv } from "./drives.js";
import { driveFileTag, skipInDriveWalk, walkDrive } from "./drive-scan.js";

test("PowerShell's Win32_LogicalDisk: fixed, removable and network kept, CD and RAM disk left out, C: first", () => {
  const json = JSON.stringify([
    { DeviceID: "E:", DriveType: 3, Size: 2000, FreeSpace: 500, VolumeName: "Games" },
    { DeviceID: "C:", DriveType: 3, Size: 1000, FreeSpace: 100, VolumeName: "" },
    { DeviceID: "F:", DriveType: 2, Size: null, FreeSpace: null, VolumeName: null },
    { DeviceID: "Z:", DriveType: 4, Size: 9000, FreeSpace: 9, VolumeName: "share" },
    { DeviceID: "G:", DriveType: 5, Size: 700, FreeSpace: 0 },
    { DeviceID: "R:", DriveType: 6, Size: 70, FreeSpace: 7 },
    { DeviceID: "bad", DriveType: 3 },
  ]);
  const list = parseWinDrivesJson(json, "C:");
  assert.deepEqual(list.map((d) => [d.id, d.kind]), [["C:", "fixed"], ["E:", "fixed"], ["F:", "removable"], ["Z:", "network"]]);
  assert.equal(list[0]!.system, true);
  assert.equal(list[1]!.label, "Games");
  assert.equal(list[1]!.root, "E:\\");
  assert.equal(list[2]!.totalBytes, 0);
  // One drive: PowerShell prints an object, not a list. Bad text gives nothing.
  assert.equal(parseWinDrivesJson(JSON.stringify({ DeviceID: "d:", DriveType: 3, Size: 5, FreeSpace: 1 }))[0]!.id, "D:");
  assert.deepEqual(parseWinDrivesJson("not json"), []);
});

test("wmic csv parses by its header", () => {
  const csv = "\r\n\r\nNode,DeviceID,DriveType,FreeSpace,Size,VolumeName\r\nPC,C:,3,100,1000,\r\nPC,D:,3,50,500,Data\r\nPC,G:,5,,,\r\n";
  assert.deepEqual(parseWmicCsv(csv).map((d) => [d.id, d.freeBytes, d.label ?? ""]), [["C:", 100, ""], ["D:", 50, "Data"]]);
  assert.deepEqual(parseWmicCsv("garbage"), []);
});

test("Linux mounts: real disks only, removable under /media, shares as network, a disk mounted twice once", () => {
  const mounts = [
    "/dev/nvme0n1p2 / ext4 rw,relatime 0 0",
    "proc /proc proc rw 0 0",
    "tmpfs /run tmpfs rw 0 0",
    "/dev/nvme0n1p1 /boot/efi vfat rw 0 0",
    "/dev/loop3 /snap/core/1 squashfs ro 0 0",
    "/dev/sdb1 /mnt/big\\040data ext4 rw 0 0",
    "/dev/sdb1 /srv/again ext4 rw 0 0",
    "/dev/sdc1 /media/dana/USB vfat rw 0 0",
    "//nas/share /mnt/nas cifs rw 0 0",
    "C:\\134 /mnt/c 9p rw 0 0",
    "overlay /var/lib/docker/overlay2/x/merged overlay rw 0 0",
  ].join("\n");
  assert.deepEqual(parseLinuxMounts(mounts), [
    { root: "/", kind: "fixed", system: true },
    { root: "/mnt/big data", kind: "fixed" },
    { root: "/media/dana/USB", kind: "removable" },
    { root: "/mnt/nas", kind: "network" },
    { root: "/mnt/c", kind: "network" },
  ]);
});

test("macOS mount: the system disk and /Volumes; hidden and system volumes left out", () => {
  const text = [
    "/dev/disk3s1s1 on / (apfs, sealed, local, read-only, journaled)",
    "devfs on /dev (devfs, local, nobrowse)",
    "/dev/disk3s5 on /System/Volumes/Data (apfs, local, journaled, nobrowse)",
    "map auto_home on /System/Volumes/Data/home (autofs, automounted, nobrowse)",
    "/dev/disk5s1 on /Volumes/Backup (apfs, local, nodev, nosuid, journaled, noowners)",
    "//dana@nas/share on /Volumes/share (smbfs, nodev, nosuid, mounted by dana)",
  ].join("\n");
  assert.deepEqual(parseMacMount(text), [
    { root: "/", kind: "fixed", system: true },
    { root: "/Volumes/Backup", kind: "removable" },
    { root: "/Volumes/share", kind: "network" },
  ]);
});

test("driveFor picks the longest matching root (letters without case)", () => {
  const d = (id: string, root: string) => ({ id, root, kind: "fixed" as const, totalBytes: 1, freeBytes: 1 });
  assert.equal(driveFor([d("C:", "C:\\"), d("D:", "D:\\")], "d:/Users/x")?.id, "D:");
  assert.equal(driveFor([d("/", "/"), d("/home", "/home")], "/home/dana")?.id, "/home");
  assert.equal(driveFor([d("/", "/"), d("/home", "/home")], "/homework")?.id, "/");
});

test("drive walk skip rules: links, system folders at the top, hidden and $ names, build folders anywhere", () => {
  const e = (name: string, depth = 0, isDir = true, isLink = false) => ({ name, depth, isDir, isLink });
  assert.equal(skipInDriveWalk(e("Games", 0, true, true), "win32"), true, "a junction is never followed");
  for (const n of ["Windows", "Program Files", "program files (x86)", "ProgramData", "WindowsApps", "$Recycle.Bin", "System Volume Information"]) assert.equal(skipInDriveWalk(e(n), "win32"), true, n);
  assert.equal(skipInDriveWalk(e("pagefile.sys", 0, false), "win32"), true);
  assert.equal(skipInDriveWalk(e("Games"), "win32"), false);
  assert.equal(skipInDriveWalk(e("Windows", 2), "win32"), false, "a folder named Windows deep inside is the person's");
  assert.equal(skipInDriveWalk(e("WindowsApps", 3), "win32"), true);
  assert.equal(skipInDriveWalk(e("node_modules", 4), "linux"), true);
  assert.equal(skipInDriveWalk(e("lost+found"), "linux"), true);
  assert.equal(skipInDriveWalk(e("Movies"), "linux"), false);
});

test("drive file tags: temp, caches, downloads, KesherAI's leftovers", () => {
  const day = 86_400_000;
  assert.equal(driveFileTag(["work", "temp"], "a.txt", 2 * day, false), "temp");
  assert.equal(driveFileTag(["temp"], "a.txt", 1000, false), undefined, "new temp files stay");
  assert.equal(driveFileTag(["steamlibrary", "steamapps", "shadercache"], "x.bin", 0, false), "caches");
  assert.equal(driveFileTag(["downloads"], "setup.exe", 10 * day, false), "installers");
  assert.equal(driveFileTag(["downloads"], "photo.jpg", 100 * day, false), "old-downloads");
  assert.equal(driveFileTag(["kesher", "models"], "m.gguf.part", 3 * day, true), "kesher-leftovers");
  assert.equal(driveFileTag(["kesher", "models"], "m.gguf", 100 * day, true), "kesher-models");
  assert.equal(driveFileTag(["kesher", "models"], "m.gguf", day, true), undefined);
});

test("walkDrive: sizes by top folder, skips links and the budget, protects projects and game libraries", async () => {
  const root = await mkdtemp(join(tmpdir(), "kesher-drive-"));
  try {
    const old = new Date(Date.now() - 200 * 86_400_000);
    await mkdir(join(root, "Downloads"), { recursive: true });
    await writeFile(join(root, "Downloads", "old.zip"), "x".repeat(100));
    await utimes(join(root, "Downloads", "old.zip"), old, old);
    await mkdir(join(root, "Proj", "Temp"), { recursive: true });
    await writeFile(join(root, "Proj", "Game.uproject"), "{}");
    await writeFile(join(root, "Proj", "Temp", "t.bin"), "y".repeat(10));
    await utimes(join(root, "Proj", "Temp", "t.bin"), old, old);
    await mkdir(join(root, "SteamLibrary", "steamapps", "common"), { recursive: true });
    await mkdir(join(root, "SteamLibrary", "steamapps", "shadercache"), { recursive: true });
    await writeFile(join(root, "SteamLibrary", "steamapps", "common", "game.pak"), "z".repeat(50));
    await writeFile(join(root, "SteamLibrary", "steamapps", "shadercache", "s.bin"), "s".repeat(5));
    await mkdir(join(root, "deep", "a", "b", "c"), { recursive: true });
    await writeFile(join(root, "deep", "a", "b", "c", "far.txt"), "f");
    await writeFile(join(root, "top.txt"), "t");
    await symlink(join(root, "Downloads"), join(root, "loop")).catch(() => undefined);
    const w = await walkDrive(root, { platform: "linux", maxDepth: 4 });
    const by = (end: string) => w.files.find((f) => f.path.endsWith(end));
    assert.equal(w.folders.get("Downloads"), 100);
    assert.equal(w.folders.get(""), 1);
    assert.equal(by("old.zip")?.tag, "installers");
    assert.equal(by("t.bin")?.protect, true, "inside a project");
    assert.equal(by("game.pak")?.protect, true, "inside a game library");
    assert.equal(by("s.bin")?.protect, undefined, "the shader cache is a cache");
    assert.equal(by("s.bin")?.tag, "caches");
    assert.equal(by("far.txt"), undefined, "deeper than the limit");
    assert.equal(w.files.filter((f) => f.path.endsWith("old.zip")).length, 1, "the link was not followed");
    const ac = new AbortController();
    ac.abort();
    assert.equal((await walkDrive(root, { signal: ac.signal })).partial, true);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("Storage.scanDrives: cards per drive, files remembered for the bin, a deleted file leaves the cards", async () => {
  const { Storage } = await import("./storage.js");
  const root = await mkdtemp(join(tmpdir(), "kesher-drive-"));
  try {
    const old = new Date(Date.now() - 10 * 86_400_000);
    await mkdir(join(root, "Work", "Temp"), { recursive: true });
    await writeFile(join(root, "Work", "Temp", "old.tmp"), "t".repeat(20));
    await utimes(join(root, "Work", "Temp", "old.tmp"), old, old);
    await mkdir(join(root, "Kesher", "models"), { recursive: true });
    await writeFile(join(root, "Kesher", "models", "m.gguf.part"), "p".repeat(30));
    await utimes(join(root, "Kesher", "models", "m.gguf.part"), old, old);
    const s = new Storage(root);
    const [d] = await s.scanDrives([{ id: "D:", root, kind: "fixed", totalBytes: 100, freeBytes: 10 }], { kesherDirs: [join(root, "Kesher")] });
    assert.deepEqual(d!.cards.map((c) => c.id).sort(), ["kesher-leftovers", "temp"]);
    assert.equal(d!.folders[0]!.name, "Kesher");
    const temp = d!.cards.find((c) => c.id === "temp")!.files[0]!;
    assert.equal(s.pathOf(temp.id), join(root, "Work", "Temp", "old.tmp"));
    assert.equal(s.lastDrives?.length, 1);
    assert.equal(s.cancelDrives(), false, "nothing running");
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("Storage.scanDrives runs in a child process: the same answer as in this one, and a cancel reaches it", async () => {
  const { Storage } = await import("./storage.js");
  const root = await mkdtemp(join(tmpdir(), "kesher-drive-"));
  try {
    await mkdir(join(root, "Work", "Downloads"), { recursive: true });
    const old = new Date(Date.now() - 100 * 86_400_000);
    await writeFile(join(root, "Work", "Downloads", "a.pdf"), "a".repeat(20));
    await utimes(join(root, "Work", "Downloads", "a.pdf"), old, old);
    await writeFile(join(root, "b.txt"), "b".repeat(10));
    const drives = [{ id: "D:", root, kind: "fixed" as const, totalBytes: 100, freeBytes: 10 }];
    const here = await new Storage(root).scanDrivesHere(drives);
    const s = new Storage(root);
    assert.deepEqual(await s.scanDrives(drives), here.result);
    for (const [id, path] of here.files) assert.equal(s.pathOf(id), path);
    const running = s.scanDrives(drives);
    assert.equal(s.cancelDrives(), true);
    assert.equal((await running)[0]!.cancelled, true);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});
