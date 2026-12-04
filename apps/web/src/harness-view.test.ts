import assert from "node:assert/strict";
import { test } from "node:test";
import { harnessRows } from "./harness-view.js";

test("harnessRows: speed per context, JSON, Hebrew and the spill verdict with tones", () => {
  const rows = harnessRows({
    model: "m",
    speed: [{ contextTokens: 512, ppTps: 900, tgTps: 30, firstVisibleMs: 400, totalMs: 2000 }, { contextTokens: 32768, ppTps: 700, tgTps: 4, firstVisibleMs: 46_000, totalMs: 60_000 }],
    json: { passed: 19, total: 20 },
    hebrew: [{ axis: "instruction", ok: true }, { axis: "mixed", ok: false }, { axis: "rtl-code", ok: false }, { axis: "summary", ok: false }],
    spill: { peakGb: 23.4, limitGb: 22.8, ok: false },
  });
  assert.deepEqual(rows.map((r) => r.key), ["speed-512", "speed-32768", "json", "hebrew", "spill"]);
  assert.equal(rows[0]!.value, "900 / 30 tok/s · 0.4 s");
  assert.deepEqual(rows.map((r) => r.tone), ["good", "bad", "good", "bad", "bad"]);
  assert.equal(rows[4]!.value, "23.4 / 22.8 GB");
});

test("no spill row when video memory was not measured", () => {
  const rows = harnessRows({ model: "m", speed: [], json: { passed: 0, total: 0 }, hebrew: [] });
  assert.deepEqual(rows.map((r) => r.key), ["json", "hebrew"]);
  assert.equal(rows[0]!.tone, "bad");
});
