import { test } from "node:test";
import assert from "node:assert/strict";
// @ts-expect-error: a plain browser module (no types), shared by the 3D editor's page and this test
import { axisFlags, lockFromKey, tapAxis } from "../../../plugins/model-editor/ui/axis-lock.js";

test("a tap locks an axis, the same tap frees it, a bad tap frees", () => {
  assert.equal(tapAxis(null, "x"), "x");
  assert.equal(tapAxis("x", "y"), "y");
  assert.equal(tapAxis("y", "y"), null);
  assert.equal(tapAxis("y", "w"), null);
  assert.equal(tapAxis("y", undefined), null);
});

test("free shows all three axes, a lock only its own", () => {
  assert.deepEqual(axisFlags(null), { x: true, y: true, z: true });
  assert.deepEqual(axisFlags("z"), { x: false, y: false, z: true });
});

test("keys x / y / z in any case set the lock, others do not", () => {
  assert.equal(lockFromKey("X"), "x");
  assert.equal(lockFromKey("z"), "z");
  assert.equal(lockFromKey("a"), undefined);
  assert.equal(lockFromKey(undefined), undefined);
});
