import assert from "node:assert/strict";
import { test } from "node:test";
import { quadMeshProblem, kesher3dParts, readKesher3d } from "./kesher3d.js";
import { depthToQuadMesh, intrinsicsFromFov, positionsForEngine, sceneBlockedSteps, sceneGpuAllowed, scenePlanTotals, SCENE_STEPS } from "./scene-build.js";

test("GPU only 23:00-08:00 and never while a game runs", () => {
  assert.equal(sceneGpuAllowed(23, false), true);
  assert.equal(sceneGpuAllowed(7, false), true);
  assert.equal(sceneGpuAllowed(8, false), false);
  assert.equal(sceneGpuAllowed(12, false), false);
  assert.equal(sceneGpuAllowed(2, true), false);
  assert.deepEqual(sceneBlockedSteps(12, false), ["depth", "sky"]);
  assert.deepEqual(sceneBlockedSteps(1, false), []);
  assert.equal(scenePlanTotals().peakVramGb, 6);
  assert.ok(SCENE_STEPS.every((s) => !/api key/i.test(s.runner) || /no API key/.test(s.runner)));
});

test("a flat wall at 2 m becomes a metric mesh that survives a .kesher3d round trip", () => {
  const w = 5;
  const h = 4;
  const k = intrinsicsFromFov(w, h, Math.PI / 2);
  const m = depthToQuadMesh(new Float32Array(w * h).fill(2), w, h, k, "scene-1", "Scene");
  assert.equal(quadMeshProblem(m), undefined);
  assert.equal(m.positions.length / 3, 20);
  assert.equal(m.faces.length / 4, 12);
  // the left edge at 90 degrees hfov sits at x = -2 * (w/2 - 0) / (w/2) = -2 m, z = -2
  assert.ok(Math.abs(m.positions[0]! + 2) < 1e-5);
  assert.equal(m.positions[2], -2);
  const back = readKesher3d(kesher3dParts({ name: "s", createdAt: 1, updatedAt: 1, meshes: [m], ops: [] }));
  assert.equal(back.meshes[0]!.faces.length, m.faces.length);
});

test("sky pixels, bad depth and depth cliffs get no faces", () => {
  const w = 3;
  const h = 3;
  const k = intrinsicsFromFov(w, h, 1);
  const sky = new Uint8Array(9);
  sky[0] = 1;
  const m = depthToQuadMesh(new Float32Array(9).fill(1), w, h, k, "a", "A", { skyMask: sky });
  assert.equal(m.positions.length / 3, 8);
  assert.equal(m.faces.length / 4, 3);
  const d = new Float32Array(9).fill(1);
  d[4] = 5;
  assert.equal(depthToQuadMesh(d, w, h, k, "a", "A").faces.length, 0);
  d[4] = NaN;
  assert.equal(depthToQuadMesh(d, w, h, k, "a", "A").positions.length / 3, 8);
  assert.throws(() => depthToQuadMesh(new Float32Array(4), 3, 3, k, "a", "A"));
});

test("engine export: Unreal gets centimeters with Z up", () => {
  const p = new Float32Array([1, 2, -3]);
  assert.deepEqual([...positionsForEngine(p, "unreal")], [300, 100, 200]);
  assert.deepEqual([...positionsForEngine(p, "godot")], [1, 2, -3]);
});
