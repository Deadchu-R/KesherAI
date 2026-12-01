import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, mkdir, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { readUnitySceneStats, sceneStats, sceneStatsLabel, clearUnitySceneStats, unityScriptIndex } from "./unity-scene-stats.js";

/** The head of a real Unity scene: the YAML header every .unity file starts with. */
const HEAD = "%YAML 1.1\n%TAG !u! tag:unity3d.com,2011:\n";

/** One document, the way a .unity file writes it. */
const doc = (cls: number, id: number, body: string, stripped = false) =>
  `--- !u!${cls} &${id}${stripped ? " stripped" : ""}\n${body}\n`;

const GO = (id: number, name: string) => doc(1, id, `GameObject:\n  m_Name: ${name}`);
const MB = (id: number, guid: string) => doc(114, id, `MonoBehaviour:\n  m_GameObject: {fileID: 1}\n  m_Script: {fileID: 11500000, guid: ${guid}, type: 3}`);

/** A small project: a scene, one script (with its .meta) and a prefab. */
async function project(scene: string, script?: [name: string, guid: string]): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), "stats-"));
  await mkdir(join(dir, "Assets", "Scenes"), { recursive: true });
  await writeFile(join(dir, "Assets", "Scenes", "Main.unity"), scene);
  if (script) {
    await mkdir(join(dir, "Assets", "Scripts"), { recursive: true });
    await writeFile(join(dir, "Assets", "Scripts", `${script[0]}.cs`), "public class X {}");
    await writeFile(join(dir, "Assets", "Scripts", `${script[0]}.cs.meta`), `fileFormatVersion: 2\nguid: ${script[1]}\nMonoImporter:\n  externalObjects: {}\n`);
  }
  return dir;
}

test("counts the documents of a scene", async () => {
  const dir = await project(
    HEAD +
    GO(100, "Player") + GO(200, "Enemy") +
    doc(108, 300, "Light:\n  m_Type: 1") +
    doc(20, 400, "Camera:\n  m_ClearFlags: 1") +
    doc(23, 500, "MeshRenderer:\n  m_Enabled: 1") +
    doc(137, 501, "SkinnedMeshRenderer:\n  m_Enabled: 1") +
    doc(218, 600, "Terrain:\n  m_Name: Ground") +
    doc(4, 700, "Transform:\n  m_LocalPosition: {x: 0, y: 0, z: 0}"));
  const s = await readUnitySceneStats(join(dir, "Assets", "Scenes", "Main.unity"), dir);
  assert.equal(s.gameObjects, 2);
  assert.equal(s.lights, 1);
  assert.equal(s.cameras, 1);
  assert.equal(s.renderers, 2, "MeshRenderer (23) and SkinnedMeshRenderer (137) both count");
  assert.equal(s.terrains, 1);
  assert.equal(s.documents, 8);
  assert.equal(s.empty, false);
});

test("counts placed prefabs and skips stripped documents", async () => {
  const dir = await project(
    HEAD +
    doc(1001, 900, "PrefabInstance:\n  m_SourcePrefab: {fileID: 100100000, guid: 0123456789abcdef0123456789abcdef, type: 3}") +
    GO(100, "Crate") +
    // the prefab's own objects expanded into the scene: no contents of their own here
    doc(1, 1000, "GameObject:\n  m_Name: Chair", true) +
    doc(4, 1001, "Transform:\n  m_Father: {fileID: 0}", true));
  const s = await readUnitySceneStats(join(dir, "Assets", "Scenes", "Main.unity"), dir);
  assert.equal(s.prefabs, 1);
  assert.equal(s.gameObjects, 1, "stripped documents are not counted");
  assert.equal(s.documents, 2);
});

