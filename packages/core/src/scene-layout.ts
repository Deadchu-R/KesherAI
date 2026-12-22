import { readUnityScene, worldPlaces } from "./unity-scene.js";
import type { LevelRead } from "./unreal-level-tools.js";

/**
 * Translates world placement from Unity scene YAML into the Unreal stand-in's level format.
 *
 * @param yaml - A Unity Force Text scene.
 * @param path - The target level identifier.
 * @returns Placeholder actors with shared object IDs, attachments, positions, yaw and scale.
 */
export function unityToUnrealLayout(yaml: string, path: string): LevelRead {
  const objects = readUnityScene(yaml);
  const world = worldPlaces(objects);
  return {
    path,
    actors: objects.map((object) => {
      const { position: [x, y, z], yaw, scale: [sx, sy, sz] } = world.get(object.id)!;
      const halfYaw = yaw * Math.PI / 360;
      return {
        id: object.id,
        name: object.name,
        class: "Actor",
        ...(world.has(object.parent) ? { parent: object.parent } : {}),
        position: [100 * z, 100 * x, 100 * y],
        rotation: [0, 0, Math.sin(halfYaw), Math.cos(halfYaw)],
        scale: [sz, sx, sy],
      };
    }),
  };
}

/**
 * Emits a fresh Unity YAML layout with a root GameObject at each Unreal actor's world transform.
 *
 * @param level - An Unreal stand-in level with actor world transforms.
 * @returns Unity Force Text YAML for the placeholder layout.
 */
export function unrealToUnityLayout(level: LevelRead): string {
  if (!Array.isArray(level.actors)) throw new Error("Expected an actor list");
  const docs = level.actors.flatMap((actor, i) => {
    if (typeof actor.name !== "string") throw new Error("Expected an actor name");
    const [x, y, z] = layoutVector(actor.position, [0, 0, 0]);
    const [sx, sy, sz] = layoutVector(actor.scale, [1, 1, 1]);
    const [qx, qy, qz, qw] = layoutVector(actor.rotation, [0, 0, 0, 1]);
    const gameObject = i * 2 + 1;
    const transform = gameObject + 1;
    return [`--- !u!1 &${gameObject}
GameObject:
  m_ObjectHideFlags: 0
  m_CorrespondingSourceObject: {fileID: 0}
  m_PrefabInstance: {fileID: 0}
  m_PrefabAsset: {fileID: 0}
  serializedVersion: 6
  m_Component:
  - component: {fileID: ${transform}}
  m_Layer: 0
  m_Name: ${JSON.stringify(actor.name)}
  m_TagString: Untagged
  m_IsActive: 1`, `--- !u!4 &${transform}
Transform:
  m_ObjectHideFlags: 0
  m_CorrespondingSourceObject: {fileID: 0}
  m_PrefabInstance: {fileID: 0}
  m_PrefabAsset: {fileID: 0}
  m_GameObject: {fileID: ${gameObject}}
  serializedVersion: 2
  m_LocalRotation: {x: ${qy}, y: ${qz}, z: ${qx}, w: ${qw}}
  m_LocalPosition: {x: ${y / 100}, y: ${z / 100}, z: ${x / 100}}
  m_LocalScale: {x: ${sy}, y: ${sz}, z: ${sx}}
  m_Children: []
  m_Father: {fileID: 0}`];
  });
  const roots = level.actors.map((_, i) => `  - {fileID: ${i * 2 + 2}}`);
  return [
    "%YAML 1.1", "%TAG !u! tag:unity3d.com,2011:", ...docs,
    "--- !u!1660057539 &9223372036854775807", "SceneRoots:",
    ...(roots.length ? ["  m_Roots:", ...roots] : ["  m_Roots: []"]), "",
  ].join("\n");
}

function layoutVector<T extends number[]>(value: number[] | undefined, fallback: T): T {
  if (value === undefined) return fallback;
  if (!Array.isArray(value) || value.length !== fallback.length || !value.every(Number.isFinite)) {
    throw new Error("Invalid actor transform");
  }
  return value as T;
}
