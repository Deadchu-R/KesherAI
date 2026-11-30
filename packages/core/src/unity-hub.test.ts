import { test } from "node:test";
import assert from "node:assert/strict";
import { addToManifest, argPath, createProjectArgs, findUnityEditors, parseCompilerMessages, parsePackageRef, pickTemplate, templateKind, warmEditorArgs, type HubFs } from "./unity-hub.js";

/** A fake file system from a list of files (folders are implied). */
function fakeFs(files: Record<string, string>): HubFs {
  const norm = (p: string) => p.replace(/\\/g, "/").replace(/\/+$/, "");
  const all = Object.fromEntries(Object.entries(files).map(([k, v]) => [norm(k), v]));
  return {
    exists: (p) => norm(p) in all || Object.keys(all).some((k) => k.startsWith(`${norm(p)}/`)),
    readdir: (p) => [...new Set(Object.keys(all).filter((k) => k.startsWith(`${norm(p)}/`)).map((k) => k.slice(norm(p).length + 1).split("/")[0]!))],
    readFile: (p) => {
      const v = all[norm(p)];
      if (v === undefined) throw new Error("ENOENT");
      return v;
    },
  };
}

test("Windows: Hub editors (default + secondary + located) with their templates and the user's", () => {
  const T = "Editor/Data/Resources/PackageManager/ProjectTemplates";
  const fs = fakeFs({
    [`C:/Program Files/Unity/Hub/Editor/6000.6.8f1/Editor/Unity.exe`]: "",
    [`C:/Program Files/Unity/Hub/Editor/6000.6.8f1/${T}/com.unity.template.urp-blank-17.0.3.tgz`]: "",
    [`C:/Program Files/Unity/Hub/Editor/6000.6.8f1/${T}/com.unity.template.2d-urp-10.0.1.tgz`]: "",
    [`C:/Program Files/Unity/Hub/Editor/6000.6.8f1/${T}/com.unity.template.3d-9.1.0.tgz`]: "",
    [`C:/Program Files/Unity/Hub/Editor/6000.6.8f1/${T}/readme.txt`]: "",
    [`C:/Program Files/Unity/Hub/Editor/not-a-version/Editor/Unity.exe`]: "",
    "C:/Users/u/AppData/Roaming/UnityHub/secondaryInstallPath.json": JSON.stringify("D:\\Unity"),
    "D:/Unity/2022.3.10f1/Editor/Unity.exe": "",
    "C:/Users/u/AppData/Roaming/UnityHub/editors-v2.json": JSON.stringify({ schema_version: "v2", data: [{ version: "6000.0.47f1", location: ["E:\\Custom\\6000.0.47f1\\Editor\\Unity.exe"], manual: true }] }),
    "E:/Custom/6000.0.47f1/Editor/Unity.exe": "",
    "C:/Users/u/AppData/Roaming/UnityHub/Templates/com.unity.template.urp-blank-17.1.0.tgz": "",
  });
  const eds = findUnityEditors({ platform: "win32", env: { APPDATA: "C:\\Users\\u\\AppData\\Roaming", ProgramFiles: "C:\\Program Files" }, home: "C:\\Users\\u" }, fs);
  assert.deepEqual(eds.map((e) => e.version), ["6000.6.8f1", "6000.0.47f1", "2022.3.10f1"]);
  assert.equal(eds[0]!.exePath, "C:\\Program Files\\Unity\\Hub\\Editor\\6000.6.8f1\\Editor\\Unity.exe");
  const t = eds[0]!.templates;
  assert.deepEqual(t.map((x) => [x.id, x.kind]).sort(), [["com.unity.template.2d-urp", "2d"], ["com.unity.template.3d", "3d"], ["com.unity.template.urp-blank", "urp"], ["com.unity.template.urp-blank", "urp"]]);
  // URP prefers urp-blank, newest (the Hub download 17.1.0 over the editor's 17.0.3).
  assert.equal(pickTemplate(t)!.version, "17.1.0");
  assert.equal(pickTemplate(t, "2d")!.id, "com.unity.template.2d-urp");
  assert.equal(pickTemplate(t, "3d")!.id, "com.unity.template.3d");
  assert.equal(pickTemplate(t, "com.unity.template.hdrp-blank"), undefined);
});

