import test from "node:test";
import assert from "node:assert/strict";
import { AGENT_SANDBOX_PARTITION, stripUnicodeTags, taintObservation } from "./agent-sandbox.js";

test("hidden Unicode tags are removed", () => {
  const hidden = String.fromCodePoint(0xe0041, 0xe0042);
  assert.equal(stripUnicodeTags(`he${hidden}llo`), "hello");
});

test("observations are cleaned and marked untrusted", () => {
  const hidden = String.fromCodePoint(0xe0041);
  assert.deepEqual(taintObservation({ title: `a${hidden}b`, links: [`c${hidden}`] }), { title: "ab", links: ["c"], untrusted: true });
  assert.deepEqual(taintObservation("x"), { content: "x", untrusted: true });
});

test("the sandbox partition persists under its own name", () => {
  assert.equal(AGENT_SANDBOX_PARTITION, "persist:agent-sandbox");
});
