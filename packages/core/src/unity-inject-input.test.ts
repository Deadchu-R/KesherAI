import { test } from "node:test";
import assert from "node:assert/strict";
import { unityInjectInputCs } from "./unity-tools.js";

test("unityInjectInputCs: injected C# is guarded by Play Mode and holds only the asked keys", () => {
  const code = unityInjectInputCs({ x: 0, z: 1, jump: true, interact: false, seconds: 2 });
  assert.match(code, /Application\.isPlaying/);
  assert.match(code, /Key\.Space/);
  assert.doesNotMatch(code, /Key\.E/);
  assert.doesNotMatch(code, /Key\.A/);
  assert.match(code, /Key\.W/);
  assert.match(code, /\+ 2/);
});
