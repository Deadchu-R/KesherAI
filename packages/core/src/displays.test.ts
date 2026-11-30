import assert from "node:assert/strict";
import { test } from "node:test";
import { pictureToDesktop, topologyKey, type DisplayInfo } from "./displays.js";

test("pictureToDesktop: a share of the picture to the monitor, kept inside it", () => {
  const left = { x: -1920, y: 240, width: 1920, height: 1200 };
  assert.deepEqual(pictureToDesktop(left, 960, 600, 0, 0), [-1920, 240]);
  assert.deepEqual(pictureToDesktop(left, 960, 600, 480, 300), [-960, 840]);
  assert.deepEqual(pictureToDesktop(left, 960, 600, 960, 600), [-1, 1439]);
  assert.deepEqual(pictureToDesktop(left, 960, 600, -50, 5000), [-1920, 1439]);
  assert.deepEqual(pictureToDesktop(left, 0, 0, 10, 10), [-1920, 240], "no picture size: the corner, never NaN");
});

test("topologyKey: the same for the same monitors, new when one changes", () => {
  const d: DisplayInfo = { id: "1", index: 1, label: "a", bounds: { x: 0, y: 0, width: 100, height: 50 }, input: { x: 0, y: 0, width: 150, height: 75 }, scaleFactor: 1.5, primary: true };
  assert.equal(topologyKey([d]), topologyKey([{ ...d }]));
  assert.notEqual(topologyKey([d]), topologyKey([{ ...d, scaleFactor: 1 }]));
  assert.notEqual(topologyKey([d]), topologyKey([]));
});
