import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdir, mkdtemp, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { RequestLogGate, checkInstallerFile, checkUpdaterInstaller, installerRejectText, isUpdaterInstaller, type InstallerCheck, type InstallerFs } from "./host-guards.js";

test("a path is logged once per window and the remembered paths stay capped", () => {
  const g = new RequestLogGate(1000, 3);
  assert.equal(g.shouldLog("/a", 0), true);
  assert.equal(g.shouldLog("/a", 500), false);
  assert.equal(g.shouldLog("/a", 1500), true);
  for (let i = 0; i < 50; i++) g.shouldLog(`/x/${i}`, 2000 + i);
  assert.ok(g.size <= 3);
});

const sysTemp = "C:\\Users\\u\\AppData\\Local\\Temp";
const win = (file: unknown) => checkUpdaterInstaller(file, sysTemp, "win32");
const reason = (c: InstallerCheck) => (c.ok ? "ok" : c.reason);

test("data folder on C: the installer in the system temp's kesher-installer folder is allowed (Windows paths)", () => {
  assert.equal(reason(win(`${sysTemp}\\kesher-installer\\KesherAI-Setup-0.6.590.exe`)), "ok");
  assert.equal(reason(win(`c:\\users\\U\\appdata\\local\\temp\\KESHER-INSTALLER\\KesherAI-Setup-0.6.590.exe`)), "ok");
  assert.equal(reason(win(`${sysTemp}\\kesher-installer`)), "outside");
  assert.equal(reason(win(`${sysTemp}\\kesher-installer\\sub\\Setup.exe`)), "outside");
  assert.equal(reason(win(`${sysTemp}\\evil.exe`)), "outside");
});

test("data folder on E: only <letter>:\\KesherAI-data\\installers\\kesher-installer at a drive's root", () => {
  assert.equal(reason(win("E:\\KesherAI-data\\installers\\kesher-installer\\KesherAI-Setup-0.6.590.exe")), "ok");
  assert.equal(reason(win("e:/kesherai-data/installers/kesher-installer/KesherAI-Setup-0.6.590.exe")), "ok");
  // The same names deeper in some other folder are not the data drive's folder.
  assert.equal(reason(win("C:\\Users\\u\\Downloads\\KesherAI-data\\installers\\kesher-installer\\Setup.exe")), "outside");
  // The data drive's temp (where 0.6.588 downloaded) is not an installer folder.
  assert.equal(reason(win("E:\\KesherAI-data\\tmp\\kesher-installer\\Setup.exe")), "outside");
});

test("traversal, network, device and odd names are refused with their reason", () => {
  assert.equal(reason(win(`${sysTemp}\\kesher-installer\\..\\config.json`)), "outside");
  assert.equal(reason(win("E:\\KesherAI-data\\installers\\kesher-installer\\..\\..\\..\\Windows\\System32\\cmd.exe")), "outside");
  assert.equal(reason(win("E:\\KesherAI-data\\installers\\kesher-installer\\x\\..\\Setup.exe")), "ok");
  assert.equal(reason(win("\\\\server\\share\\KesherAI-data\\installers\\kesher-installer\\Setup.exe")), "network");
  assert.equal(reason(win("\\\\?\\E:\\KesherAI-data\\installers\\kesher-installer\\Setup.exe")), "network");
  assert.equal(reason(win("//./E:/KesherAI-data/installers/kesher-installer/Setup.exe")), "network");
  assert.equal(reason(win("\\KesherAI-data\\installers\\kesher-installer\\Setup.exe")), "relative");
  assert.equal(reason(win("relative\\Setup.exe")), "relative");
  assert.equal(reason(win("E:\\KesherAI-data\\installers\\kesher-installer\\Setup.exe:evil")), "bad-name");
  assert.equal(reason(win("E:\\KesherAI-data\\installers\\kesher-installer\\evil:x.exe")), "bad-name");
  assert.equal(reason(win("E:\\KesherAI-data\\installers\\kesher-installer\\Setup.exe.")), "bad-name");
  assert.equal(reason(win("E:\\KesherAI-data\\installers\\kesher-installer\\Setup.bat")), "bad-name");
  assert.equal(reason(win("E:\\KesherAI-data\\installers\\kesher-installer\\Set\0up.exe")), "not-a-path");
  assert.equal(reason(win(undefined)), "not-a-path");
  assert.equal(reason(win("")), "not-a-path");
});

