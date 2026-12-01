import assert from "node:assert/strict";
import { test } from "node:test";
import { PICK_MODELS, needGb, rankForTask, recommendPerTask } from "./model-recommend.js";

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
