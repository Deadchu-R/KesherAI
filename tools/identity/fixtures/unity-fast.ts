/** Golden fixtures of Unity's fast path without a running editor, for tests/games_unity_fast.rs (K139). */
import { EventEmitter } from "node:events";
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { sceneActions, UnityFast } from "../../../packages/core/src/unity-fast.js";
import { addToManifest, argPath, createProjectArgs, findUnityEditors, parseCompilerMessages, parsePackageRef, warmEditorArgs } from "../../../packages/core/src/unity-hub.js";
import { writeGolden } from "../golden.mjs";

const cases: unknown[] = [];
const root = realpathSync(mkdtempSync(join(tmpdir(), "unity-fast-")));
const mask = (s: string) => s.replaceAll(root, "ROOT");
const said = async (fn: () => unknown) => {
  try {
    return mask(JSON.stringify((await fn()) ?? null));
  } catch (e) {
    return mask(`error: ${(e as Error).message}`);
  }
};

const templates = (v: string) => `Unity/Hub/Editor/${v}/Editor/Data/Resources/PackageManager/ProjectTemplates`;
const files: Array<[string, string]> = [
  ["Unity/Hub/Editor/6000.0.47f1/Editor/Unity", ""],
  [`${templates("6000.0.47f1")}/com.unity.template.3d-8.1.3.tgz`, ""],
  [`${templates("6000.0.47f1")}/com.unity.template.urp-blank-17.0.11.tgz`, ""],
  [`${templates("6000.0.47f1")}/com.unity.template.universal-2d-5.0.0.tgz`, ""],
  [`${templates("6000.0.47f1")}/com.unity.template.urp-blank-17.0.2.tgz`, ""],
  [`${templates("6000.0.47f1")}/readme.txt`, ""],
  ["Unity/Hub/Editor/2022.3.10f1/Editor/Unity", ""],
  ["Unity/Hub/Editor/notes/Editor/Unity", ""],
  ["more/6000.6.8f1/Editor/Unity", ""],
  ["by-hand/2023.1.1f1/Editor/Unity", ""],
  [".config/UnityHub/secondaryInstallPath.json", JSON.stringify(" ROOT/more ")],
  [".config/UnityHub/editors-v2.json", JSON.stringify({ data: [{ location: ["ROOT/by-hand/2023.1.1f1/Editor/Unity", "ROOT/none"] }] })],
  [".config/UnityHub/editors.json", JSON.stringify({ "6000.0.47f1": { version: "6000.0.47f1", location: "ROOT/by-hand/2023.1.1f1/Editor/Unity" } })],
  [".config/UnityHub/Templates/com.unity.template.mine.tgz", ""],
  ["Game/Assets/a.txt", ""],
  ["Game/ProjectSettings/ProjectVersion.txt", "m_EditorVersion: 2022.3.10f1\n"],
];
cases.push({ fn: "files", files });
for (const [rel, body] of files) {
  mkdirSync(dirname(join(root, rel)), { recursive: true });
  writeFileSync(join(root, rel), body.replaceAll("ROOT", root));
}
const places = { platform: "linux" as const, env: {}, home: root };
const editors = findUnityEditors(places);
cases.push({ fn: "editors", out: mask(JSON.stringify(editors)) });

let spawned: unknown;
const fast = new UnityFast({
  link: {} as never,
  editors: () => editors,
  spawn: (exe, args) => {
    spawned = { exe, args };
    const child = Object.assign(new EventEmitter(), { kill: () => undefined });
    mkdirSync(join(args[4]!, "Assets"), { recursive: true });
    queueMicrotask(() => child.emit("exit", 0));
    return child;
  },
  bridgeSource: async () => "link",
  allowed: () => true,
});
const names = ["", " a", "-a", "x".repeat(61), "a.b", "משחק 1", "Game", "New_game-2"];
for (const [name, parent, template, editor] of [
  ...names.map((n) => [n, "", "", ""]),
  ["B", "relative", "", ""],
  ["C", "ROOT/none", "", ""],
  ["D", "ROOT", "2d", "6000.0.47f1"],
  ["E", "ROOT/", "3d", "6000.0.47f1"],
  ["F", "ROOT", "com.unity.template.mine", "2022.3.10f1"],
  ["G", "ROOT", "", "2022.3.10f1"],
  ["H", "ROOT", "nothing", "6000.0.47f1"],
  ["I", "ROOT", "", "1.0"],
]) {
  spawned = undefined;
  const out = await said(async () => {
    const r = await fast.createProject({ name: name!, parent: parent!.replace("ROOT", root), template: template!, editor: editor! });
    return { path: r.path, version: r.version, template: r.template, ...(spawned as object) };
  });
  cases.push({ fn: "new", name, parent, template, editor, out });
}

