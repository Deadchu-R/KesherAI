import assert from "node:assert/strict";
import { test } from "node:test";
import { buildDeepPrompt, buildDeepSubmitPrompt, isDeepTopic } from "./research-deep.js";

test("isDeepTopic: explicit wins, then keyword, length and parts", () => {
  assert.equal(isDeepTopic("short topic"), false);
  assert.equal(isDeepTopic("short topic", true), true);
  assert.equal(isDeepTopic("deep dive into editors", false), false);
  assert.equal(isDeepTopic("deep dive into editors"), true);
  assert.equal(isDeepTopic("x".repeat(150)), true);
  assert.equal(isDeepTopic("a; b; c"), true);
  assert.equal(isDeepTopic("a; b"), false);
});

test("deep prompts: step 1 has no connector instructions, step 2 is the short submit", () => {
  const p = buildDeepPrompt({ id: 7, title: "KesherAI#7 t", topic: "t", context: "c", rule: "r" });
  assert.match(p, /Title the final report KesherAI#7\.$/);
  assert.doesNotMatch(p, /connector|kesher_submit/i);
  const s = buildDeepSubmitPrompt(7);
  assert.match(s, /Submit it as-is with the title KesherAI#7\./);
  assert.match(s, /\[paste the report here\]$/);
});
