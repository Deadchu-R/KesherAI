import { test } from "node:test";
import assert from "node:assert/strict";
import { diskEnv, guardPath, GUARD_TEXT, inQuarantine, matchRule, recommend, riskOf, ELEVATED_TARGETS } from "./disk-rules.js";
import type { DiskIndex, IndexNode } from "./disk-index.js";

const E = diskEnv("win32", { SystemDrive: "C:", LOCALAPPDATA: "C:\\Users\\me\\AppData\\Local", APPDATA: "C:\\Users\\me\\AppData\\Roaming", SystemRoot: "C:\\Windows", ProgramData: "C:\\ProgramData" }, "C:\\Users\\me", "C:\\Users\\me\\AppData\\Local\\Temp");
const GB = 1024 ** 3;

test("guard: the never-delete list", () => {
  const no = (p: string, reason: string) => assert.deepEqual(guardPath(p, E), { ok: false, reason }, p);
  no("C:\\", "drive-root");
  no("C:\\Windows", "system");
  no("C:\\Windows\\System32\\drivers", "system");
  no("C:\\Windows\\WinSxS", "system");
  no("C:\\Program Files\\Git", "program-files");
  no("C:\\Program Files (x86)", "program-files");
  no("C:\\Users\\me", "home");
  no("C:\\Users\\me\\Documents", "user-folder");
  no("C:\\Users\\me\\Desktop", "user-folder");
  no("C:\\Users\\me\\AppData", "user-folder");
  no("C:\\Users\\me\\AppData\\Local", "user-folder");
  no("C:\\Users\\other\\Downloads\\a.zip", "user-folder");
  no("C:\\ProgramData", "user-folder");
  no("C:\\pagefile.sys", "system-file");
  no("C:\\System Volume Information", "system-file");
  no("relative\\dir", "not-absolute");
  no("C:\\Users\\me\\AppData\\Local\\Temp\\..\\..\\..\\..\\Windows", "not-absolute");
  no("C:\\Users\\me\\AppData\\Local\\Docker\\wsl\\data\\ext4.vhdx", "virtual-disk");
  no("D:\\VMs\\ubuntu.VHDX", "virtual-disk");
  no("C:\\Users\\me\\AppData\\Local\\Docker\\wsl\\data", "wsl-docker");
  no("C:\\Users\\me\\AppData\\Local\\Packages\\CanonicalGroupLimited.Ubuntu22.04LTS_79rhkp1fndgsc\\LocalState", "wsl-docker");
});

test("guard: caches and the known system places pass", () => {
  for (const p of ["C:\\Users\\me\\AppData\\Local\\Temp", "C:\\Users\\me\\AppData\\Local\\CrashDumps", "C:\\Users\\me\\Downloads\\old.exe", "D:\\Projects\\game\\Intermediate", "C:\\Windows\\Temp", "C:\\Windows\\SoftwareDistribution\\Download\\x"]) assert.deepEqual(guardPath(p, E), { ok: true }, p);
  assert.equal(guardPath("C:\\Windows\\Temp\\..\\System32", E).ok, false);
});

test("rules: known places get the right risk, reasons are in both languages", () => {
  assert.equal(matchRule("C:\\Users\\me\\AppData\\Local\\CrashDumps", "dir", E)?.id, "crash-dumps");
  assert.equal(matchRule("c:\\users\\me\\appdata\\local\\temp", "dir", E)?.id, "user-temp");
  assert.equal(matchRule("C:\\Windows\\SoftwareDistribution\\Download", "dir", E)?.id, "win-update-download");
  assert.equal(matchRule("C:\\Users\\me\\AppData\\Local\\Google\\Chrome\\User Data\\Default\\Cache", "dir", E)?.id, "browser-cache");
  assert.equal(matchRule("C:\\Users\\me\\AppData\\Local\\NVIDIA\\DXCache", "dir", E)?.id, "shader-cache");
  assert.equal(matchRule("D:\\g\\Intermediate", "dir", E)?.risk, "check");
  assert.equal(matchRule("D:\\g\\Intermediate", "file", E), undefined);
  assert.equal(matchRule("C:\\Users\\me\\AppData\\Local\\Docker\\wsl\\data\\ext4.vhdx", "file", E)?.risk, "never");
  assert.equal(matchRule("C:\\Users\\me\\Downloads\\setup.exe", "file", E, 10), undefined, "a new installer is left alone");
  assert.equal(matchRule("C:\\Users\\me\\Downloads\\setup.exe", "file", E, 90)?.id, "old-installer");
  assert.equal(matchRule("C:\\Users\\me\\Documents\\setup.exe", "file", E, 90), undefined);
});

test("rules: model, Unity and ComfyUI caches", () => {
  assert.equal(matchRule("C:\\Users\\me\\.cache\\huggingface", "dir", E)?.id, "hf-models");
  assert.equal(matchRule("C:\\Users\\me\\AppData\\Local\\Unity\\cache", "dir", E)?.id, "unity-global-cache");
  assert.equal(matchRule("D:\\ai\\ComfyUI\\output", "dir", E, 5), undefined, "new renders are left alone");
  assert.equal(matchRule("D:\\ai\\ComfyUI\\output", "dir", E, 40)?.id, "comfy-renders");
  assert.equal(matchRule("D:\\g\\Library", "dir", E), undefined, "a project's Library is never offered here");
});

