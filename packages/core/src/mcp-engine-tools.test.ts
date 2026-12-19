import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdir, mkdtemp, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { engineMcpTools } from "./mcp-engine-tools.js";
import { loadMaterialDoc } from "./material-graph-tool.js";
import { unitySceneOf } from "./routes/unity-scene.js";

const MATERIAL_DOC = fileURLToPath(new URL("../../../plugins/model-editor/ui/material-doc.js", import.meta.url));
const tool = (name: string, materialDoc?: () => ReturnType<typeof loadMaterialDoc>) => engineMcpTools({ unityScene: unitySceneOf, materialDoc }).find((t) => t.name === name)!;
const call = async (name: string, args: Record<string, unknown>, materialDoc?: () => ReturnType<typeof loadMaterialDoc>) =>
  (await tool(name, materialDoc).run(args, new AbortController().signal))[0]!.text;

const SCENE = `%YAML 1.1
%TAG !u! tag:unity3d.com,2011:
--- !u!1 &100
GameObject:
  m_Name: Player
  m_IsActive: 1
--- !u!4 &101
Transform:
  m_GameObject: {fileID: 100}
  m_LocalRotation: {x: 0, y: 0, z: 0, w: 1}
  m_LocalPosition: {x: 1, y: 2, z: 3}
  m_LocalScale: {x: 1, y: 1, z: 1}
  m_Father: {fileID: 0}
`;

test("kesher_read_scene reads a Unity scene and a Godot scene from their files", async () => {
  const dir = await mkdtemp(join(tmpdir(), "kesher-engine-mcp-"));
  await mkdir(join(dir, "ProjectSettings"), { recursive: true });
  await mkdir(join(dir, "Assets", "Scenes"), { recursive: true });
  await writeFile(join(dir, "Assets", "Scenes", "Main.unity"), SCENE);
  const unity = await call("kesher_read_scene", { path: join(dir, "Assets", "Scenes", "Main.unity") });
  assert.match(unity, /Unity unity Assets\/Scenes\/Main\.unity/);
  assert.match(unity, /- Player \(id 101\) pos 1,2,3/);

  await writeFile(join(dir, "level.tscn"), `[gd_scene format=3]\n\n[node name="Level" type="Node3D"]\n\n[node name="Box" type="MeshInstance3D" parent="."]\ntransform = Transform3D(1, 0, 0, 0, 1, 0, 0, 0, 1, 4, 5, 6)\n`);
  const godot = await call("kesher_read_scene", { path: join(dir, "level.tscn") });
  assert.match(godot, /2 nodes/);
  assert.match(godot, /- Level \(Node3D\)/);
  assert.match(godot, / {2}- Box \(MeshInstance3D\) pos 4,5,6/);

  await assert.rejects(tool("kesher_read_scene").run({ path: "Main.unity" }, new AbortController().signal), /full path/);
  await assert.rejects(tool("kesher_read_scene").run({ path: join(dir, "notes.txt") }, new AbortController().signal), /\.unity, \.prefab and \.tscn/);
});

test("kesher_index_assets lists a project's assets with their kinds and a filter", async () => {
  const dir = await mkdtemp(join(tmpdir(), "kesher-engine-idx-"));
  await mkdir(join(dir, "Assets", "Prefabs"), { recursive: true });
  await writeFile(join(dir, "Assets", "Prefabs", "Enemy.prefab"), "x");
  await writeFile(join(dir, "Assets", "Main.unity"), "x");
  const all = await call("kesher_index_assets", { project: dir });
  assert.match(all, /^2 assets in /);
  assert.match(all, /Assets\/Prefabs\/Enemy\.prefab — /);
  const some = await call("kesher_index_assets", { project: dir, filter: "enemy" });
  assert.match(some, /^1 assets matching "enemy"/);
  await assert.rejects(tool("kesher_index_assets").run({ project: join(dir, "missing") }, new AbortController().signal), /No such folder/);
});

test("kesher_translate_material makes a Unity Shader Graph and an Unreal command from ops", async () => {
  const load = () => loadMaterialDoc(MATERIAL_DOC);
  const ops = [{ op: "add", cls: "Float", id: "r", props: { value: 0.7 } }, { op: "connect", from: "r", to: "out", in: "Roughness" }];
  const unity = await call("kesher_translate_material", { target: "unity", name: "Rock", ops }, load);
  assert.match(unity, /Unity Shader Graph \(save as Rock\.shadergraph\)/);
  const unreal = await call("kesher_translate_material", { target: "unreal", ops, unreal_path: "/Game/M_Rock" }, load);
  assert.match(unreal, /Unreal material command/);
  await assert.rejects(tool("kesher_translate_material").run({ target: "unity", ops }, new AbortController().signal), /3D editor plugin/);
  await assert.rejects(tool("kesher_translate_material", load).run({ target: "unity" }, new AbortController().signal), /Give `graph` or `ops`/);
});
