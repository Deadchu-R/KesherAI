import { test } from "node:test";
import assert from "node:assert/strict";
import { unityPointToOs, unrealPointToOs } from "./engine-point.js";

test("unity: flips y, scales the view by pixelsPerPoint, adds its screen origin", () => {
  // A Scene view at (100, 50) points, 400x300 points, on a 150% screen: 600x450 pixels at (150, 75).
  const r = unityPointToOs({ x: 300, y: 100, z: 5, viewport: { x: 100, y: 50, width: 400, height: 300 }, pixelsPerPoint: 1.5 });
  assert.deepEqual(r, { ok: true, x: 450, y: 425, viewport: { x: 150, y: 75, width: 600, height: 450 }, scale: 1.5 });
});

test("unity: behind the camera, off screen and broken answers are a no", () => {
  const viewport = { x: 0, y: 0, width: 800, height: 600 };
  assert.deepEqual(unityPointToOs({ x: 10, y: 10, z: -1, viewport }), { ok: false, reason: "behind-camera" });
  assert.deepEqual(unityPointToOs({ x: 900, y: 10, z: 1, viewport }), { ok: false, reason: "off-screen" });
  assert.deepEqual(unityPointToOs({ x: 10, y: 10, z: 1, viewport: { x: 0, y: 0, width: 0, height: 600 } }), { ok: false, reason: "bad-answer" });
  assert.deepEqual(unityPointToOs({ error: "No object named Door" }), { ok: false, reason: "bad-answer" });
  assert.deepEqual(unityPointToOs(null), { ok: false, reason: "bad-answer" });
});

test("unity: a missing pixelsPerPoint means 1", () => {
  const r = unityPointToOs({ x: 0, y: 0, z: 0, viewport: { x: 10, y: 20, width: 100, height: 100 } });
  assert.deepEqual(r, { ok: true, x: 10, y: 120, viewport: { x: 10, y: 20, width: 100, height: 100 }, scale: 1 });
});

test("unreal: adds the viewport's desktop origin, keeps pixels as they are", () => {
  const r = unrealPointToOs({ x: 640, y: 360, viewport: { x: -1920, y: 0, width: 1280, height: 720 }, dpiScale: 1.25 });
  assert.deepEqual(r, { ok: true, x: -1280, y: 360, viewport: { x: -1920, y: 0, width: 1280, height: 720 }, scale: 1.25 });
});

test("unreal: behind the camera, off screen and broken answers are a no", () => {
  const viewport = { x: 0, y: 0, width: 1280, height: 720 };
  assert.deepEqual(unrealPointToOs({ behind: true, viewport }), { ok: false, reason: "behind-camera" });
  assert.deepEqual(unrealPointToOs({ x: 10, y: -40, viewport }), { ok: false, reason: "off-screen" });
  assert.deepEqual(unrealPointToOs({ x: "10", y: 5, viewport }), { ok: false, reason: "bad-answer" });
});

test("an object exactly on the edge still counts as on screen", () => {
  const r = unrealPointToOs({ x: 1280, y: 720, viewport: { x: 0, y: 0, width: 1280, height: 720 } });
  assert.equal(r.ok, true);
});
