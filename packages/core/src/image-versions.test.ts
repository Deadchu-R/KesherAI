import { test } from "node:test";
import assert from "node:assert/strict";
// @ts-expect-error plain browser JS, no types
import { VERSION_COUNT, stepVersion, versionLabel, versionSeeds } from "../../../plugins/image-editor/ui/versions.js";

test("seeds are distinct, stable and bounded", () => {
  const a = versionSeeds(42);
  assert.equal(a.length, VERSION_COUNT);
  assert.equal(new Set(a).size, a.length);
  assert.deepEqual(a, versionSeeds(42));
  assert.notDeepEqual(a, versionSeeds(43));
  assert.equal(versionSeeds(1, 99).length, 8);
  assert.equal(versionSeeds(1, 0).length, 1);
  assert.ok(versionSeeds(-5).every((s: number) => s >= 0));
});

test("stepping wraps at both ends", () => {
  assert.equal(stepVersion(0, 3, 1), 1);
  assert.equal(stepVersion(2, 3, 1), 0);
  assert.equal(stepVersion(0, 3, -1), 2);
  assert.equal(stepVersion(0, 0, 1), 0);
  assert.equal(versionLabel(0, 3), "1/3");
});
