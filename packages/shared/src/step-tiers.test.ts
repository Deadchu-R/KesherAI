import { test } from "node:test";
import assert from "node:assert/strict";
import { STEP_RULES_MAX, stepRulesOf, tierOfVerdict, withStepRule } from "./step-tiers.js";

test("step tiers: verdicts map to the three tiers", () => {
  assert.deepEqual(["allow", "ask", "deny"].map((v) => tierOfVerdict(v as "allow")), ["always", "ask", "blocked"]);
});

test("step tiers: a rule replaces the same key and the list keeps the newest", () => {
  let rules = withStepRule(undefined, { key: "cmd:node a", tier: "always", at: 1 });
  rules = withStepRule(rules, { key: "cmd:node a", tier: "blocked", at: 2 });
  assert.deepEqual(rules, [{ key: "cmd:node a", tier: "blocked", at: 2 }]);
  for (let i = 0; i < STEP_RULES_MAX + 5; i++) rules = withStepRule(rules, { key: `cmd:x${i}`, tier: "always", at: i });
  assert.equal(rules.length, STEP_RULES_MAX);
  assert.equal(rules.at(-1)!.key, `cmd:x${STEP_RULES_MAX + 4}`);
});

test("step tiers: stored rules are cleaned", () => {
  const out = stepRulesOf([{ key: "cmd:a", tier: "always", at: 1 }, { key: "cmd:a", tier: "blocked", at: 2 }, { key: "", tier: "always" }, { key: "x".repeat(500), tier: "always" }, { key: "k", tier: "ask" }, null, "junk"]);
  assert.deepEqual(out, [{ key: "cmd:a", tier: "blocked", at: 2 }]);
  assert.deepEqual(stepRulesOf("nope"), []);
});