test("macOS and Linux places", () => {
  const mac = fakeFs({
    "/Applications/Unity/Hub/Editor/6000.6.8f1/Unity.app/Contents/MacOS/Unity": "",
    "/Applications/Unity/Hub/Editor/6000.6.8f1/Unity.app/Contents/Resources/PackageManager/ProjectTemplates/com.unity.template.urp-blank-17.0.3.tgz": "",
  });
  const m = findUnityEditors({ platform: "darwin", env: {}, home: "/Users/u" }, mac);
  assert.equal(m[0]!.exePath, "/Applications/Unity/Hub/Editor/6000.6.8f1/Unity.app/Contents/MacOS/Unity");
  assert.equal(m[0]!.templates.length, 1);
  const lin = fakeFs({ "/home/u/Unity/Hub/Editor/6000.6.8f1/Editor/Unity": "", "/home/u/.config/UnityHub/Templates/com.unity.template.universal-2d-1.0.0.tgz": "" });
  const l = findUnityEditors({ platform: "linux", env: {}, home: "/home/u" }, lin);
  assert.equal(l[0]!.exePath, "/home/u/Unity/Hub/Editor/6000.6.8f1/Editor/Unity");
  assert.equal(l[0]!.templates[0]!.kind, "2d");
  assert.equal(templateKind("com.unity.template.universal"), "urp");
});

test("argument arrays: no shell, no trailing backslash before a quote", () => {
  assert.equal(argPath("C:\\Unity Projects\\Game\\"), "C:\\Unity Projects\\Game");
  assert.equal(argPath("C:\\"), "C:\\");
  assert.equal(argPath("/home/u/p/"), "/home/u/p");
  const a = createProjectArgs("C:\\Unity Projects\\My Game\\", "C:\\T\\com.unity.template.urp-blank-17.0.3.tgz");
  assert.deepEqual(a, ["-batchmode", "-nographics", "-quit", "-createProject", "C:\\Unity Projects\\My Game", "-cloneFromTemplate", "C:\\T\\com.unity.template.urp-blank-17.0.3.tgz", "-logFile", "C:\\Unity Projects\\My Game\\Logs\\init.log"]);
  assert.ok(a.every((x) => !/[\\/]$/.test(x)));
  const w = warmEditorArgs("/home/u/My Game", 51234, "abc");
  assert.deepEqual(w, ["-batchmode", "-projectPath", "/home/u/My Game", "-logFile", "/home/u/My Game/Logs/kesher-warm.log", "--kesher-port=51234", "--kesher-token=abc"]);
  assert.ok(!w.includes("-nographics"), "the warm editor renders screenshots");
});

test("compiler lines: errors first, each once, Windows slashes", () => {
  const log = [
    "Assets\\Scripts\\RotateCube.cs(12,5): error CS1002: ; expected",
    "Assets/Scripts/A.cs(3,1): warning CS0168: The variable 'x' is declared but never used",
    "Assets\\Scripts\\RotateCube.cs(12,5): error CS1002: ; expected",
    "Some other line",
  ].join("\r\n");
  const m = parseCompilerMessages(log);
  assert.equal(m.length, 2);
  assert.deepEqual(m[0], { file: "Assets/Scripts/RotateCube.cs", line: 12, column: 5, severity: "error", code: "CS1002", message: "; expected" });
  assert.equal(m[1]!.severity, "warning");
});

test("packages: ids checked, manifest edited before launch", () => {
  assert.deepEqual(parsePackageRef("com.unity.cinemachine@3.1.2"), { id: "com.unity.cinemachine", version: "3.1.2" });
  assert.equal(parsePackageRef("../evil"), undefined);
  assert.equal(parsePackageRef("com.unity.x; rm -rf /"), undefined);
  const out = JSON.parse(addToManifest(JSON.stringify({ dependencies: { "com.unity.ugui": "2.0.0" } }), { "com.unity.cinemachine": "3.1.2", "com.unity.ugui": "" })) as { dependencies: Record<string, string> };
  assert.deepEqual(out.dependencies, { "com.unity.ugui": "2.0.0", "com.unity.cinemachine": "3.1.2" });
  assert.throws(() => addToManifest("{}", { "com.unity.new": "" }), /version/);
});
