import assert from "node:assert/strict";
import test from "node:test";
import { findObjects, levelDiff, MAX_EDITS, planArrange, planMove, turnQuat, unityLevelObjects, unrealLevelObjects, type LoadedLevel } from "./level-design-tools.js";
import type { UnityObject } from "./unity-scene.js";
import type { LevelActor } from "./unreal-level-tools.js";
// @ts-expect-error plain JavaScript without types
import { readGolden, writeGolden } from "../../../tools/identity/golden.mjs";

const unity = (id: string, name: string, x: number, z: number, o: Record<string, unknown> = {}) =>
  ({ id, name, parent: "0", position: [x, 0.5, z], rotation: [0, 0, 0, 1], scale: [1, 1, 1], components: [], active: true, ...o }) as unknown as UnityObject;
const actor = (id: string, x: number, y: number, z: number, o: Partial<LevelActor> = {}): LevelActor => ({ id, name: id, class: "StaticMeshActor", position: [x, y, z], rotation: [0, 0, 0, 1], scale: [1, 1, 1], mesh: "/Game/Props/SM_Crate.SM_Crate", ...o });

const scene: UnityObject[] = [
  unity("1", "Ground", 0, 0, { look: { builtin: "plane" }, position: [0, 0, 0], scale: [4, 1, 4] }),
  ...[0, 1, 2, 3].map((i) => unity(String(10 + i), `Crate (${i})`, 30 + i, 30, { look: { builtin: "cube" } })),
  unity("20", "Inside", 0, 0, { parent: "10", readOnly: "prefab" }),
  unity("21", "ארגז", 1.005, -2.675, { prefab: true }),
  unity("22", "Lamp", 3, 3, { components: ["Light"], rotation: [0, 0.3826834323650898, 0, 0.9238795325112867] }),
  unity("23", "Off", 3, 3, { active: false }),
  unity("24", "Menu", 3, 3, { ui: {} }),
  unity("25", "Cam", -3, 3, { components: ["Camera"], scale: [-2, 1, 1] }),
  unity("26", "Wall floor", -5, 3, { model: "g", components: ["MeshRenderer", "BoxCollider"] }),
  unity("27", "Pill", -7, 3, { look: { builtin: "capsule" }, components: ["MeshFilter"] }),
];
const actors: LevelActor[] = [
  actor("Floor", 0, 0, -10, { scale: [40, 40, 0.2], mesh: "/Engine/BasicShapes/Cube.Cube" }),
  actor("Crate_1", 5000, 3000, 50, { rotation: [0, 0, 0.3826834323650898, 0.9238795325112867] }),
  actor("Crate_2", 5100, 3000, 50, { scale: [1.5, 2, 3] }),
  actor("Sun", 0, 0, 900, { class: "DirectionalLight", mesh: undefined }),
  actor("Door", 100, 100, 0, { class: "BP_Door_C", mesh: undefined, parent: "Crate_1", scale: undefined, rotation: undefined }),
  actor("Header", 0, 0, 0, { position: undefined }),
];

