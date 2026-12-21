import assert from "node:assert/strict";
import { test } from "node:test";
import { chooseKvProfile, kvGbFor } from "./kv-profile.js";

// 8 GB model, 0.5 GB per 32K at f16 (measured figure).
const base = { weightsGb: 8, kvF16BytesPerToken: (0.5 * 1024 ** 3) / 32_768 };

test("kvGbFor: scales with context and type, guesses from weights when unmeasured", () => {
  assert.ok(Math.abs(kvGbFor({ ...base, contextTokens: 32_768 }, "f16") - 0.5) < 1e-9);
  assert.ok(Math.abs(kvGbFor({ ...base, contextTokens: 32_768 }, "q4_0") - 0.5 * (4.5 / 16)) < 1e-9);
  assert.ok(Math.abs(kvGbFor({ weightsGb: 10, contextTokens: 32_768 }, "f16") - 8) < 1e-9);
  assert.equal(kvGbFor({ weightsGb: 10, contextTokens: 0 }, "f16"), 0);
});

test("keeps the current q8_0 when the context fits", () => {
  const p = chooseKvProfile({ ...base, budgetGb: 24, contextTokens: 32_768 });
  assert.equal(p.kv, "q8_0");
  assert.equal(p.fits, true);
  assert.equal(p.lowered, false);
  assert.equal(p.flashAttn, true);
  assert.deepEqual(p.args, ["--cache-type-k", "q8_0", "--cache-type-v", "q8_0", "-fa", "on"]);
});

test("steps down to q4_0 only when q8_0 does not fit", () => {
  // room = (11 - 8 - 1.5) * 0.9 = 1.35 GB; q8_0 at 131072 = 2*0.53=1.06 fits; at 262144 = 2.12 no, q4_0 = 1.13 yes
  assert.equal(chooseKvProfile({ ...base, budgetGb: 11, contextTokens: 131_072 }).kv, "q8_0");
  const p = chooseKvProfile({ ...base, budgetGb: 11, contextTokens: 262_144 });
  assert.equal(p.kv, "q4_0");
  assert.equal(p.lowered, true);
  assert.equal(p.fits, true);
});

test("reports no fit when even q4_0 is too big, and never goes above the preferred type", () => {
  const p = chooseKvProfile({ ...base, budgetGb: 10, contextTokens: 524_288 });
  assert.equal(p.kv, "q4_0");
  assert.equal(p.fits, false);
  assert.equal(p.lowered, false);
  assert.equal(chooseKvProfile({ ...base, budgetGb: 100, contextTokens: 8192 }).kv, "q8_0");
});

test("preferred f16 is kept with room to spare and drops to q8_0 when tight", () => {
  assert.equal(chooseKvProfile({ ...base, budgetGb: 24, contextTokens: 32_768, preferred: "f16" }).kv, "f16");
  assert.equal(chooseKvProfile({ ...base, budgetGb: 10.5, contextTokens: 65_536, preferred: "f16" }).kv, "q8_0");
});

test("without flash attention it stays f16 and does not add -fa", () => {
  const p = chooseKvProfile({ ...base, budgetGb: 24, contextTokens: 32_768, flashAttnAvailable: false });
  assert.equal(p.kv, "f16");
  assert.equal(p.flashAttn, false);
  assert.ok(!p.args.includes("-fa"));
});

test("a model with no room for weights does not fit", () => {
  assert.equal(chooseKvProfile({ ...base, budgetGb: 6, contextTokens: 8192 }).fits, false);
});
