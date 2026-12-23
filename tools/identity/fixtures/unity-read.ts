/** Golden fixtures of Unity's file-reading tools, for tests/games_unity_read.rs (K139). */
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { unityTools } from "../../../packages/core/src/unity-tools.js";
import { describeVfxGraph, readVfxGraph, unityVfxReadTools } from "../../../packages/core/src/unity-vfx-read.js";
import { writeGolden } from "../golden.mjs";

const doc = (id: string, body: string[]) => [`--- !u!114 &${id}`, "MonoBehaviour:", ...body].join("\n");
const vfx = [
  "%YAML 1.1",
  doc("10", ["  m_Name: VFXBasicSpawner", "  m_Label: 'Burst'", "  m_Data: {fileID: 0}", "  m_OutputFlowSlot:", "  - link:", "    - context: {fileID: 20}", "  - link:", "    - context: {fileID: 0}", "  m_Other: 1"]),
  doc("30", ["  m_Name: VFXQuadOutput", '  m_Label: "Sparks"', "  m_Data: {fileID: 99}"]),
  doc("20", ["  m_Name: VFXBasicInitialize", "  m_Data: {fileID: 99}"]),
  doc("25", ["  m_Name: VFXBasicUpdate", "  m_Data: {fileID: 99}"]),
  doc("-7", ["  m_Name: VFXBasicEvent", "  m_Label: OnPlay"]),
  doc("99", ["  capacity: 1024"]),
  doc("40", ["  m_ExposedName: Color", "  m_Exposed: 1"]),
  doc("41", ["  m_ExposedName: Hidden", "  m_Exposed: 0"]),
  doc("42", ["  m_Name: Something"]),
].join("\r\n");
const cases: unknown[] = [];
for (const yaml of [vfx, "", "%YAML 1.1\nnothing", doc("1", ["  m_ExposedName: A"])]) cases.push({ fn: "vfx", yaml, out: describeVfxGraph("Fire.vfx", readVfxGraph(yaml)) });

const files: Record<string, string> = {
  "Assets/Scripts/Player.cs": "class Player {}\n",
  "Assets/Scripts/long.cs": "é".repeat(9000),
  "Assets/a.shader": "x",
  "Assets/pic.png": "p",
  "Assets/.hidden/h.cs": "h",
  "Assets/Old~/o.cs": "o",
  "Assets/VFX/Fire.vfx": vfx,
  "Assets/VFX/Ice.VFX": "",
  "Assets/Main.unity": "u",
  "Packages/manifest.json": "{}",
};
const calls: Array<[string, Record<string, unknown>]> = [
  ["unity_list_scripts", {}],
  ["unity_list_scripts", { folder: "Assets/Scripts" }],
  ["unity_list_scripts", { folder: "Assets/None" }],
  ["unity_list_scripts", { folder: "Packages" }],
  ["unity_read_script", { path: "Assets/Scripts/Player.cs" }],
  ["unity_read_script", { path: "Assets\\Scripts\\long.cs" }],
  ["unity_read_script", { path: "Packages/manifest.json" }],
  ["unity_read_script", { path: "Assets/Main.unity" }],
  ["unity_read_script", { path: "Assets/none.cs" }],
  ["unity_read_script", { path: "Assets" }],
  ["unity_read_script", { path: "../x.cs" }],
  ["unity_vfx_read", {}],
  ["unity_vfx_read", { file: "Assets/VFX/Fire.vfx" }],
  ["unity_vfx_read", { file: "Assets\\VFX\\Ice.VFX" }],
  ["unity_vfx_read", { file: "Assets/VFX/None.vfx" }],
  ["unity_vfx_read", { file: "Assets/pic.png" }],
  ["unity_vfx_read", { file: "/etc/a.vfx" }],
  ["unity_vfx_read", { file: "Other/a.vfx" }],
];
const dir = mkdtempSync(join(tmpdir(), "unity-read-"));
for (const [rel, body] of Object.entries(files)) {
  mkdirSync(dirname(join(dir, rel)), { recursive: true });
  writeFileSync(join(dir, rel), body);
}
const tools = [...unityTools({ activeProject: dir } as never, dir, async () => ""), ...unityVfxReadTools(() => dir, () => undefined)];
for (const [tool, input] of calls) {
  let said: string;
  try {
    said = (await tools.find((t) => t.spec.name === tool)!.run(input, {} as never)).output;
  } catch (e) {
    said = (e as Error).message;
  }
  cases.push({ fn: "tool", tool, input, said });
}
rmSync(dir, { recursive: true, force: true });
cases.push({ fn: "files", files: Object.entries(files) });
writeGolden("games-unity-read", cases);
console.log(cases.length);
