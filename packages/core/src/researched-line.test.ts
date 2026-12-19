import assert from "node:assert/strict";
import { test } from "node:test";
import { agentBatchPrompt, agentPrompt, agentTextPrompt, manualBatchPrompt, parseResearchedLine, researchedRule, schedulePrompt } from "@kesher/shared";
import { MISSING_LINE_NOTE, buildPrompt, researchedIn } from "./gemini-reader.js";
import { buildBatchPrompt } from "./research-batch.js";
import { buildDeepPrompt, buildDeepSubmitPrompt } from "./research-deep.js";

test("closing line: every prompt builder carries the shared rule", () => {
  assert.ok(buildPrompt({ id: 5, kind: "research", topic: "t" }).prompt.includes(researchedRule([5])));
  assert.ok(buildPrompt({ id: 5, kind: "research", topic: "t", deep: true }).prompt.includes(researchedRule([5])));
  assert.ok(buildDeepPrompt({ id: 6, title: "KesherAI#6 t", topic: "t", context: "c", rule: "r" }).includes(researchedRule([6])));
  assert.ok(buildDeepSubmitPrompt(7).includes(researchedRule([7])));
  const items = [{ id: 3, title: "KesherAI#3 a", topic: "a" }, { id: 4, title: "KesherAI#4 b", topic: "b" }];
  assert.ok(buildBatchPrompt(items, { prefix: "KesherAI research:", context: "c", rule: "r" }).includes(researchedRule([3, 4])));
  const item = { id: "9", title: "KesherAI#9 x", prompt: "p" };
  for (const p of [agentPrompt(item, "e", "A"), agentBatchPrompt(item, "e"), agentTextPrompt(item, "e", "A")]) assert.ok(p.includes(researchedRule([9])));
  assert.ok(schedulePrompt("A").includes(researchedRule([])));
  assert.ok(manualBatchPrompt("A").includes(researchedRule([])));
});

test("closing line: parsed in Hebrew and English", () => {
  assert.deepEqual(parseResearchedLine("report\n\nנחקרו: #65, #66, #70"), { done: [65, 66, 70], not: [] });
  assert.deepEqual(parseResearchedLine("report\n**Researched: #65, #66**"), { done: [65, 66], not: [] });
  assert.deepEqual(parseResearchedLine("x\nנחקרו: #65\nלא נחקרו: #70"), { done: [65], not: [70] });
  assert.deepEqual(parseResearchedLine("x\nNot researched: KesherAI#70"), { done: [], not: [70] });
  assert.equal(parseResearchedLine("no such line, but I said נחקרו: #5 in the middle"), undefined);
});

test("closing line: a research not listed is not marked done", () => {
  assert.equal(researchedIn(parseResearchedLine("נחקרו: #1, #2"), 3), false);
  assert.equal(researchedIn(parseResearchedLine("נחקרו: #1\nלא נחקרו: #2"), 2), false);
  assert.equal(researchedIn(parseResearchedLine("נחקרו: #1, #2"), 2), true);
  assert.equal(researchedIn(undefined, 2), true);
  assert.match(MISSING_LINE_NOTE, /נחקרו/);
});
