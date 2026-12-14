import assert from "node:assert/strict";
import { test } from "node:test";
import { PICK_MODELS, exactVramFit, mergePickModels, needGb, parseCuratedUpdate, rankForTask, recommendPerTask } from "./model-recommend.js";

test("parseCuratedUpdate keeps valid rows, drops broken ones, clamps quality", () => {
  const good = { id: "new-9b", name: "New 9B", quant: "Q4_K_M", weightsGb: 5.5, kvGbPer32k: 0.5, refTps: 100, quality: { chat: 140, code: 70, bogus: 5 } };
  const got = parseCuratedUpdate({ models: [good, { ...good, id: "Bad Id" }, { ...good, id: "x", weightsGb: 0 }, { ...good, id: "y", quality: {} }, null, "text"] });
  assert.equal(got.length, 1);
  assert.deepEqual(got[0]!.quality, { chat: 100, code: 70 });
  assert.equal(got[0]!.mmprojGb, 0);
  assert.deepEqual(parseCuratedUpdate(undefined), []);
  assert.equal(parseCuratedUpdate([good]).length, 1);
});

test("mergePickModels replaces by id and appends new ids", () => {
  const first = PICK_MODELS[0]!;
  const merged = mergePickModels(PICK_MODELS, [{ ...first, name: "Renamed" }, { ...first, id: "added" }]);
  assert.equal(merged.length, PICK_MODELS.length + 1);
  assert.equal(merged[0]!.name, "Renamed");
  assert.equal(merged.at(-1)!.id, "added");
  const rows = recommendPerTask({ vramGb: 24, ramGb: 64 }, 3, merged);
  assert.ok(rows.length > 0);
});

const rtx3090 = { vramGb: 24, ramGb: 94 };

test("RTX 3090: the best fitting pick per task follows the research", () => {
  const top = Object.fromEntries(recommendPerTask(rtx3090).map((r) => [r.task, r.rows[0]!.model.id]));
  assert.ok(["qwen38-27b", "qwen3-coder-30b-a3b"].includes(top.code!)); // the report names both
  assert.equal(top.vision, "gemma4-31b");
  assert.equal(top.hebrew, "dicta-lm3-24b");
  assert.equal(top.router, "qwen35-9b");
});

test("the largest context that fits is chosen, and a model without vision never ranks for vision", () => {
  const rows = rankForTask("vision", rtx3090);
  assert.ok(rows.every((r) => r.model.mmprojGb > 0));
  const gemma = rows.find((r) => r.model.id === "gemma4-31b")!;
  assert.equal(gemma.contextTokens, 32_768); // 64K would need more than 24 GB
  assert.ok(gemma.needGb <= 24);
});

test("a small card spills the big models last and flags them; a tiny computer drops what cannot run", () => {
  const rows = rankForTask("chat", { vramGb: 10, ramGb: 32 });
  assert.equal(rows[0]!.fitsVram, true);
  const spilled = rows.filter((r) => !r.fitsVram);
  assert.ok(spilled.length > 0);
  assert.ok(rows.indexOf(spilled[0]!) > rows.findIndex((r) => r.fitsVram));
  assert.ok(spilled.every((r) => r.tokensPerSecond < r.model.refTps));
  assert.equal(rankForTask("chat", { vramGb: 0, ramGb: 4 }).length, 0);
});

test("needGb grows with the context", () => {
  const m = PICK_MODELS[0]!;
  assert.ok(needGb(m, 65_536) > needGb(m, 32_768));
});

test("exactVramFit accounts for weights, mmproj, Q8_0 KV cache and overhead", () => {
  const GB = 1024 ** 3;
  const fit = exactVramFit({
    weightsBytes: 17 * GB,
    quantFactor: 1.05,
    mmprojBytes: 1 * GB,
    kvQ80BytesPerToken: 32,
    contextTokens: 32_768,
    vramBytes: 24 * GB,
  });
  assert.equal(fit.fits, true);
  assert.equal(fit.weightsLoaded, Math.round(17 * GB * 1.05));
  assert.equal(fit.mmproj, 1 * GB);
  assert.equal(fit.kvCache, 32 * 32_768);
  assert.equal(fit.overhead, 512 * 1024 ** 2);
  assert.equal(fit.total, fit.weightsLoaded + fit.mmproj + fit.kvCache + fit.overhead);
  assert.equal(fit.freeAfter, 24 * GB - fit.total);
});

test("exactVramFit rejects when the model exceeds VRAM", () => {
  const GB = 1024 ** 3;
  const fit = exactVramFit({
    weightsBytes: 30 * GB,
    quantFactor: 1.08,
    mmprojBytes: 0,
    kvQ80BytesPerToken: 64,
    contextTokens: 65_536,
    vramBytes: 24 * GB,
    runtimeOverheadBytes: 0,
  });
  assert.equal(fit.fits, false);
  assert.ok(fit.freeAfter < 0);
});