test("an empty scene is one camera and one light only", async () => {
  const dir = await project(HEAD + doc(20, 1, "Camera:\n  m_ClearFlags: 1") + doc(108, 2, "Light:\n  m_Type: 1") + GO(3, "Nothing"));
  const s = await readUnitySceneStats(join(dir, "Assets", "Scenes", "Main.unity"), dir);
  assert.equal(s.empty, true);
  assert.equal(s.gameObjects, 1);

  // one camera, one light and something built: no longer empty
  const built = await project(HEAD + doc(20, 1, "Camera:\n  m_ClearFlags: 1") + doc(108, 2, "Light:\n  m_Type: 1") + GO(3, "Wall") + doc(23, 4, "MeshRenderer:\n  m_Enabled: 1"));
  const s2 = await readUnitySceneStats(join(built, "Assets", "Scenes", "Main.unity"), built);
  assert.equal(s2.empty, false);
});

test("resolves a MonoBehaviour's script through the project's .meta files", async () => {
  const guid = "89abcdef0123456789abcdef01234567";
  const dir = await project(HEAD + GO(100, "Player") + MB(101, guid) + MB(102, "ffffffffffffffffffffffffffffffff"), ["PlayerMove", guid]);
  const { map } = await unityScriptIndex(dir);
  const s = await readUnitySceneStats(join(dir, "Assets", "Scenes", "Main.unity"), dir, map);
  assert.equal(s.scripts, 2);
  assert.deepEqual(s.scriptPaths, ["Assets/Scripts/PlayerMove.cs"]);
  assert.equal(s.unresolvedScripts, 1, "the guid no .meta names");
});

test("sceneStats caches by path, mtime and size, and counts again after an edit", async () => {
  clearUnitySceneStats();
  const dir = await project(HEAD + GO(100, "A"));
  const file = join(dir, "Assets", "Scenes", "Main.unity");
  const first = await sceneStats(file, dir);
  assert.equal(first?.gameObjects, 1);
  assert.equal(await sceneStats(file, dir), first, "same file, same stats object (cached)");
  await writeFile(file, HEAD + GO(100, "A") + GO(200, "B"));
  const again = await sceneStats(file, dir);
  assert.notEqual(again, first, "the edit made it a different file");
  assert.equal(again?.gameObjects, 2);
  assert.equal(await sceneStats(join(dir, "Assets", "Scenes", "Nope.unity"), dir), undefined, "a missing file has no stats");
});

test("stops counting past 200k objects", async () => {
  const dir = await mkdtemp(join(tmpdir(), "stats-big-"));
  await mkdir(join(dir, "Assets"), { recursive: true });
  const file = join(dir, "Assets", "Big.unity");
  // 200,001 GameObjects: written as one line each, so the file stays small while the count is big.
  const parts = [HEAD];
  for (let i = 1; i <= 200_001; i++) parts.push(`--- !u!1 &${i}\nGameObject:\n  m_Name: g${i}\n`);
  await writeFile(file, parts.join(""));
  const s = await readUnitySceneStats(file, dir);
  assert.equal(s.truncated, true);
  assert.equal(s.documents, 200_000);
});

test("a missing or unreadable file gives an all-zero result", async () => {
  const s = await readUnitySceneStats("/definitely/not/here.unity", "/definitely/not");
  assert.equal(s.gameObjects, 0);
  assert.equal(s.documents, 0);
  assert.equal(s.empty, true);
});

test("sceneStatsLabel writes Hebrew or English", () => {
  const t = (he: string) => he;
  assert.equal(sceneStatsLabel(undefined, t), "");
  const empty = { gameObjects: 1, prefabs: 0, scripts: 0, lights: 1, cameras: 1, renderers: 0, terrains: 0, documents: 3, scriptPaths: [], unresolvedScripts: 0, truncated: false, empty: true };
  assert.equal(sceneStatsLabel(empty, t), "ריק");
  const full = { ...empty, empty: false, gameObjects: 12, prefabs: 3, scripts: 4, lights: 2, cameras: 1, documents: 40 };
  assert.equal(sceneStatsLabel(full, t), "12 אובייקטים · 3 פרפים · 4 סקריפטים · 2 אורות · 1 מצלמות");
});
