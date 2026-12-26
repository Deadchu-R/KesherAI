import assert from "node:assert/strict";
import { test } from "node:test";
import { readFileSync } from "node:fs";
import { LISTED_GOAL_CHARS, followStep, sameGoal, waitedWords } from "./who-waits-view";

test("who waits: how long, and the follow card's step for each status", () => {
  assert.equal(waitedWords(0, 1000, false), "");
  assert.equal(waitedWords(1, 6 * 60_000, false), "waiting 6 min");
  assert.equal(waitedWords(1, 3 * 3600_000, true), "מחכה 3 שע׳");
  assert.deepEqual(followStep("queued"), { step: 0, failed: false });
  assert.deepEqual(followStep("partial"), { step: 2, failed: false });
  assert.deepEqual(followStep("needs-approval"), { step: 1, failed: false });
  assert.deepEqual(followStep("failed"), { step: 3, failed: true });
});

test("the follow card finds a long message's task although the list cuts its goal", () => {
  const goal = "x".repeat(2000);
  assert.ok(sameGoal(goal.slice(0, LISTED_GOAL_CHARS), goal));
  assert.ok(sameGoal("short", "short"));
  assert.ok(!sameGoal("short", "short and more"));
  const core = readFileSync(new URL("../../../packages/core/src/inbox-light.ts", import.meta.url), "utf8");
  assert.match(core, new RegExp(`LIGHT_GOAL_CHARS = ${LISTED_GOAL_CHARS};`));
});
