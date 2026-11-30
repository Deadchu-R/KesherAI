import { test } from "node:test";
import assert from "node:assert/strict";
import { benchLines } from "./cpu-bench-view";

test("bench lines: each model alone → together, the GPU slow-down, an error, memory; Hebrew and English", () => {
  const r = { at: 1, ms: 9000, roles: [{ role: "chat", label: "conductor", firstMs: 3200, alone: 40, together: 22.5 }, { role: "translator", label: "translator", error: "not loaded" }], gpu: { alone: 100, together: 85 }, ram: { freeBeforeMb: 20000, freeLowestMb: 15800, usedMb: 4200, poolMb: 900 } };
  assert.deepEqual(benchLines(r, false), [
    "Conductor (chat gate): alone 40 → together 22.5 tok/s · load 3.2 s",
    "Translator: no answer (not loaded)",
    "GPU model: 100 → 85 tok/s (15% slower)",
    "Memory: 4.1 GB taken during the run · pool: 900 MB",
  ]);
  const he = benchLines({ ...r, gpu: undefined }, true);
  assert.equal(he.length, 3);
  assert.match(he[0]!, /המנצח/);
});
