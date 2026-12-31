import assert from "node:assert/strict";
import { test } from "node:test";
import { readGolden, writeGolden } from "../../../tools/identity/golden.mjs";
import { ANSWER_WAIT_MS, outputRuleFrom, READER_NOTE } from "./gemini-reader.js";

test("gemini reader part 7: Rust identity fixture", () => {
  const files = [
    "", "  just a file  ", "## Common Ending\n\n> one\n>  two   three\r\n>\nafter\n> later", "common ending on this line > no\n> a\n\n> b",
    "COMMON ENDING\nno quote", "> before\ncommon ending\n  >  spaced\n\u00a0> nbsp", "הסיום\ncommon ending\n> ענה בעברית", "common ending\n>",
  ];
  const cases = [
    { kind: "words", result: [ANSWER_WAIT_MS, READER_NOTE] },
    ...files.map((file) => ({ kind: "rule", file, result: outputRuleFrom(file) })),
  ];
  if (process.env.KESHER_GOLDEN_WRITE === "1") writeGolden("gemini_reader_7", cases);
  assert.deepEqual(readGolden("gemini_reader_7").map((value: unknown) => JSON.stringify(value)), cases.map((value) => JSON.stringify(value)));
});
