import assert from "node:assert/strict";
import { test } from "node:test";
import { SCENE_BUNDLE_FILES, fpsOf, hourLabel, parseBundle, resolveAsset, sunAt, weatherParams } from "./live-scene";

test("parseBundle needs an image and clamps the rest", () => {
  assert.equal(parseBundle({}), undefined);
  assert.equal(parseBundle(null), undefined);
  const b = parseBundle({ image: "a.png", depth: "d.png", timeOfDay: 99, weather: "storm" }, "x");
  assert.deepEqual(b, { name: "x", image: "a.png", depth: "d.png", timeOfDay: 24, weather: "clear" });
});

test("resolveAsset stays inside the chat folder", () => {
  assert.equal(resolveAsset("shared/s.scene.json", "a.png"), "shared/a.png");
  assert.equal(resolveAsset("shared/s.scene.json", "../b/a.png"), "b/a.png");
  assert.equal(resolveAsset("s.scene.json", "../a.png"), undefined);
  assert.equal(resolveAsset("s.scene.json", "https://x/a.png"), undefined);
  assert.equal(resolveAsset("s.scene.json", "/etc/a"), undefined);
});

test("the sun is strongest at noon, weak at night, dimmer in rain", () => {
  assert.ok(sunAt(12).strength > sunAt(7).strength);
  assert.ok(sunAt(2).strength < 0.2);
  assert.ok(sunAt(12, "rain").strength < sunAt(12).strength);
  assert.ok(sunAt(12).dir[1] > sunAt(6.5).dir[1]);
});

test("weather, labels, fps, file type", () => {
  assert.equal(weatherParams("rain").rain, 1);
  assert.equal(weatherParams("clear").fog, 0);
  assert.equal(hourLabel(14.5), "14:30");
  assert.equal(hourLabel(23.999), "00:00");
  assert.equal(fpsOf([16.6, 16.7]), 60);
  assert.equal(fpsOf([]), 0);
  assert.ok(SCENE_BUNDLE_FILES.test("shared/Park.scene.json"));
  assert.ok(!SCENE_BUNDLE_FILES.test("package.json"));
});
