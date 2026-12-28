/** Golden cases for game_inspect.rs (K67): the Unity YAML and Godot .tscn inspector readers. Made-up data only. */
import { readGodotInspector, readUnityInspector } from "../../../packages/core/src/game-inspector.js";
import { writeGolden } from "../golden.mjs";

const GUID = "0123456789abcdef0123456789abcdef";

/** Lines the random files are put together from: the shapes the readers look for, and near misses. */
const UNITY = [
  "--- !u!1 &1", "--- !u!4 &2", "--- !u!114 &3", "--- !u!224 &5", "--- !u!1001 &6", "--- !u!21 &-7", "--- !u!1 &1 stripped", "--- !u!999 &8", "--- !u!x &9", "--- !u!1660057539 &10",
  "GameObject:", "  m_Component:", "  - component: {fileID: 2}", "  - component: {fileID: 3}", "  - component: {fileID:", "3}", "  m_Name: Player", "  m_Name:", "  m_Name: \u00a0שחקן\ufeff", "  m_Name: \u0085x\u0085",
  "  m_GameObject: {fileID: 1}", "  m_GameObject: {fileID: 0}", "  m_Father: {fileID: 2}", "  m_Father: {fileID: 0}", "  m_Script: {fileID: 11500000, guid: " + GUID + ", type: 3}",
  "  speed: 5", "  speed:   ", "  list:", "  - a", "  - b", "    c: 1", "  color: {r: 1, g: 0, b: 0, a: 1}", "  ref: {fileID: 5}", "  text: |", "  folded: >", "  arr: []", "  no:space", "   three: 1",
  "    - target: {fileID: 1, guid: " + GUID + "}", "    - target: {", "    - target:", "}", "      propertyPath: m_Name", "      propertyPath: m_LocalPosition.x", "      propertyPath:",
  "      value: Copy", "      value:", "      value: 1.5  ", "  m_SourcePrefab: {fileID: 100100000, guid: " + GUID + "}", "",
];
const GODOT = [
  "[gd_scene load_steps=2 format=3]", "[gd_resource type=\"Environment\" format=3]", "[ext_resource type=\"Script\" path=\"res://a.gd\" id=\"1_a\"]", "[ext_resource type=\"PackedScene\" path=\"res://b.tscn\" id=\"2\"]",
  "[sub_resource type=\"BoxMesh\" id=\"BoxMesh_1\"]", "[sub_resource]", "[resource]", "[node name=\"Root\" type=\"Node3D\"]", "[node name=\"A \\\"q\\\"\" parent=\".\"]", "[node name=\"B\" parent=\"A/C\" instance=ExtResource(\"2\")]",
  "[node]", "[node xname=\"n\" name=\"\"]", "[connection signal=\"s\"]", "[node name=\"open", "  [node name=\"indented\"]", "[node name=\"W\"] \u00a0",
  "position = Vector3(1, -2.5, 3e-2)", "c = color(1,1,1,1)", "v = Vector5(1)", "n = -12", "n=1.", "b = true", "t = \"hi \\\" there\"", "t = \"open", "s = \"a\" \"b\"",
  "script = ExtResource(\"1_a\")", "script = ExtResource(\"nope\")", "bones/0/name = \"x\"", "arr = [", "1, 2,", "]", "= 3", "long = \"" + "a".repeat(320) + "\"", "w = " + "ש".repeat(299) + "  \u00a0", "e =", "",
];

/** A small seeded generator, so the file is the same every time. */
let seed = 7;
const rand = (n: number) => (seed = (seed * 48271) % 2147483647) % n;

async function main(): Promise<void> {
  const cases: unknown[] = [];
  const add = (engine: "unity" | "godot", text: string) => {
    let out: unknown;
    try {
      out = JSON.stringify((engine === "unity" ? readUnityInspector : readGodotInspector)(text));
    } catch {
      out = null;
    }
    cases.push({ engine, text, out });
  };
  const HEAD = "%YAML 1.1\n%TAG !u! tag:unity3d.com,2011:\n";
  add("unity", "plain text");
  add("unity", "%YAML 1.1\nno documents");
  add("unity", "\ufeff" + HEAD + "--- !u!1 &1\n");
  add("unity", HEAD + UNITY.join("\n"));
  add("unity", HEAD + "--- !u!1 &1\nGameObject:\n  - component: {fileID: 3}\n  - component: {fileID: 3}\n--- !u!114 &3\nMonoBehaviour:\n  a: 1\n--- !u!114 &3\nMonoBehaviour:\n  b: 2\n");
  add("unity", HEAD + "--- !u!1001 &6\n" + Array.from({ length: 302 }, (_, i) => `    - target: {fileID: ${i}}\n      propertyPath: ${i === 301 ? "m_Name" : `p${i}`}\n      value: v${i}\n`).join(""));
  add("unity", HEAD + "--- !u!21 &1\nMaterial:\n  long: " + "x".repeat(500) + "\n  longer: " + "x".repeat(501) + "\n");
  add("godot", "hello");
  add("godot", "[gd_scenery]\n");
  add("godot", GODOT.join("\n"));
  for (let i = 0; i < 120; i++) {
    for (const [engine, from, head] of [["unity", UNITY, HEAD + "--- !u!1 &1\n"], ["godot", GODOT, "[gd_scene format=3]\n"]] as const) {
      const lines = Array.from({ length: 3 + rand(25) }, () => from[rand(from.length)]!);
      add(engine, head + lines.join(rand(4) === 0 ? "\r\n" : "\n"));
    }
  }
  writeGolden("game-inspector", cases);
}

void main();