const unityInputs: Array<Record<string, unknown>> = [
  {},
  { source: "Crate" },
  { source: "Nothing", count: 2 },
  { source: "Inside", count: 1 },
  { source: "Crate", count: 501 },
  { source: "Crate", count: 2, bounds: { min: [0, 0], max: [0, 1] } },
  { source: "crate", count: "4", pattern: "grid" },
  { source: "Crate", count: 6, pattern: "line", from: [0, 0], to: [10, 0] },
  { source: "Crate", count: 4, pattern: "circle", center: [2, 2], radius: 5, start_angle: 30, yaw: 45 },
  { source: "Crate", count: 4, pattern: "scatter", bounds: { min: [-10, -10], max: [10, 10] }, seed: 7, yaw_jitter: 20, scale_jitter: 0.2 },
  { source: "Crate", count: 3, snap_to_ground: false, pos_jitter: 0.5 },
  { source: "Crate", count: 4, ground_y: 3, bounds: { min: [0, 0], max: [1, 1] }, spacing: "0x2" },
  { source: "ארגז", count: 1, center: ["1", "2"] },
];
const unrealInputs: Array<Record<string, unknown>> = [
  {},
  { source: "Crate", count: 4, pattern: "line", from: [0, 0], to: [9, 0] },
  { source: "/Engine/BasicShapes/Cube.Cube", count: 2, pattern: "grid", center: [0, 0] },
  { source: "/Game/Props/SM_Box.SM_Box", count: 2, width: 2, depth: 3 },
  { source: "/Game/../secret", count: 2 },
  { source: "Sun", count: 3 },
  { source: "Crate_2", count: 3, asset: " /Game/Props/BP_Box ", scale_jitter: 0.5 },
  { source: "Door", count: 1 },
];
const moves: unknown[] = [
  undefined,
  [],
  [{ name: "Crate (1)", offset: [1, 0, 0], rotate: 45 }, { name: "Crate (2)", position: [5, 0.5, 5], scale: 2 }, { name: "Crate (2)", rotate: 1 }],
  [{ name: "Inside", offset: [1, 0, 0] }, { name: "Crate", offset: [1, 0, 0] }],
  [{ name: "Crate", offset: [1, 0, "2"], all: true }],
  [null, { name: "nope" }, { name: "Lamp" }, { name: "Lamp", scale: 0 }, { name: "Lamp", position: [1, 2] }],
  Array.from({ length: MAX_EDITS + 1 }, (_, i) => ({ name: i < MAX_EDITS ? "x" : "Lamp", rotate: 1 })).slice(MAX_EDITS - 1),
  [{ name: "Crate_1", position: [1, 2, 3], rotate: -90 }],
];

function cases() {
  const out: unknown[] = [];
  const levels: LoadedLevel[] = [
    { engine: "unity", scene: "Assets/Main.unity", objects: unityLevelObjects(scene) },
    { engine: "unreal", scene: "/Game/Maps/Arena", objects: unrealLevelObjects(actors), actors: new Map(actors.map((a) => [a.id, a])) },
  ];
  out.push({ kind: "unity", scene, objects: levels[0]!.objects });
  out.push({ kind: "unreal", actors, objects: levels[1]!.objects });
  for (const key of ["", " Crate ", "crate (2)", "10", "CRATE_1", "Crate", "ארגז", "none"]) {
    for (const [level, l] of levels.entries()) out.push({ kind: "find", level, key, ids: findObjects(l.objects, key).map((o) => o.id) });
  }
  for (const [level, l] of levels.entries()) {
    const plans: Array<[string, Record<string, unknown>]> = [
      ...(level ? unrealInputs : unityInputs).map((input): [string, Record<string, unknown>] => ["arrange", input]),
      ...moves.map((objects): [string, Record<string, unknown>] => ["move", { objects }]),
    ];
    for (const [tool, input] of plans) {
      const plan = (tool === "arrange" ? planArrange : planMove)(l, input);
      const made = typeof plan === "string"
        ? { error: plan }
        : { edits: plan.edits.map((e) => [e.object.id, e.pos, e.yawDelta, e.scaleMul]), spawns: plan.spawns, notes: plan.notes, diff: levelDiff(l, plan, "queued") };
      out.push({ kind: tool, level, input, made });
    }
  }
  for (const [q, degrees, up] of [[[0, 0, 0, 1], 90, 1], [[0, 0, 0, 1], 90, 2], [[0, 0, 0, 1], 0, 1], [[0.1, 0.2, 0.3, 0.9], -33.3, 1], [[], 180, 2]] as const) {
    out.push({ kind: "turn", q, degrees, up, turned: turnQuat(q, degrees, up) });
  }
  return out;
}

test("level design tools match their golden cases", () => {
  const made = cases();
  if (process.env.KESHER_GOLDEN_WRITE === "1") writeGolden("level_design_tools", made);
  assert.deepEqual((readGolden("level_design_tools") as unknown[]).map((c) => JSON.stringify(c)), made.map((c) => JSON.stringify(c)));
});
