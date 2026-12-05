import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DISK_ALERT_PATH, growingFast, scanBigFolders, scanFolder, scanRoots, shouldWarnLowDisk, LOW_DISK_BYTES, type BigFoldersScan } from "./big-folders.js";

test("scanFolder: sizes add up the tree, deeper files count into their level-2 folder, skipped names left out", async () => {
  const root = await mkdtemp(join(tmpdir(), "bigf-test-"));
  try {
    await mkdir(join(root, "a", "b", "c", "d", "e"), { recursive: true });
    await writeFile(join(root, "a", "b", "c", "d", "e", "deep.bin"), Buffer.alloc(1000));
    await writeFile(join(root, "a", "one.bin"), Buffer.alloc(100));
    await mkdir(join(root, "small"));
    await writeFile(join(root, "small", "s.bin"), Buffer.alloc(10));
    await mkdir(join(root, "empty"));
    await mkdir(join(root, "Temp"));
    await writeFile(join(root, "Temp", "t.bin"), Buffer.alloc(5000));
    await writeFile(join(root, "top.bin"), Buffer.alloc(1));
    const r = await scanFolder({ label: "Root", path: root, skip: ["temp"] });
    assert.equal(r.name, "Root");
    assert.equal(r.bytes, 1111);
    assert.equal(r.partial, undefined);
    assert.deepEqual(r.children?.map((c) => [c.name, c.bytes]), [["a", 1100], ["small", 10]]);
    const c = r.children![0]!.children![0]!;
    assert.equal(c.name, "b");
    assert.equal(c.bytes, 1000);
    assert.equal(c.children, undefined, "level 3 is not kept (two levels below the root)");
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("scanFolder: keeps the largest few per level; a missing folder is size 0", async () => {
  const root = await mkdtemp(join(tmpdir(), "bigf-test-"));
  try {
    for (let i = 1; i <= 8; i++) {
      await mkdir(join(root, `f${i}`));
      await writeFile(join(root, `f${i}`, "x"), Buffer.alloc(i));
    }
    const r = await scanFolder({ label: "R", path: root }, { top: 3 });
    assert.deepEqual(r.children?.map((c) => c.name), ["f8", "f7", "f6"]);
    assert.equal(r.bytes, 36);
    assert.deepEqual(await scanFolder({ label: "Gone", path: join(root, "nope") }), { name: "Gone", bytes: 0 });
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("scanRoots: Windows places, Temp not counted twice", () => {
  const r = scanRoots("win32", { LOCALAPPDATA: "C:\\U\\AppData\\Local", APPDATA: "C:\\U\\AppData\\Roaming", ProgramData: "C:\\ProgramData" }, "C:\\U", "C:\\U\\AppData\\Local\\Temp");
  assert.deepEqual(r.map((x) => x.label), ["Temp", "AppData\\Local", "AppData\\Roaming", "ProgramData", "Home"]);
  assert.deepEqual(r.find((x) => x.label === "Home")?.skip, ["AppData"]);
  assert.deepEqual(r.find((x) => x.label === "AppData\\Local")?.skip, ["Temp"]);
  assert.deepEqual(scanRoots("linux", {}, "/h", "/tmp").map((x) => x.label), ["Temp", "~/.cache", "Home"]);
});

test("growingFast: names the sub-folder that grew, not every folder above it", () => {
  const GB = 1024 ** 3;
  const prev: BigFoldersScan = { at: "2026-12-01T00:00:00Z", ms: 1, roots: [{ name: "Temp", bytes: 2 * GB, children: [{ name: "kesher-x", bytes: 1 * GB }, { name: "other", bytes: 1 * GB }] }, { name: "Home", bytes: 10 * GB }] };
  const cur: BigFoldersScan = { at: "2026-12-01T06:00:00Z", ms: 1, roots: [{ name: "Temp", bytes: 12 * GB, children: [{ name: "kesher-x", bytes: 10 * GB }, { name: "other", bytes: 2 * GB }] }, { name: "Home", bytes: 10.5 * GB }] };
  const g = growingFast(prev, cur);
  assert.deepEqual(g.map((x) => [x.path, x.grewBytes / GB, x.hours]), [["Temp\\kesher-x", 9, 6], ["Temp\\other", 1, 6]]);
  assert.deepEqual(growingFast(undefined, cur), []);
});

test("growingFast: no growth line for a place cut off by the time limit in either scan", () => {
  const GB = 1024 ** 3;
  const full = (bytes: number, partial = false): BigFoldersScan => ({
    at: partial ? "2026-12-01T06:00:00Z" : "2026-12-01T00:00:00Z",
    ms: 1,
    roots: [
      { name: "Home", bytes, ...(partial ? { partial: true } : {}), children: [{ name: "Games", bytes: bytes - GB }] },
      { name: "Temp", bytes: 1 * GB },
    ],
  });
  // First scan cut off (28 GB seen), second got further (60 GB): the difference is coverage, not growth.
  assert.deepEqual(growingFast(full(28 * GB, true), { ...full(60 * GB), at: "2026-12-01T06:00:00Z" }), []);
  // Second scan cut off: same.
  assert.deepEqual(growingFast(full(28 * GB), full(60 * GB, true)), []);
  // Both complete: a real growth is still named (the sub-folder that holds most of it).
  const g = growingFast(full(28 * GB), { ...full(60 * GB), at: "2026-12-01T06:00:00Z" });
  assert.deepEqual(g.map((x) => x.path), ["Home\\Games"]);
});

test("scanBigFolders: reports progress before each place", async () => {
  const root = await mkdtemp(join(tmpdir(), "bigf-test-"));
  try {
    const seen: string[] = [];
    await scanBigFolders([{ label: "A", path: root }, { label: "B", path: root }], { maxMs: 5000, onProgress: (p) => seen.push(`${p.done}/${p.total} ${p.label}`) });
    assert.deepEqual(seen, ["0/2 A", "1/2 B"]);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("shouldWarnLowDisk: under 30 GB, at most every 12 hours", () => {
  const now = Date.parse("2026-12-01T12:00:00Z");
  assert.equal(shouldWarnLowDisk(LOW_DISK_BYTES + 1, undefined, now), false);
  assert.equal(shouldWarnLowDisk(LOW_DISK_BYTES - 1, undefined, now), true);
  assert.equal(shouldWarnLowDisk(0, now - 3_600_000, now), false);
  assert.equal(shouldWarnLowDisk(0, now - 13 * 3_600_000, now), true);
});

test("wholeDriveRoots: every top-level folder, ProgramData left out, the user's own home skipped under Users, none off Windows", async () => {
  const { wholeDriveRoots } = await import("./big-folders.js");
  const d = await mkdtemp(join(tmpdir(), "drive-test-"));
  try {
    for (const n of ["Windows", "Program Files", "Users", "ProgramData", "$Recycle.Bin"]) await mkdir(join(d, n));
    await writeFile(join(d, "pagefile.sys"), "x");
    const r = await wholeDriveRoots(d, "C:\\Users\\me", "win32");
    assert.deepEqual(r.map((x) => x.label).sort(), ["$Recycle.Bin", "Program Files", "Users (others)", "Windows"]);
    assert.ok(r.find((x) => x.label === "Users (others)")!.skip!.includes("me"));
    assert.deepEqual(await wholeDriveRoots(d, "/h", "linux"), []);
  } finally {
    await rm(d, { recursive: true, force: true });
  }
});

test("the drive-full alert opens the disk map: a path shape the phone app accepts from a notification", () => {
  assert.equal(DISK_ALERT_PATH, "#/health/disk");
  assert.match(DISK_ALERT_PATH, /^#\/[\w\-/]*$/);
});
