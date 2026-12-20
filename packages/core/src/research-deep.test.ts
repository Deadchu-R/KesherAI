import assert from "node:assert/strict";
import { test } from "node:test";
import { buildDeepPrompt, buildDeepSubmitPrompt, isDeepTopic, SUBMIT_TOOL, topicPart, submitEnding } from "./research-deep.js";

test("isDeepTopic: explicit wins, then keyword only (length and parts no longer trigger deep)", () => {
  assert.equal(isDeepTopic("short topic"), false);
  assert.equal(isDeepTopic("short topic", true), true);
  assert.equal(isDeepTopic("deep dive into editors", false), false);
  assert.equal(isDeepTopic("deep dive into editors"), true);
  assert.equal(isDeepTopic("מחקר מעמיק על עורכים"), true);
  assert.equal(isDeepTopic("x".repeat(200)), false);
  assert.equal(isDeepTopic("a; b; c"), false);
  assert.equal(isDeepTopic("compare Cursor and Windsurf"), false);
  assert.equal(isDeepTopic("שוק עורכי התמונות"), false);
});

test("isDeepTopic: measures the topic only (no size prefix, no done-when tail); broad topics are no longer auto-deep", () => {
  const tail = " (done when: " + "the report lists the libraries, their licences, the sizes and a recommendation. ".repeat(3) + ")";
  assert.equal(isDeepTopic("L: Repo Map with Tree-sitter" + tail), false);
  assert.equal(isDeepTopic("M: Readability+Turndown, Accessibility Snapshots, Stagehand-style action cache" + tail), false);
  assert.equal(isDeepTopic("L: whisper.cpp + Kokoro TTS + FFmpeg keyframes" + tail), false);
  assert.equal(isDeepTopic("S: Competitor landscape for local AI editors" + tail), false);
  assert.equal(isDeepTopic("compare Cursor and Windsurf"), false);
  assert.equal(isDeepTopic("שוק עורכי התמונות"), false);
  assert.equal(isDeepTopic("L: " + "x".repeat(200)), false);
  assert.equal(topicPart("M: Foo (done when: bar)"), "Foo");
  assert.equal(isDeepTopic("L: Deep analysis of Foo" + tail), true);
  assert.equal(isDeepTopic("L: Foo" + tail, true), true);
});

test("deep prompts: step 1 ends with the delivery ending (full report in chat when there is no tool), step 2 is the short submit", () => {
  const p = buildDeepPrompt({ id: 7, title: "KesherAI#7 t", topic: "t", context: "c", rule: "r" });
  assert.match(p, /Title the final report KesherAI#7\.\n\n/);
  assert.ok(p.endsWith(submitEnding([7])));
  assert.match(p, /no access to the tool, leave the FULL report here in the chat/);
  const s = buildDeepSubmitPrompt(7);
  assert.match(s, /Submit it as-is with the title KesherAI#7\./);
  assert.match(s, /\[paste the report here\]$/);
  assert.match(s, /regular Gemini chat with the KesherAI connector on, not the Deep Research chat/);
});

test("submit ending: full report through the connector with the exact KesherAI#N title, one retry, chat fallback, closing line", () => {
  const one = submitEnding([12]);
  assert.match(one, new RegExp(`Submit the FULL report \\(the whole text, not a summary\\) with the KesherAI connector's ${SUBMIT_TOOL} tool`));
  assert.match(one, /title must start with "KesherAI#12" exactly as written in this prompt\./);
  assert.match(one, /returns an error, copy the error text into the chat and try the same call once more/);
  assert.match(one, /no access to the tool, leave the FULL report here in the chat/);
  const last = one.split("\n").at(-1)!;
  assert.match(last, /"נחקרו: #12"/);
  assert.match(last, /"לא הוגשו: #12 and a short reason"/);
  const many = submitEnding([3, 5]);
  assert.match(many, /one call per research/);
  assert.match(many, /"נחקרו: #3 #5"/);
  assert.match(many, /FULL reports here/);
});

test("a built single-research prompt has no unfilled placeholder", () => {
  const p = buildDeepPrompt({ id: 7, title: "KesherAI#7 topic", topic: "topic", context: "ctx", rule: "rule" });
  assert.doesNotMatch(p, /<n>|<reason>|<id>|\{\{|undefined|\[object/);
  assert.doesNotMatch(submitEnding([7]), /<[a-z]+>/);
  assert.doesNotMatch(submitEnding([3, 5]), /<[a-z]+>/);
});
