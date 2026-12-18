import assert from "node:assert/strict";
import test from "node:test";
import { TelemetrySlices } from "./telemetry-slices.js";

test("per model: pass rate, retry count and cost/free usage across slices", () => {
  let at = 1_000;
  const db = new TelemetrySlices(":memory:", () => at);
  // The free local model: three slices — one passes first try, one fails, one passes on its retry.
  db.log({ model: "local-8b", passed: true, free: true });
  at = 2_000;
  db.log({ model: "local-8b", passed: false, free: true });
  db.log({ model: "local-8b", passed: true, free: true, tryNo: 2 });
  // The paid cloud model: two slices — one passes, one fails on its third try.
  db.log({ model: "cloud-x", passed: true, cost: 0.25 });
  db.log({ model: "cloud-x", passed: false, cost: 0.25, tryNo: 3 });

  // Best pass rate first: 2/3 beats 1/2.
  assert.deepEqual(db.stats(), [
    { model: "local-8b", runs: 3, passRate: 0.667, retries: 1, free: 3, paid: 0, cost: 0 },
    { model: "cloud-x", runs: 2, passRate: 0.5, retries: 1, free: 0, paid: 2, cost: 0.5 },
  ]);
  db.close();
});

test("attempts default to the first try, paid and cost 0; an empty database has no models", () => {
  const db = new TelemetrySlices(":memory:", () => 1_000);
  assert.deepEqual(db.stats(), []);
  db.log({ model: "only", passed: true });
  assert.deepEqual(db.stats(), [{ model: "only", runs: 1, passRate: 1, retries: 0, free: 0, paid: 1, cost: 0 }]);
  db.close();
});

test("a failed slice write never throws", () => {
  const db = new TelemetrySlices(":memory:");
  db.close();
  // After close the write fails; it must be swallowed, not thrown at the caller.
  assert.doesNotThrow(() => db.log({ model: "gone", passed: true }));
});
