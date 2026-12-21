import { test } from "node:test";
import assert from "node:assert/strict";
import { unityToUnrealLayout, unrealToUnityLayout } from "./scene-layout.js";
import { readUnityScene } from "./unity-scene.js";

test("scene layouts round trip nested local transforms between Unity and the Unreal stand-in", () => {
  const parent = { id: "A", name: "חדר", class: "Actor", position: [100, 200, 300], rotation: [0.5, -0.5, 0.5, 0.5], scale: [2, 3, 4] };
  const child = { ...parent, id: "B", name: 'Door: "inner"', parent: "A", position: [-50, 25, -75] };
  const yaml = unrealToUnityLayout({ actors: [child, parent] });
  const [door, room] = readUnityScene(yaml);
  assert.equal(door?.parent, room?.id);
  assert.deepEqual(room?.position, [1, 3, -2]);
  assert.deepEqual(room?.rotation, [0.5, 0.5, 0.5, 0.5]);
  assert.deepEqual(room?.scale, [2, 4, 3]);
  const { actors } = unityToUnrealLayout(`\uFEFF${yaml.replace(/\n/g, "\r\n")}`);
  assert.deepEqual(actors, [{ ...child, id: "2", parent: "4" }, { ...parent, id: "4" }]);
});

test("scene layout translation validates input and rejects broken actor links", () => {
  const actor = { id: "a", name: "Room", position: [0, 0, 0], rotation: [0, 0, 0, 1], scale: [1, 1, 1] };
  assert.throws(() => unityToUnrealLayout("not a scene"), /text-serialized/);
  assert.throws(() => unrealToUnityLayout({ actors: [{ ...actor, position: [0, 0, Infinity] }] }), /stand-in actors/);
  assert.throws(() => unrealToUnityLayout({ actors: [actor, actor] }), /Duplicate/);
  assert.throws(() => unrealToUnityLayout({ actors: [{ ...actor, parent: "gone" }] }), /Missing parent/);
  assert.throws(() => unrealToUnityLayout({ actors: [{ ...actor, parent: "a" }] }), /Cyclic/);
  assert.deepEqual(unityToUnrealLayout(unrealToUnityLayout({ actors: [] })), { actors: [] });
});
