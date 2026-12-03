import assert from "node:assert/strict";
import { test } from "node:test";
import { buildDeepPrompt, buildDeepSubmitPrompt, isDeepTopic, SUBMIT_TOOL, submitEnding } from "./research-deep.js";

test("isDeepTopic: explicit wins, then keyword, length and parts", () => {
  assert.equal(isDeepTopic("short topic"), false);
  assert.equal(isDeepTopic("short topic", true), true);
  assert.equal(isDeepTopic("deep dive into editors", false), false);
  assert.equal(isDeepTopic("deep dive into editors"), true);
  assert.equal(isDeepTopic("x".repeat(150)), true);
  assert.equal(isDeepTopic("a; b; c"), true);
  assert.equal(isDeepTopic("a; b"), false);
});

test("deep prompts: step 1 ends with the delivery ending (full report in chat when there is no tool), step 2 is the short submit", () => {
  const p = buildDeepPrompt({ id: 7, title: "KesherAI#7 t", topic: "t", context: "c", rule: "r" });
  assert.match(p, /Title the final report KesherAI#7\.\n\n/);
  assert.ok(p.endsWith(submitEnding([7])));
  assert.match(p, /no access to the tool, leave the FULL report here in the chat/);
  const s = buildDeepSubmitPrompt(7);
  assert.match(s, /Submit it as-is with the title KesherAI#7\./);
  assert.match(s, /\[paste the report here\]$/);
});

test("submit ending: full report through the connector with the exact KesherAI#N title, one retry, chat fallback, closing line", () => {
  const one = submitEnding([12]);
  assert.match(one, new RegExp(`Submit the FULL report \\(the whole text, not a summary\\) with the KesherAI connector's ${SUBMIT_TOOL} tool`));
  assert.match(one, /title must start with "KesherAI#<n>" exactly as written in this prompt \(KesherAI#12\)/);
  assert.match(one, /returns an error, copy the error text into the chat and try the same call once more/);
  assert.match(one, /no access to the tool, leave the FULL report here in the chat/);
  const last = one.split("\n").at(-1)!;
  assert.match(last, /"נחקרו: #12"/);
  assert.match(last, /"לא הוגשו: #<n> <reason>"/);
  const many = submitEnding([3, 5]);
  assert.match(many, /one call per research/);
  assert.match(many, /"נחקרו: #3 #5"/);
  assert.match(many, /FULL reports here/);
});
