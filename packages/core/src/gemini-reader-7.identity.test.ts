import assert from "node:assert/strict";
import { test } from "node:test";
import { readGolden, writeGolden } from "../../../tools/identity/golden.mjs";
import { ANSWER_WAIT_MS, buildPrompt, outputRuleFrom, READER_NOTE, readerTools } from "./gemini-reader.js";

test("gemini reader part 7: Rust identity fixture", async () => {
  const files = [
    "", "  just a file  ", "## Common Ending\n\n> one\n>  two   three\r\n>\nafter\n> later", "common ending on this line > no\n> a\n\n> b",
    "COMMON ENDING\nno quote", "> before\ncommon ending\n  >  spaced\n\u00a0> nbsp", "הסיום\ncommon ending\n> ענה בעברית", "common ending\n>",
  ];
  const topics = ["", "  # כותרת  ", "> * - short topic", "a".repeat(41), `${"word ".repeat(9)}end`, `${"מחקר ".repeat(7)}😀 ${"ב".repeat(20)}`, "line\none\u00a0two\ttabs", "x".repeat(400), "KesherAI"];
  const prompts = topics.flatMap((topic) =>
    [{ kind: "research" as const }, { kind: "research" as const, deep: true }, { kind: "plan" as const }, { kind: "research" as const, rule: "  חוק  " }, { kind: "research" as const, rule: `${"r".repeat(3001)}` }, { kind: "research" as const, rule: "   " }].map((more) => ({ id: 7, topic, ...more })),
  );
  const cases = [
    ...prompts.map((p) => ({ kind: "prompt", p, result: buildPrompt(p) })),
    { kind: "words", result: [ANSWER_WAIT_MS, READER_NOTE] },
    ...files.map((file) => ({ kind: "rule", file, result: outputRuleFrom(file) })),
  ];
  const last = { title: "T", file: "f.md", tasks: 3 };
  const views = [
    { settings: { on: true }, status: "signed-in", lastNote: "נקרא", results: [{ title: "old", file: "o.md", tasks: 1 }, last] },
    { settings: { on: false }, status: "unknown", results: [] },
    { settings: { on: false }, status: "error", lastNote: "", results: [last] },
  ];
  for (const view of views) {
    const [tool] = readerTools({ view: async () => view } as never);
    cases.push({ kind: "status", view, result: await tool!.run({} as never, {} as never) } as never);
    if (view === views[0]) cases.push({ kind: "spec", result: tool!.spec } as never);
  }
  if (process.env.KESHER_GOLDEN_WRITE === "1") writeGolden("gemini_reader_7", cases);
  assert.deepEqual(readGolden("gemini_reader_7").map((value: unknown) => JSON.stringify(value)), cases.map((value) => JSON.stringify(value)));
});
