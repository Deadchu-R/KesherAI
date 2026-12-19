import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { applyMovesToScene, eulerOf, unityNum } from "./unity-moves-apply.js";
import { applyUnityMoves } from "./routes/unity-scene.js";
import { GameCheckpoints } from "./game-checkpoints.js";
import { readUnityScene, type UnityMove } from "./unity-scene.js";

const tf = (id: string, go: string, x: number) => `--- !u!4 &${id}
Transform:
  m_ObjectHideFlags: 0
  m_GameObject: {fileID: ${go}}
  serializedVersion: 2
  m_LocalRotation: {x: 0, y: 0, z: 0, w: 1}
  m_LocalPosition: {x: ${x}, y: 0, z: 0}
  m_LocalScale: {x: 1, y: 1, z: 1}
  m_ConstrainProportionsScale: 0
  m_Children: []
  m_Father: {fileID: 0}
  m_LocalEulerAnglesHint: {x: 0, y: 0, z: 0}
`;
const go = (id: string, t: string, name: string) => `--- !u!1 &${id}
GameObject:
  m_ObjectHideFlags: 0
  serializedVersion: 6
  m_Component:
  - component: {fileID: ${t}}
  m_Name: ${name}
  m_IsActive: 1
`;
const SCENE = `%YAML 1.1\n%TAG !u! tag:unity3d.com,2011:\n${go("10", "11", "Crate")}${tf("11", "10", 0)}${go("20", "21", "Barrel")}${tf("21", "20", 5)}`;
const half = Math.SQRT1_2;
const move = (id: string, name: string, fromX: number, toX: number): UnityMove => ({ id, name, from: { position: [fromX, 0, 0], rotation: [0, 0, 0, 1], scale: [1, 1, 1] }, to: { position: [toX, 1, 0], rotation: [0, half, 0, half], scale: [2, 2, 2] } });

test("moves are written to the scene's Transforms; one moved in Unity meanwhile and a prefab's stay as they are", () => {
  const r = applyMovesToScene(SCENE, [move("11", "Crate", 0, 3), move("21", "Barrel", 1, 9), move("5:6", "Tree", 0, 1)]);
  assert.deepEqual(r.applied, ["Crate"]);
  assert.deepEqual(r.clashes, ["Barrel"]);
  assert.deepEqual(r.left.map((m) => m.id), ["5:6"]);
  const objs = readUnityScene(r.text);
  const crate = objs.find((o) => o.name === "Crate")!, barrel = objs.find((o) => o.name === "Barrel")!;
  assert.deepEqual(crate.position, [3, 1, 0]);
  assert.deepEqual(crate.scale, [2, 2, 2]);
  assert.ok(Math.abs(crate.rotation[1]! - half) < 1e-6);
  assert.match(r.text, /m_LocalEulerAnglesHint: \{x: 0, y: 90, z: 0\}/);
  assert.deepEqual(barrel.position, [5, 0, 0]);
});

test("numbers as Unity writes them, and euler hints in its order", () => {
  assert.equal(unityNum(-0), "0");
  assert.equal(unityNum(0.1 + 0.2), "0.3");
  assert.deepEqual(eulerOf([0, 0, 0, 1]).map(Math.round), [0, 0, 0]);
  assert.deepEqual(eulerOf([half, 0, 0, half]).map(Math.round), [90, 0, 0]);
  assert.throws(() => applyMovesToScene("not yaml", []), /saved as text/);
});

test("with Unity closed the moves are applied after a checkpoint that restores the scene; with it open nothing is written", async () => {
  const root = await mkdtemp(join(tmpdir(), "kesher-apply-"));
  try {
    const project = join(root, "Game");
    await mkdir(join(project, "Assets"), { recursive: true });
    await mkdir(join(project, "ProjectSettings"), { recursive: true });
    await mkdir(join(project, "KesherAI"), { recursive: true });
    const scene = join(project, "Assets", "Main.unity");
    await writeFile(scene, SCENE);
    const pending = join(project, "KesherAI", "pending-moves.json");
    await writeFile(pending, JSON.stringify({ "Assets/Main.unity": [move("11", "Crate", 0, 3), move("5:6", "Tree", 0, 1)] }));
    const store = new GameCheckpoints(() => join(root, "store"));

    const open = await applyUnityMoves(project, "Assets/Main.unity", store, async () => true);
    assert.equal(open.editor, true);
    assert.equal(await readFile(scene, "utf8"), SCENE);

    const r = await applyUnityMoves(project, "Assets/Main.unity", store, async () => false);
    assert.equal(r.editor, false);
    assert.deepEqual(r.applied, ["Crate"]);
    assert.equal(r.waiting, 1);
    assert.deepEqual(readUnityScene(await readFile(scene, "utf8")).find((o) => o.name === "Crate")!.position, [3, 1, 0]);
    const left = JSON.parse(await readFile(pending, "utf8")) as Record<string, UnityMove[]>;
    assert.deepEqual(left["Assets/Main.unity"]!.map((m) => m.id), ["5:6"]);

    await store.restore(r.checkpoint!);
    assert.equal(await readFile(scene, "utf8"), SCENE);
    assert.equal((JSON.parse(await readFile(pending, "utf8")) as Record<string, UnityMove[]>)["Assets/Main.unity"]!.length, 2);

    await assert.rejects(applyUnityMoves(project, "Assets/Main.unity", undefined, async () => false), /Checkpoints are off/);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});
