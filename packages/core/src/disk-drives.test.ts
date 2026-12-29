import { test } from "node:test";
import assert from "node:assert/strict";
import { driveIndexName, driveKey, drivesHolding, envForDrive, listDrives, pickDrive, type DriveProbe } from "./disk-drives.js";
import { diskEnv, guardPath, matchRule, UNIX_RULES } from "./disk-rules.js";

const W = diskEnv("win32", { SystemDrive: "C:", SystemRoot: "C:\\Windows" }, "C:\\Users\\me", "C:\\Temp");
const probe = (exists: string[], dirs: Record<string, string[]> = {}): DriveProbe => ({ exists: async (p) => exists.includes(p), list: async (d) => dirs[d] ?? [] });

test("windows: the system drive first, then the other letters that exist; keys are file-name safe", async () => {
  const d = await listDrives(W, probe(["C:\\", "D:\\", "E:\\", "A:\\"]));
  assert.deepEqual(d.map((x) => [x.root, x.key, x.system]), [["C:\\", "", true], ["D:\\", "d", false], ["E:\\", "e", false]]);
  assert.equal(driveIndexName(""), "disk-index.json");
  assert.equal(driveIndexName("d"), "disk-index-d.json");
  assert.equal(driveKey("/Volumes/My Data", diskEnv("darwin", {}, "/Users/me", "/tmp")), "volumes-mydata");
});

test("mac and linux: the home folder, then the mounted volumes (no hidden names, no boot volume link)", async () => {
  const M = diskEnv("darwin", {}, "/Users/me", "/tmp");
  const d = await listDrives(M, probe([], { "/Volumes": ["Macintosh HD", "Backup", ".hidden"] }));
  assert.deepEqual(d.map((x) => x.root), ["/Users/me", "/Volumes/Backup"]);
  const Lx = diskEnv("linux", {}, "/home/me", "/tmp");
  const l = await listDrives(Lx, probe([], { "/media/me": ["USB"], "/mnt": ["data"] }));
  assert.deepEqual(l.map((x) => x.root), ["/home/me", "/media/me/USB", "/mnt/data"]);
});

test("a request can only pick a listed drive; the guard protects the chosen drive's root", async () => {
  const drives = await listDrives(W, probe(["C:\\", "D:\\"]));
  assert.equal(pickDrive(drives, undefined)?.system, true);
  assert.equal(pickDrive(drives, "d:\\")?.root, "D:\\");
  assert.equal(pickDrive(drives, "d")?.root, "D:\\");
  assert.equal(pickDrive(drives, "Z:\\"), undefined);
  assert.equal(pickDrive(drives, "C:\\Windows"), undefined);
  const ed = envForDrive(W, "D:\\");
  assert.deepEqual(guardPath("D:\\", ed), { ok: false, reason: "drive-root" });
  assert.deepEqual(guardPath("D:\\Windows\\x", ed), { ok: false, reason: "system" });
  assert.deepEqual(guardPath("D:\\Games\\old", ed), { ok: true });
});

test("macOS / Linux rules apply on their own platform only, and system folders are protected", () => {
  const M = diskEnv("darwin", {}, "/Users/me", "/tmp");
  const Lx = diskEnv("linux", {}, "/home/me", "/tmp");
  assert.equal(matchRule("/Users/me/Library/Caches", "dir", M)?.id, "mac-caches");
  assert.equal(matchRule("/home/me/Library/Caches", "dir", Lx), undefined);
  assert.equal(matchRule("/home/me/.cache/huggingface", "dir", Lx)?.risk, "check");
  assert.equal(matchRule("/home/me/.cache/thumbnails", "dir", Lx)?.risk, "safe");
  assert.equal(matchRule("/home/me/.cache/google-chrome/Default/Cache", "dir", Lx)?.id, "linux-browser-cache");
  assert.equal(matchRule("/home/me/.cache", "dir", Lx), undefined, "the whole .cache is not a rule");
  assert.equal(matchRule("C:\\Users\\me\\Library\\Caches", "dir", W), undefined);
  assert.equal(guardPath("/Users/me/Library/Caches", M).ok, true);
  assert.deepEqual(guardPath("/Users/me/Library", M), { ok: false, reason: "user-folder" });
  assert.deepEqual(guardPath("/usr/lib", Lx), { ok: false, reason: "system" });
  assert.deepEqual(guardPath("/home/me/.cache", Lx), { ok: false, reason: "user-folder" });
  assert.ok(UNIX_RULES.every((r) => r.he && r.en));
});

test("drivesHolding: the system drive and the drives KesherAI's folders are on", () => {
  const win = { plat: "win32" as const, home: "C:\\Users\\me" };
  const d = (root: string, system = false) => ({ root, key: system ? "" : root[0]!.toLowerCase(), system, label: root.slice(0, 2) });
  const list = [d("C:\\", true), d("D:\\"), d("E:\\")];
  assert.deepEqual(drivesHolding(list, ["C:\\Users\\me\\.kesher", "e:\\KesherAI-data", undefined], win).map((x) => x.root), ["C:\\", "E:\\"]);
  assert.deepEqual(drivesHolding(list, [], win).map((x) => x.root), ["C:\\"]);
  const lin = { plat: "linux" as const, home: "/home/me" };
  const vols = [{ root: "/home/me", key: "", system: true, label: "me" }, { root: "/mnt/data", key: "mnt-data", system: false, label: "data" }, { root: "/mnt/other", key: "mnt-other", system: false, label: "other" }];
  assert.deepEqual(drivesHolding(vols, ["/mnt/data/worktrees"], lin).map((x) => x.root), ["/home/me", "/mnt/data"]);
  assert.deepEqual(drivesHolding(vols, ["/mnt/data"], lin).map((x) => x.root), ["/home/me", "/mnt/data"]);
});
