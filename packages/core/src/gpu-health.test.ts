import { test } from "node:test";
import assert from "node:assert/strict";
import { assessGpu, parseNvidiaSmi } from "./gpu-health.js";

test("parseNvidiaSmi reads cards and skips junk", () => {
  const c = parseNvidiaSmi("NVIDIA GeForce RTX 4090, 1000, 24564, 561.09, WDDM\nbad line\nOther, x, 10\n");
  assert.equal(c.length, 1);
  assert.deepEqual(c[0], { name: "NVIDIA GeForce RTX 4090", usedMiB: 1000, totalMiB: 24564, driverVersion: "561.09", driverModel: "WDDM" });
});

test("assessGpu warns on low headroom only", () => {
  const h = assessGpu([{ name: "A", usedMiB: 23000, totalMiB: 24000 }, { name: "B", usedMiB: 1000, totalMiB: 24000 }]);
  assert.deepEqual(h.warnings.map((w) => w.kind), ["low-vram"]);
  assert.equal(h.gpus[1]?.freePercent, 96);
});

test("assessGpu warns for test-signed and non-WHQL, silent when unknown", () => {
  const c = [{ name: "A", usedMiB: 0, totalMiB: 100 }];
  assert.deepEqual(assessGpu(c, { testSigning: true }).warnings.map((w) => w.kind), ["test-signed"]);
  assert.deepEqual(assessGpu(c, { signed: true, whql: false }).warnings.map((w) => w.kind), ["not-whql"]);
  assert.equal(assessGpu(c, {}).warnings.length, 0);
  assert.equal(assessGpu(c, { signed: true, whql: true, testSigning: false }).warnings.length, 0);
});
