import assert from "node:assert/strict";
import { test } from "node:test";
import { unityToUnrealLayout, unrealToUnityLayout } from "./scene-layout.js";
import { readUnityScene } from "./unity-scene.js";

test("Unity YAML becomes Unreal stand-in actors with world coordinates and parent IDs", () => {
  const yaml = `%YAML 1.1
--- !u!1 &100
GameObject:
  m_Name: Room
--- !u!4 &101
Transform:
  m_GameObject: {fileID: 100}
  m_LocalPosition: {x: 2, y: 3, z: 4}
  m_LocalScale: {x: 2, y: 3, z: 4}
  m_Father: {fileID: 0}
--- !u!1 &200
GameObject:
  m_Name: Door
--- !u!4 &201
Transform:
  m_GameObject: {fileID: 200}
  m_LocalPosition: {x: 1, y: 1, z: 1}
  m_Father: {fileID: 101}
`;
  assert.deepEqual(unityToUnrealLayout(yaml, "/Game/Maps/Room"), {
    path: "/Game/Maps/Room",
    actors: [
      { id: "101", name: "Room", class: "Actor", position: [400, 200, 300], rotation: [0, 0, 0, 1], scale: [4, 2, 3] },
      { id: "201", name: "Door", class: "Actor", parent: "101", position: [800, 400, 600], rotation: [0, 0, 0, 1], scale: [4, 2, 3] },
    ],
  });
});

test("Unreal stand-in world transforms become a new Unity placeholder scene", () => {
  const yaml = unrealToUnityLayout({
    path: "/Game/Maps/Room",
    actors: [{ id: "A", name: "Door: East", class: "Actor", position: [400, 200, 300], rotation: [0, 0, 0.6, 0.8], scale: [4, 2, 3] }],
  });
  const [object] = readUnityScene(yaml);
  assert.equal(object?.name, "Door: East");
  assert.deepEqual(object?.position, [2, 3, 4]);
  assert.deepEqual(object?.rotation, [0, 0.6, 0, 0.8]);
  assert.deepEqual(object?.scale, [2, 3, 4]);
  assert.ok(yaml.includes("SceneRoots:\n  m_Roots:\n  - {fileID: 2}"));
});
