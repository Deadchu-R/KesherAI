import { test } from "node:test";
import assert from "node:assert/strict";
import { QUICK_CTX, quickArgs, quickModelId } from "./quick-engines.js";

test("quick engines: the card takes every layer, the processor none (low priority, half the threads); 32K per call", () => {
  assert.deepEqual(quickArgs("gpu", 2, 16), ["-ngl", "99", "-c", String(QUICK_CTX * 2)]);
  assert.deepEqual(quickArgs("cpu", 1, 16), ["-ngl", "0", "--prio", "-1", "-t", "16", "-c", String(QUICK_CTX)]);
  assert.equal(quickModelId("cpu", "E:\\models\\Qwen3.5-9B-UD-Q4_K_XL.gguf"), "quick-cpu/Qwen3.5-9B-UD-Q4_K_XL");
});
