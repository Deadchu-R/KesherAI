import assert from "node:assert/strict";
import test from "node:test";
import { moeTuneLine } from "./moe-tune-text";

test("a measured tuning names the speed and layers, in both languages", () => {
  const t = { build: "b1", nCpuMoe: 20, source: "sweep" as const, tg: 41.2, fits: true };
  assert.equal(moeTuneLine(t, "b1", false), "Tuned for this PC: 41.2 tokens/s writing, 20 expert layers on the processor (measured)");
  assert.match(moeTuneLine(t, "b1", true), /41\.2.*20 שכבות מומחים/);
});

test("a plan says it was not measured; warnings are added", () => {
  const t = { build: "b1", nCpuMoe: 8, source: "plan" as const, fits: false };
  const en = moeTuneLine(t, "b2", false);
  assert.match(en, /Planned for this PC.*not measured/);
  assert.match(en, /may not fit/);
  assert.match(en, /build changed/);
  assert.ok(!moeTuneLine(t, "unknown", false).includes("build changed"));
});
