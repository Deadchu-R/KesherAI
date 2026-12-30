import assert from "node:assert/strict";
import { test } from "node:test";
import { readGolden, writeGolden } from "../../../tools/identity/golden.mjs";
import { cleanBatchOrder, GEMINI_BATCH_LIST_MAX, MAX_BATCH_ORDER, MAX_PUBLISHED } from "./gemini-batch.js";

test("gemini batch order and limits match the golden fixture", () => {
  const inputs: [string, unknown][] = [
    ["empty order", []],
    ["keeps first occurrence and accepts keys outside the current list", ["design:t2", "design:t1", "design:t2", "design:t3", "design:gone"]],
    ["all kinds and ASCII word characters", ["deep:_", "research:ABC-123", "code:-", "design:ABC-123", "research:abc-123"]],
    ["string instead of array", "design:t1"],
    ["null instead of array", null],
    ["array-like object", { 0: "design:t1", length: 1 }],
    ["non-string in array", ["design:t1", 7]],
    ["invalid key", ["../etc"]],
    ["unknown kind", ["other:t1"]],
    ["uppercase kind", ["Design:t1"]],
    ["Hebrew id", ["research:שלום"]],
    ["empty id", ["deep:"]],
    ["leading whitespace", [" code:x"]],
    ["trailing line break", ["code:x\n"]],
    ["id length at limit", [`design:${"a".repeat(64)}`]],
    ["id length over limit", [`design:${"a".repeat(65)}`]],
    ["order length at limit", Array.from<string>({ length: 2000 }).fill("code:x")],
    ["order length over limit", Array.from({ length: 2001 }, (_, i) => `design:t${i}`)],
    ["duplicates still count toward the limit", Array.from<string>({ length: 2001 }).fill("code:x")],
  ];
  const cases = [
    { GEMINI_BATCH_LIST_MAX, MAX_PUBLISHED, MAX_BATCH_ORDER },
    // JSON null represents a rejected order (undefined in TypeScript).
    ...inputs.map(([name, input]) => ({ name, input, output: cleanBatchOrder(input) ?? null })),
  ];

  if (process.env.KESHER_GOLDEN_WRITE === "1") writeGolden("gemini_batch", cases);
  assert.equal(JSON.stringify(readGolden("gemini_batch")), JSON.stringify(cases));
});
