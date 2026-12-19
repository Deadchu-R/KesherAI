import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { GameCheckpoints } from "./game-checkpoints.js";
import { applyMovesToScene, applyPendingMoves } from "./unity-moves-apply.js";
import type { UnityMove } from "./unity-scene.js";

const SCENE = `%YAML 1.1
%TAG !u! tag:unity3d.com,2011:
--- !u!1 &100
GameObject:
  m_Name: Door
--- !u!4 &101
Transform:
  m_GameObject: {fileID: 100}
  m_LocalRotation: {x: 0, y: 0, z: 0, w: 1}
  m_LocalPosition: {x: 1, y: 0, z: 0}
  m_LocalScale: {x: 1, y: 1, z: 1}
--- !u!4 &201
Transform:
  m_GameObject: {fileID: 200}
  m_LocalRotation: {x: 0, y: 0, z: 0, w: 1}
  m_LocalPosition: {x: 5, y: 0, z: 0}
  m_LocalScale: {x: 1, y: 1, z: 1}
`;

const still = { rotation: [0, 0, 0, 1], scale: [1, 1, 1] };
const door: UnityMove = { id: "101", name: "Door", from: { position: [1, 0, 0], ...still }, to: { position: [2, 3, -4], rotation: [0, 0.7071, 0, 0.7071], scale: [2, 2, 2] } };
const moved: UnityMove = { id: "201", name: "Wall", from: { position: [0, 0, 0], ...still }, to: { position: [9, 9, 9], ...still } };
const prefab: UnityMove = { id: "300:400", name: "Tree", from: { position: [0, 0, 0], ...still }, to: { position: [1, 1, 1], ...still } };

test("applyMovesToScene writes a scene's own Transform, keeps Unity's place on a clash and leaves prefab moves waiting", () => {
  const got = applyMovesToScene(SCENE, [door, moved, prefab]);
  assert.equal(got.done, 1);
  assert.deepEqual(got.clashes, ["Wall"]);
  assert.deepEqual(got.left.map((m) => m.id), ["300:400"]);
  assert.match(got.text, /&101\nTransform:\n {2}m_GameObject: \{fileID: 100\}\n {2}m_LocalRotation: \{x: 0, y: 0\.7071, z: 0, w: 0\.7071\}\n {2}m_LocalPosition: \{x: 2, y: 3, z: -4\}\n {2}m_LocalScale: \{x: 2, y: 2, z: 2\}/);
  assert.match(got.text, /m_LocalPosition: \{x: 5, y: 0, z: 0\}/);
  assert.equal(applyMovesToScene(SCENE, [prefab]).text, SCENE);
});

test("applyPendingMoves with Unity closed: checkpoint first, scene written, the checkpoint restores both files", async () => {
  const root = await mkdtemp(join(tmpdir(), "kesher-moves-"));
  try {
    const dir = join(root, "Game");
    await mkdir(join(dir, "Assets"), { recursive: true });
    await mkdir(join(dir, "KesherAI"), { recursive: true });
    const scene = join(dir, "Assets", "Main.unity");
    const pending = join(dir, "KesherAI", "pending-moves.json");
    await writeFile(scene, SCENE);
    const waiting = JSON.stringify({ "Assets/Main.unity": [door, prefab] });
    await writeFile(pending, waiting);
    const checkpoints = new GameCheckpoints(() => join(root, "store"));

    const open = await applyPendingMoves(dir, "Assets/Main.unity", { checkpoints, editorOpen: async () => true });
    assert.equal(open.mode, "editor");
    assert.equal(await readFile(scene, "utf8"), SCENE);

    const r = await applyPendingMoves(dir, "Assets/Main.unity", { checkpoints, editorOpen: async () => false });
    assert.equal(r.mode, "applied");
    assert.equal(r.done, 1);
    assert.equal(r.waiting, 1);
    assert.ok(r.checkpoint);
    assert.match(r.message.he, /הזזות/);
    assert.match(await readFile(scene, "utf8"), /m_LocalPosition: \{x: 2, y: 3, z: -4\}/);
    assert.deepEqual(JSON.parse(await readFile(pending, "utf8"))["Assets/Main.unity"].map((m: UnityMove) => m.id), ["300:400"]);

    await checkpoints.restore(r.checkpoint!);
    assert.equal(await readFile(scene, "utf8"), SCENE);
    assert.equal(await readFile(pending, "utf8"), waiting);

    const none = await applyPendingMoves(dir, "Assets/Other.unity", { checkpoints, editorOpen: async () => false });
    assert.equal(none.mode, "nothing");
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});
