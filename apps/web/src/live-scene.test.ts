import test from "node:test";
import assert from "node:assert/strict";
import { BUILT_IN } from "./surfaces";
import { UNIFORM_FLOATS, chooseRenderer, lightAt, packUniforms, parseBundle, siblingPath } from "./live-scene";

test("a manifest needs a colour picture and no path may leave the folder", () => {
  assert.equal(parseBundle({ name: "x" }), undefined);
  assert.equal(parseBundle({ albedo: "../secret.png" }), undefined);
  assert.equal(parseBundle({ albedo: "/etc/x.png" }), undefined);
  const b = parseBundle({ name: "Town", albedo: "a.png", depth: "d.png", hour: 18 });
  assert.deepEqual([b?.albedo, b?.depth, b?.normal, b?.hour], ["a.png", "d.png", undefined, 18]);
  assert.equal(siblingPath("scenes/town.scene.json", "a.png"), "scenes/a.png");
  assert.equal(siblingPath("town.scene.json", "a.png"), "a.png");
});

test("noon is brighter than night, clouds take direct light away", () => {
  const noon = lightAt(12, "clear");
  const night = lightAt(1, "clear");
  assert.ok(noon.color[0] > night.color[0] && noon.sun[1] > night.sun[1]);
  assert.ok(lightAt(12, "cloud").color[0] < noon.color[0]);
  assert.ok(lightAt(18, "clear").color[2] < lightAt(18, "clear").color[0]);
});

test("the uniform block has the size the shaders declare", () => {
  const u = packUniforms(lightAt(12, "clear"), "rain", 2, 3, 1.6, true);
  assert.equal(u.length, UNIFORM_FLOATS);
  assert.deepEqual([u[7], u[8], u[9], u[11]], [2, 1, 3, 1]);
});

test("WebGPU first, WebGL2 as the fallback, a still picture last", () => {
  assert.equal(chooseRenderer(true, true), "webgpu");
  assert.equal(chooseRenderer(false, true), "webgl2");
  assert.equal(chooseRenderer(false, false), "none");
  assert.equal(chooseRenderer(true, true, "webgl2"), "webgl2");
  assert.equal(chooseRenderer(false, true, "webgpu"), "webgl2");
});

test("the live-scene surface opens .scene.json before the code surface does", () => {
  const own = BUILT_IN.find((s) => s.fileTypes?.test("town.scene.json"));
  assert.equal(own?.id, "live-scene");
  assert.equal(BUILT_IN.find((s) => s.fileTypes?.test("package.json"))?.id, "code");
});