test("POSIX paths: the temp folder and a mounted data drive", () => {
  const px = (file: string, platform: NodeJS.Platform = "linux") => reason(checkUpdaterInstaller(file, "/tmp", platform));
  assert.equal(px("/tmp/kesher-installer/KesherAI-0.6.590.AppImage"), "ok");
  assert.equal(px("/tmp/kesher-installer/kesherai_0.6.590_amd64.deb"), "ok");
  assert.equal(px("/tmp/KESHER-INSTALLER/KesherAI.deb"), "outside");
  assert.equal(px("/tmp/KESHER-INSTALLER/KesherAI.dmg", "darwin"), "ok");
  assert.equal(px("/mnt/data/KesherAI-data/installers/kesher-installer/KesherAI.AppImage"), "ok");
  assert.equal(px("/mnt/data/KesherAI-data/installers/kesher-installer/../../../etc/passwd"), "outside");
  assert.equal(px("/tmp/kesher-installer/run.sh"), "bad-name");
  assert.equal(px("tmp/kesher-installer/KesherAI.deb"), "relative");
  assert.equal(isUpdaterInstaller("/tmp/kesher-installer/KesherAI.deb", "/tmp", "linux"), true);
});

test("the file itself: missing, a symlink, or a folder link out of the installer folder is refused", async (t) => {
  if (process.platform === "win32") return t.skip("symlinks need admin rights on Windows");
  const root = await mkdtemp(join(tmpdir(), "kesher-guard-test-"));
  try {
    const dir = join(root, "kesher-installer");
    await mkdir(dir);
    const good = join(dir, "KesherAI.AppImage");
    await writeFile(good, "x");
    assert.deepEqual(await checkInstallerFile(good, root), { ok: true });
    assert.deepEqual(await checkInstallerFile(join(dir, "gone.AppImage"), root), { ok: false, reason: "missing" });
    // A link named like an installer, pointing at another program.
    const outside = join(root, "other.deb");
    await writeFile(outside, "x");
    await symlink(outside, join(dir, "Link.deb"));
    assert.deepEqual(await checkInstallerFile(join(dir, "Link.deb"), root), { ok: false, reason: "link" });
    // The installer folder of a data drive that is itself a link to somewhere else.
    const elsewhere = join(root, "elsewhere");
    await mkdir(elsewhere);
    await writeFile(join(elsewhere, "Setup.AppImage"), "x");
    const drive = join(root, "mnt", "KesherAI-data", "installers");
    await mkdir(drive, { recursive: true });
    await symlink(elsewhere, join(drive, "kesher-installer"));
    assert.deepEqual(await checkInstallerFile(join(drive, "kesher-installer", "Setup.AppImage"), root), { ok: false, reason: "link" });
    // A folder named like an installer.
    await mkdir(join(dir, "Folder.deb"));
    assert.deepEqual(await checkInstallerFile(join(dir, "Folder.deb"), root), { ok: false, reason: "link" });
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("a temp folder given in its short form still matches its real form (Windows 8.3 names)", async () => {
  const fs: InstallerFs = {
    lstat: async () => ({ isFile: () => true, isSymbolicLink: () => false }),
    realpath: async (p) => p.replace("SOMEON~1", "Some Long Name"),
  };
  const file = "C:\\Users\\SOMEON~1\\AppData\\Local\\Temp\\kesher-installer\\Setup.exe";
  assert.deepEqual(await checkInstallerFile(file, "C:\\Users\\SOMEON~1\\AppData\\Local\\Temp", "win32", fs), { ok: true });
});

test("the refusal text tells the real reason in Hebrew and English, and shows only the file's name", () => {
  const text = installerRejectText("outside", "C:\\Users\\someone\\Downloads\\Setup.exe");
  assert.match(text, /^העדכון לא הותקן: /);
  assert.match(text, /The update was not installed: Setup\.exe is not in the updates download folder/);
  assert.doesNotMatch(text, /someone|Downloads/);
  for (const r of ["not-a-path", "relative", "network", "outside", "bad-name", "missing", "link"] as const) assert.match(installerRejectText(r, undefined), / \/ The update was not installed: /);
});
