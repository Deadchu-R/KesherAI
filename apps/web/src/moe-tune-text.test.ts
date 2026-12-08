import assert from "node:assert/strict";
import test from "node:test";
import { moeCatalogBadge, moeCatalogSize, moeTuneLine } from "./moe-tune-text";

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

test("catalog badge: too big beats needs offload beats fits", () => {
  assert.deepEqual(moeCatalogBadge({ needsOffload: true, tooBig: true }, false), { kind: "bad", text: "Too big for this PC" });
  assert.equal(moeCatalogBadge({ needsOffload: true, tooBig: false }, false).text, "Needs offload");
  assert.equal(moeCatalogBadge({ needsOffload: true, tooBig: false }, true).kind, "warn");
  assert.equal(moeCatalogBadge({ needsOffload: false, tooBig: false }, true).kind, "good");
});

test("catalog size line names size, quant, files and parameters in both languages", () => {
  const r = { sizeGb: 83.6, quant: "UD-IQ3_XXS", parts: 4, totalB: 125, activeB: 6 };
  assert.equal(moeCatalogSize(r, false), "83.6 GB · UD-IQ3_XXS · 4 files · 125B total, 6B active");
  assert.match(moeCatalogSize({ ...r, parts: 1 }, true), /^83\.6 GB · UD-IQ3_XXS · 125B סה״כ, 6B פעילים$/);
});
