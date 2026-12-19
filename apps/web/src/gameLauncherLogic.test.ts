import { test } from "node:test";
import assert from "node:assert/strict";
import { clampStick, heapLevel, joystickKeys } from "./gameLauncherLogic.js";

test("joystick: dead zone holds nothing, directions and diagonals map to WASD", () => {
  assert.deepEqual(joystickKeys(5, -5, 50), []);
  assert.deepEqual(joystickKeys(0, -40, 50), ["w"]);
  assert.deepEqual(joystickKeys(-40, 40, 50), ["s", "a"]);
  assert.deepEqual(joystickKeys(40, 0, 50), ["d"]);
  assert.deepEqual(joystickKeys(40, 0, 0), []);
});

test("joystick: the knob is clamped to the base", () => {
  assert.deepEqual(clampStick(30, 40, 100), { x: 30, y: 40 });
  const c = clampStick(300, 400, 50);
  assert.equal(Math.round(c.x), 30);
  assert.equal(Math.round(c.y), 40);
});

test("heap badge levels against the 512 MB limit", () => {
  assert.equal(heapLevel(null), "unknown");
  assert.equal(heapLevel(200), "ok");
  assert.equal(heapLevel(350), "warn");
  assert.equal(heapLevel(480), "danger");
});
