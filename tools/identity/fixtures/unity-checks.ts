/** Golden fixtures of the Unity checks for tests/unity_checks.rs (K140): made-up projects written to a temp folder. */
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { checkUnityProject, describeUnityCheck, guidRefs, isBuiltinGuid, metaGuid } from "../../../packages/core/src/unity-project-check.js";
import { checkMetaFiles, describeMetaCheck } from "../../../packages/core/src/unity-meta-check.js";
import { checkBuildScenes, describeBuildScenes, parseBuildScenes } from "../../../packages/core/src/unity-build-scenes-check.js";
import { writeGolden } from "../golden.mjs";

const cases: unknown[] = [];
const add = (fn: string, input: unknown, out: unknown) => cases.push({ fn, in: input, out: out ?? null });

const g = (c: string) => c.repeat(32);
for (const text of ["", `guid: ${g("A")}`, `x\nguid:${g("b")}\r\n`, `  guid: ${g("b")}`, `guid: ${g("b")}0`, `guid:\n ${g("c")}`, "guid: short"]) add("metaGuid", { text }, metaGuid(text));
for (const guid of [g("0"), `${"0".repeat(16)}e${"0".repeat(15)}`, `${"0".repeat(16)}f${"0".repeat(15)}`, g("a")]) add("builtin", { guid }, isBuiltinGuid(guid));
for (const text of [
  `%YAML\n  m_Script: {fileID: 1, guid: ${g("a")}, type: 3}\n  m_Script: {fileID: 1, guid: ${g("A")}, type: 3}\n  - {fileID: 2, guid: ${g("a")}}\n  - target: {guid: ${g("b")}} {guid: ${g("c")}}\n`,
  `m_Mat: {xguid: ${g("a")}}\nm_Mat: {guid: ${g("a")}, guid: ${g("d")}}\r\nm: {guid: ${g("e")}\nn: {guid:\n${g("f")}}\n  text m: {guid: ${g("b")}}`,
]) add("guidRefs", { text }, guidRefs(text));

const settings = (eol: string) => ["%YAML 1.1", "EditorBuildSettings:", "  m_Scenes:", "  - enabled: 1", "    path: Assets/a.unity", `    guid: ${g("a")}`, "  - enabled: 0", '    path: "Assets/b.unity"', "  - enabled: 1", "    path: Assets/gone.unity", "  - enabled: 1", "    path: Assets/a.unity", "  - enabled: 1", "    path: ../out.unity", "  - enabled: 1", "    path: ", "  m_configObjects: {}", "  - path: not.unity", ""].join(eol);
for (const text of ["", "  m_Scenes: []\n", settings("\n"), settings("\r\n")]) add("buildScenes", { text }, parseBuildScenes(text));

const scene = `%YAML 1.1\n  m_Script: {guid: ${g("a")}}\n  m_Script: {guid: ${g("9")}}\n  m_Script: {guid: ${g("9")}}\n  - {guid: ${g("8")}}\n  m: {guid: ${g("0")}}\n`;
const projects: Array<Record<string, string>> = [
  {},
  { "Assets/a.cs": "", "Assets/a.cs.meta": `guid: ${g("a")}\n`, "Assets/a.unity": scene, "Assets/a.unity.meta": `guid: ${g("1")}\n`, "Assets/b.unity": "binary", "ProjectSettings/ProjectVersion.txt": "v", "ProjectSettings/EditorBuildSettings.asset": settings("\n") },
  { "Assets/Sub/x.prefab": scene, "Assets/gone.png.meta": `guid: ${g("2")}\n`, "Assets/copy.meta": `guid: ${g("2")}\n`, "Assets/.hidden/h.unity": "%YAML", "Assets/t~/t.unity": "%YAML", "Assets/Z.unity": "%YAML", "Assets/n.tmp": "", "Packages/com.x/r.cs": "", "Packages/com.x/r.cs.meta": `guid: ${g("9")}\n`, "Packages/manifest.json": "{}", "Library/PackageCache/p/q.meta": `guid: ${g("8")}\n`, "ProjectSettings/ProjectVersion.txt": "v" },
  { "Assets/ok.unity": "%YAML", "Assets/ok.unity.meta": `guid: ${g("3")}`, "ProjectSettings/ProjectVersion.txt": "v", "ProjectSettings/EditorBuildSettings.asset": "  m_Scenes:\n  - enabled: 1\n    path: Assets/ok.unity\n" },
  Object.fromEntries(Array.from({ length: 45 }, (_, i) => [`Assets/s${i}.unity`, `%YAML\n m: {guid: ${g("7")}}`])),
];
for (const files of projects) {
  const root = mkdtempSync(join(tmpdir(), "kesher-unity-"));
  for (const [path, text] of Object.entries(files)) {
    mkdirSync(dirname(join(root, path)), { recursive: true });
    writeFileSync(join(root, path), text);
  }
  const run = async <T>(check: () => Promise<T>, say: (r: T) => string) => check().then((r) => [r, say(r)], (e: Error) => ({ error: e.message }));
  add("project", { files }, [await run(() => checkUnityProject(root), describeUnityCheck), await run(() => checkMetaFiles(root), describeMetaCheck), await run(() => checkBuildScenes(root), describeBuildScenes)]);
  rmSync(root, { recursive: true, force: true });
}
writeGolden("unity-checks", cases);
