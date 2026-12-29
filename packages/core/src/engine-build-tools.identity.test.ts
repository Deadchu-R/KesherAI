import { test } from "node:test";
import assert from "node:assert/strict";
import { readGolden, writeGolden } from "../../../tools/identity/golden.mjs";
import {
  BLOCK_SHAPES, LIGHT_TYPES, VFX_PRESETS, PHONE_PARTICLES,
  parseBlockout, blockoutDiff, unityBlockoutCs, unrealSpawnActors, parseVfx,
} from "./engine-build-tools.js";

test("engine build tools match their Rust fixture", () => {
  const cases: { kind: string; label: string; input: unknown; result: unknown }[] = [];
  const add = (kind: string, label: string, input: unknown, result: unknown) => cases.push({ kind, label, input, result });
  const constants = { BLOCK_SHAPES, LIGHT_TYPES, VFX_PRESETS, PHONE_PARTICLES };
  for (const [kind, value] of Object.entries(constants)) {
    add(kind, "empty", null, value);
    add(kind, "wrong type", false, value);
    add(kind, "Hebrew", "בדיקה", value);
  }

  for (const engine of ["unity", "unreal"] as const) {
    const undo = engine === "unity" ? "undo" : "queued";
    const level = "/Game/Maps/Test.Test";
    const requests: [string, Record<string, unknown>][] = [
      ["empty", {}],
      ["wrong types", { cell: false, items: {}, lights: "wrong", navmesh: 1 }],
      ["bad item", { items: [null] }],
      ["bad light", { lights: [{ type: 5 }] }],
      ["bad asset", { items: [{ shape: "prefab", asset: "Assets/../Example.prefab" }] }],
      ["bad level", { items: [{ shape: "cube" }], level: "/Game/../Test" }],
      ["item limit", { items: Array(201).fill(null) }],
      ["light limit", { lights: Array(21).fill(null) }],
      ["no navmesh bounds", { navmesh: true, level }],
      ["lights only", { level, lights: [{ type: "point" }] }],
      ["coercion", { level, cell: "0x10", items: [{ shape: "cube", cell: [[2], null], span: [[[]], {}], height: false, elevation: "-.0105", yaw: true }] }],
      ["Hebrew and all shapes", {
        level, parent: " זירת בדיקה! ", cell: 2, navmesh: true,
        items: [
          { shape: "floor", cell: [0, 0], span: [4, 3] },
          { shape: "wall", span: [4, 1] }, { shape: "wall", span: [1, 3], height: 4 },
          { shape: "ramp", cell: [2, 0], span: [1, 2], height: 2, yaw: 15 },
          { shape: "cube", name: " קובייה★ ", cell: [2, 5], height: 3 },
          { shape: "cylinder", height: 4.001 }, { shape: "sphere" },
          { shape: "prefab", asset: engine === "unity" ? "Assets/Prefabs/Test.prefab" : "/Game/BP_Test" },
        ],
        lights: [{ type: "directional" }, { type: "point", color: "wrong" }, { type: "spot", color: "#ABCDEF", pitch: 40 }],
      }],
    ];
    for (const [label, request] of requests) {
      const plan = parseBlockout(request, engine);
      add("parseBlockout", `${engine} ${label}`, { engine, request }, plan);
      if (typeof plan === "string") continue;
      add("blockoutDiff", `${engine} ${label}`, { engine, request, undo }, blockoutDiff(engine, plan, undo));
      if (engine === "unity") add("unityBlockoutCs", label, { engine, request }, unityBlockoutCs(plan));
      else add("unrealSpawnActors", label, { engine, request }, unrealSpawnActors(plan));
    }
  }

  const empty = { cell: 2, parent: "Blockout", blocks: [], lights: [] };
  for (const [label, plan] of [["empty plan", empty], ["wrong cell type", { ...empty, cell: false as unknown as number }]] as const) {
    add("blockoutDiff", label, { engine: "unity", plan, undo: "undo" }, blockoutDiff("unity", plan, "undo"));
    add("unityBlockoutCs", label, { plan }, unityBlockoutCs(plan));
    add("unrealSpawnActors", label, { plan }, unrealSpawnActors(plan));
  }

  const effects: [string, Record<string, unknown>, boolean?][] = [
    ...Object.keys(VFX_PRESETS).map((preset): [string, Record<string, unknown>] => [preset, { preset }]),
    ["empty", {}], ["empty tune", {}, true], ["wrong preset type", { preset: 7 }],
    ["unknown preset", { preset: "lava" }], ["invalid color", { preset: "fire", color: "red" }],
    ["invalid end color", { color_end: null }, true], ["invalid shape", { shape: false }, true],
    ["invalid position", { position: [0, {}, 1] }, true], ["short position", { position: [0, 1] }, true],
    ["wrong field types", { rate: {}, lifetime: null, speed: [7], position: "wrong", looping: 1 }, true],
    ["tune", { size: 2, burst: 6000, color_end: "#FF8800", looping: false, shape: "edge" }, true],
    ["Hebrew", { preset: "fire", name: " אש  בדיקה! ", attach_to: " קיר/דוגמה ", position: ["-0.0015", false, "0b11"], rate: 90, color: "#FF8800" }],
  ];
  for (const [label, request, only = false] of effects) {
    add("parseVfx", label, { request, only }, parseVfx(request, only));
  }

  const name = "engine_build_tools";
  if (process.env.KESHER_GOLDEN_WRITE === "1") writeGolden(name, cases);
  const golden = readGolden(name);
  assert.equal(golden.length, cases.length);
  for (const [index, entry] of cases.entries()) {
    assert.equal(JSON.stringify(entry), JSON.stringify(golden[index]), `${entry.kind}: ${entry.label}`);
  }
});
