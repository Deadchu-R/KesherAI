import test from "node:test";
import assert from "node:assert/strict";
import { reasoningParts } from "./reasoning-trace.js";

test("splits multiple traces while preserving the answer and Hebrew steps", () => {
  const steps = "\n1. נציב את הערך `x = 4`\n2. נחשב את התוצאה\n";
  assert.deepEqual(reasoningParts(`Opening<think>${steps}</think>Middle<THINK>Check.</THINK>Answer`), [
    { kind: "answer", text: "Opening" },
    { kind: "reasoning", text: steps },
    { kind: "answer", text: "Middle" },
    { kind: "reasoning", text: "Check." },
    { kind: "answer", text: "Answer" },
  ]);
});

test("keeps literal tags in code and handles a trace that is still streaming", () => {
  const example = "This is `<think>` syntax.\n```xml\n<think>Example</think>\n```\n";
  assert.deepEqual(reasoningParts(example), [{ kind: "answer", text: example }]);
  assert.deepEqual(reasoningParts("<think>Working on it"), [{ kind: "reasoning", text: "Working on it" }]);
});