for (const scripts of [
  [{ path: "Assets/A.cs", code: "x" }, { path: "Assets\\Shaders\\b.SHADER", code: "" }],
  [{ path: "Assets/A.png", code: "x" }],
  [{ path: "Packages/a.cs", code: "x" }],
  [{ path: "Assets/a.cs" }],
  [{ path: "Assets/a.cs", code: "é".repeat(300001) }],
  Array.from({ length: 21 }, (_, i) => ({ path: `Assets/${i}.cs`, code: "" })),
]) {
  // Each refusal comes before Unity is asked for anything; a good list reaches the missing link.
  const out = await said(() => fast.buildAndPreview({ project: join(root, "Game"), scripts: scripts as never }));
  cases.push({ fn: "scripts", scripts: scripts.map((s) => ((s as { code?: string }).code?.length ?? 0) > 1000 ? { path: s.path, long: 300001 } : s), out });
}

for (const list of [
  undefined,
  "x",
  Array.from({ length: 31 }, () => ({ type: "save_scene" })),
  [{ type: "open_scene", path: "Assets/Scenes/Main.unity" }, { type: "save_scene" }, { type: "save_scene", path: "Assets/b.unity" }],
  [{ type: "open_scene", path: "Assets/../x.unity" }],
  [{ type: "save_scene", path: 3 }],
  [{ type: "create_primitive" }],
  [{ type: "create_primitive", primitive: "sphere", name: "Ball (1)", components: ["A.B", true, null], position: [0, 1.5, -2], rotation: [1, 2] }],
  [{ type: "create_primitive", primitive: "Cone" }],
  [{ type: "create_primitive", components: ["a b"] }],
  [{ type: "create_primitive", components: "A", name: "bad/name" }],
  [null],
]) cases.push({ fn: "scene", ...(list === undefined ? {} : { list }), out: await said(() => sceneActions(list)) });

const log = ["Assets\\A.cs(1,2): warning CS0168: unused", "  Assets/B.cs(3,4): error CS1002: ; expected  ", "Assets/B.cs(3,4): error CS1002: again", "noise (1,2): error X: y", `C.cs(5,6): error CS1: ${"m".repeat(500)}`].join("\r\n");
cases.push({ fn: "compiler", log, max: 20, out: JSON.stringify(parseCompilerMessages(log)) });
cases.push({ fn: "compiler", log, max: 1, out: JSON.stringify(parseCompilerMessages(log, 1)) });

for (const ref of ["com.unity.cinemachine", " com.unity.cinemachine@3.1.2 ", "Com.x", "single", "a.b@", "a.b@1.0+x"]) cases.push({ fn: "ref", ref, out: JSON.stringify(parsePackageRef(ref) ?? null) });
for (const [manifest, id, version] of [
  ['{"dependencies":{"a.b":"1.0.0"},"x":[1,{},[]]}', "c.d", "2.0.0"],
  ['{"dependencies":{"a.b":"1.0.0"}}', "a.b", ""],
  ['{"dependencies":{"a.b":"1.0.0"}}', "a.b", "3.0.0"],
  ['{"scopedRegistries":[]}', "c.d", "1.0.0"],
  ['{"dependencies":{}}', "c.d", ""],
]) cases.push({ fn: "manifest", manifest, id, version, out: await said(() => addToManifest(manifest!, { [id!]: version! })) });

for (const path of ["/a/b/", "C:\\x\\", "C:\\", "/", "a//"]) cases.push({ fn: "arg", path, out: argPath(path) });
for (const dir of ["/home/a/My Game/", "C:\\Games\\G\\", "C:/Games/G"]) cases.push({ fn: "args", dir, out: JSON.stringify([createProjectArgs(dir, "/t.tgz"), warmEditorArgs(dir, 4000, "tok")]) });

rmSync(root, { recursive: true, force: true });
writeGolden("games-unity-fast", cases);
console.log(cases.length);
process.exit(0);
