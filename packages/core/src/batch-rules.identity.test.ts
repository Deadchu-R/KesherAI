import assert from "node:assert/strict";
import { test } from "node:test";
import { readGolden, writeGolden } from "../../../tools/identity/golden.mjs";
import { codeRules, designRules } from "@kesher/shared";
import { codeBatchEnding, designBatchEnding } from "@kesher/shared";

/**
 * R335: the batch rules and endings, as the TypeScript writes them. The Rust port
 * (`apps/kesherd/crates/kesher-core/src/batch_rules.rs`) replays this fixture.
 *
 * The endings take a list of `{ id }` items; the fixture records the input ids and the output text, so the Rust
 * test can rebuild the same call. The rules take no input, so they are recorded once each.
 */
test("batch rules and endings match the golden fixture", () => {
  const cases: unknown[] = [
    { name: "design rules", fn: "designRules", input: null, output: designRules() },
    { name: "code rules", fn: "codeRules", input: null, output: codeRules() },
  ];

  const endingCases: [string, (items: { id: string }[]) => string, unknown][] = [
    ["design ending, empty", designBatchEnding, []],
    ["design ending, one", designBatchEnding, [{ id: "a" }]],
    ["design ending, two", designBatchEnding, [{ id: "a" }, { id: "b" }]],
    ["design ending, three", designBatchEnding, [{ id: "a" }, { id: "b" }, { id: "c" }]],
    ["design ending, Hebrew id", designBatchEnding, [{ id: "שלום" }]],
    ["design ending, empty id", designBatchEnding, [{ id: "" }]],
    ["design ending, id with spaces", designBatchEnding, [{ id: "a b" }]],
    ["design ending, id with slash", designBatchEnding, [{ id: "x/y" }]],
    ["design ending, very long id", designBatchEnding, [{ id: "a".repeat(1000) }]],
    ["design ending, many items", designBatchEnding, Array.from({ length: 100 }, (_, i) => ({ id: `t${i}` }))],
    ["code ending, empty", codeBatchEnding, []],
    ["code ending, one", codeBatchEnding, [{ id: "a" }]],
    ["code ending, two", codeBatchEnding, [{ id: "a" }, { id: "b" }]],
    ["code ending, three", codeBatchEnding, [{ id: "a" }, { id: "b" }, { id: "c" }]],
    ["code ending, Hebrew id", codeBatchEnding, [{ id: "שלום" }]],
    ["code ending, empty id", codeBatchEnding, [{ id: "" }]],
    ["code ending, id with spaces", codeBatchEnding, [{ id: "a b" }]],
    ["code ending, id with slash", codeBatchEnding, [{ id: "x/y" }]],
    ["code ending, very long id", codeBatchEnding, [{ id: "a".repeat(1000) }]],
    ["code ending, many items", codeBatchEnding, Array.from({ length: 100 }, (_, i) => ({ id: `t${i}` }))],
  ];
  for (const [name, fn, input] of endingCases) {
    cases.push({ name, fn: fn === designBatchEnding ? "designBatchEnding" : "codeBatchEnding", input, output: fn(input as { id: string }[]) });
  }

  if (process.env.KESHER_GOLDEN_WRITE === "1") writeGolden("batch_rules", cases);
  assert.equal(JSON.stringify(readGolden("batch_rules")), JSON.stringify(cases));
});
