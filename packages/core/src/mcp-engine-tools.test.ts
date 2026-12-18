import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdir, mkdtemp, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { engineMcpTools } from "./mcp-engine-tools.js";
import { loadMaterialDoc } from "./material-graph-tool.js";

const UNITY = `%YAML 1.1
%TAG !u! tag:unity3d.com,2011:
--- !u!1 &100
GameObject:
  m_Component:
  - component: {fileID: 101}
  m_Name: Crate
--- !u!4 &101
Transform:
  m_GameObject: {fileID: 100}
  m_LocalRotation: {x: 0, y: 0, z: 0, w: 1}
  m_LocalPosition: {x: 2, y: 0, z: -1.5}
  m_LocalScale: {x: 1, y: 1, z: 1}
  m_Father: {fileID: 0}
--- !u!1 &200
GameObject:
  m_Component:
  - component: {fileID: 201}
  m_Name: Lid
--- !u!4 &201
Transform:
  m_GameObject: {fileID: 200}
  m_LocalRotation: {x: 0, y: 0, z: 0, w: 1}
  m_LocalPosition: {x: 0, y: 1, z: 0}
  m_LocalScale: {x: 1, y: 1, z: 1}
  m_Father: {fileID: 101}
`;

const TSCN = `[gd_scene format=3]

[node name="Level" type="Node3D"]

[node name="Arm" type="Node3D" parent="."]
transform = Transform3D(1, 0, 0, 0, 1, 0, 0, 0, 1, 2, 0, -1)

[node name="Hand" type="Node3D" parent="Arm"]
`;

const call = (name: string, args: Record<string, unknown>, tools = engineMcpTools()) => tools.find((t) => t.name === name)!.run(args, new AbortController().signal).then((r) => r[0]!.text);

test("kesher_read_scene reads Unity and Godot scenes as a tree, without the engine", async () => {
  const dir = await mkdtemp(join(tmpdir(), "kesher-engine-mcp-"));
  await writeFile(join(dir, "Main.unity"), UNITY);
  await writeFile(join(dir, "level.tscn"), TSCN);
  const unity = await call("kesher_read_scene", { path: join(dir, "Main.unity") });
  assert.match(unity, /Unity scene: 2 objects\.\n- Crate @ \(2, 0, -1\.5\)[^\n]*\n {2}- Lid @ \(0, 1, 0\)/);
  const godot = await call("kesher_read_scene", { path: join(dir, "level.tscn") });
  assert.match(godot, /- Level \(Node3D\)\n {2}- Arm \(Node3D\) @ \(2, 0, -1\)\n {4}- Hand \(Node3D\)/);
  await assert.rejects(call("kesher_read_scene", { path: "Main.unity" }), /full path/);
  await assert.rejects(call("kesher_read_scene", { path: join(dir, "notes.txt") }), /\.unity and \.tscn/);
});

test("kesher_index_assets lists a project's assets and filters them", async () => {
  const dir = await mkdtemp(join(tmpdir(), "kesher-engine-mcp-"));
  await mkdir(join(dir, "Assets", "Scenes"), { recursive: true });
  await writeFile(join(dir, "Assets", "Scenes", "Main.unity"), UNITY);
  await writeFile(join(dir, "Assets", "Rock.prefab"), "x");
  const all = await call("kesher_index_assets", { project: dir });
  assert.match(all, /^2 of 2 assets\./);
  assert.match(all, /Main\.unity/);
  const some = await call("kesher_index_assets", { project: dir, query: "ROCK" });
  assert.match(some, /^1 of 2 assets\./);
  assert.doesNotMatch(some, /Main\.unity/);
});

test("kesher_translate_material is offered only with the material module, and exports without writing", async () => {
  assert.deepEqual(engineMcpTools().map((t) => t.name), ["kesher_read_scene", "kesher_index_assets"]);
  const api = await loadMaterialDoc(join(import.meta.dirname, "../../../plugins/model-editor/ui/material-doc.js"));
  const tools = engineMcpTools({ materialDoc: async () => api });
  assert.ok(tools.some((t) => t.name === "kesher_translate_material"));
  const check = await call("kesher_translate_material", {}, tools);
  assert.match(check, /Graph: \d+ nodes/);
  const unity = await call("kesher_translate_material", { target: "unity", name: "Rock" }, tools);
  assert.match(unity, /Unity Shader Graph \(save as Rock\.shadergraph\)|Not exportable to Unity/);
});
