import { test } from "node:test";
import assert from "node:assert/strict";
import { parseTypeperfGpu } from "./gpu-watch.js";
import { sensorSources, useKesherdSensors } from "./kesherd-sensors.js";

test("kesherd's sensor answers are read, and anything else is left to the app", async () => {
  const answers: Record<string, string> = {
    "/api/pc/power": '{"battery":true,"power":"battery"}',
    "/api/pc/gpu-list": '{"lines":"AMD Radeon|8|pci\\\\ven_1002"}',
    // What port/sensors.rs writes (its test has the same text).
    "/api/pc/gpu-counters": JSON.stringify({ csv: '"time","\\\\pc\\GPU Process Memory(pid_4_luid)\\Dedicated Usage","\\\\pc\\GPU Engine(pid_4_engtype_3D)\\Utilization Percentage"\n"now","2097152","1.5"\n' }),
  };
  const s = sensorSources(async (p) => answers[p]);
  assert.deepEqual(await s.power(), { battery: true, power: "battery" });
  assert.equal(await s.gpuList(), "AMD Radeon|8|pci\\ven_1002");
  assert.deepEqual(parseTypeperfGpu((await s.gpuCounters())!, new Map()), [{ name: "pid 4", vramMb: 2, gpuPct: 1.5 }]);
  for (const bad of [undefined, "", "null", "{}", '{"battery":"yes","lines":1}', "not json"]) {
    const none = sensorSources(async () => bad);
    assert.deepEqual([await none.power(), await none.gpuList(), await none.gpuCounters()], [undefined, undefined, undefined], String(bad));
  }
});

test("with kesherd.enabled off nothing is asked", async () => {
  const s = useKesherdSensors({ config: { kesherd: { enabled: false } }, paths: { root: "/x" } } as unknown as Parameters<typeof useKesherdSensors>[0]);
  assert.equal(await s.power(), undefined);
  assert.equal(await s.gpuCounters(), undefined);
});
