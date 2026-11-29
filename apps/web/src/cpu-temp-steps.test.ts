import { test } from "node:test";
import assert from "node:assert/strict";
import { stepView } from "./cpu-temp-steps";

const base = { installed: true, running: false };

test("stepView: nothing started, then downloading", () => {
  assert.equal(stepView(undefined).phase, "idle");
  assert.equal(stepView({ installed: false, running: false }).phase, "idle");
  assert.equal(stepView({ installed: false, running: false, busy: "installing" }).phase, "download");
});

test("stepView: the open prompt is step 1 waiting, with the hint and no retry", () => {
  const v = stepView({ ...base, busy: "starting", prompt: "waiting" });
  assert.deepEqual([v.phase, v.steps, v.hint, v.retry], ["waiting", ["active", "todo", "todo"], true, false]);
  assert.equal(stepView({ ...base, busy: "starting" }).phase, "waiting");
});

test("stepView: approved moves on to the driver step; running is all done", () => {
  assert.deepEqual(stepView({ ...base, busy: "starting", prompt: "approved" }).steps, ["done", "active", "todo"]);
  const v = stepView({ ...base, running: true, prompt: "approved" });
  assert.deepEqual([v.phase, v.steps], ["done", ["done", "done", "done"]]);
});

test("stepView: declined and timed out are told apart, both allow trying again", () => {
  for (const p of ["declined", "timeout"] as const) {
    const v = stepView({ ...base, prompt: p });
    assert.deepEqual([v.phase, v.steps[0], v.retry, v.hint], [p, "failed", true, true]);
  }
});