test("risk of a browsed line: protected beats a rule; unknown is none", () => {
  assert.equal(riskOf("C:\\Windows\\WinSxS", "dir", E).risk, "never");
  assert.equal(riskOf("C:\\Users\\me\\Documents", "dir", E).protectedReason, "user-folder");
  assert.equal(riskOf("C:\\Users\\me\\Projects\\old", "dir", E).risk, "none");
  assert.equal(riskOf("C:\\Users\\me\\AppData\\Local\\CrashDumps", "dir", E).risk, "safe");
});

test("elevated targets are only the four known system places", () => {
  assert.deepEqual(ELEVATED_TARGETS.map((t) => t.id).sort(), ["win-memory-dmp", "win-minidump", "win-temp", "win-update-download"]);
});

const dir = (n: string, b: number, extra: Partial<IndexNode> = {}): IndexNode => ({ n, b, c: 1, ...extra });

test("recommend: safe first, sizes from the index, never for vhdx, small and protected-by-guard handled", () => {
  const old = Date.now() - 100 * 86_400_000;
  const tree = dir("C:\\", 100 * GB, {
    k: [
      dir("Windows", 30 * GB, { k: [dir("Temp", 2 * GB), dir("SoftwareDistribution", 4 * GB, { k: [dir("Download", 4 * GB)] }), dir("WinSxS", 20 * GB)] }),
      dir("Users", 50 * GB, {
        k: [dir("me", 50 * GB, {
          k: [
            dir("AppData", 20 * GB, { k: [dir("Local", 20 * GB, { k: [dir("CrashDumps", 3 * GB), dir("Temp", 5 * GB), dir("Docker", 12 * GB, { k: [dir("wsl", 12 * GB, { f: [{ n: "ext4.vhdx", b: 12 * GB, m: old }] })] })] })] }),
            dir("Downloads", 3 * GB, { f: [{ n: "setup.exe", b: 3 * GB, m: old }, { n: "tiny.exe", b: 1000, m: old }] }),
            dir("proj", 5 * GB, { k: [dir("node_modules", 4 * GB)] }),
          ],
        })],
      }),
    ],
  });
  const idx: DiskIndex = { at: "", ms: 1, root: "C:\\", engine: "walker", entries: 1, partial: false, tree };
  const recs = recommend(idx, E);
  assert.deepEqual(recs.map((r) => [r.ruleId, r.risk]), [["user-temp", "safe"], ["win-update-download", "safe"], ["crash-dumps", "safe"], ["win-temp", "safe"], ["node-modules", "check"], ["old-installer", "check"], ["winsxs", "never"], ["vhdx", "never"]]);
  assert.equal(recs.find((r) => r.ruleId === "win-temp")?.admin, true);
  assert.equal(recs.find((r) => r.ruleId === "vhdx")?.action, "advice");
  assert.ok(recs.every((r) => r.he && r.en));
  assert.ok(!recs.some((r) => r.path.endsWith("tiny.exe")), "under the size floor");
});

test("coding checkpoint stores: safe to delete after 7 days, else a check", () => {
  const p = "C:\\Users\\me\\.kesher\\checkpoints\\shared\\0123456789abcdef.git";
  assert.deepEqual([matchRule(p, "dir", E, 10)?.id, matchRule(p, "dir", E, 10)?.risk], ["checkpoint-store-old", "safe"]);
  assert.deepEqual([matchRule(p, "dir", E, 2)?.id, matchRule(p, "dir", E, 2)?.risk], ["checkpoint-store", "check"]);
  assert.equal(matchRule(p, "dir", E)?.risk, "check", "age unknown");
  assert.equal(matchRule("C:\\Users\\me\\.kesher\\checkpoints\\old-chat.git", "dir", E, 30)?.risk, "safe", "a store from before the shared layout");
});

test("quarantine: guarded, never recommended, still counted in the index", () => {
  assert.equal(inQuarantine("C:\\.kesher_trash\\abc\\node_modules"), true);
  assert.equal(inQuarantine("/Volumes/Data/.KESHER_TRASH"), true);
  assert.equal(inQuarantine("C:\\Users\\me\\kesher_trash"), false);
  assert.deepEqual(guardPath("C:\\.kesher_trash\\abc\\setup.exe", E), { ok: false, reason: "quarantine" });
  assert.equal(riskOf("C:\\.kesher_trash\\abc", "dir", E).protectedReason, "quarantine");
  assert.ok(GUARD_TEXT.quarantine.he && GUARD_TEXT.quarantine.en);
  const old = Date.now() - 100 * 86_400_000;
  const tree = dir("C:\\", 10 * GB, {
    k: [
      dir(".kesher_trash", 6 * GB, { k: [dir("id1", 6 * GB, { k: [dir("node_modules", 4 * GB)], f: [{ n: "setup.exe", b: 2 * GB, m: old }] })] }),
      dir("proj", 4 * GB, { k: [dir("node_modules", 4 * GB)] }),
    ],
  });
  const idx: DiskIndex = { at: "", ms: 1, root: "C:\\", engine: "walker", entries: 1, partial: false, tree };
  assert.deepEqual(recommend(idx, E).map((r) => r.path), ["C:\\proj\\node_modules"]);
});
