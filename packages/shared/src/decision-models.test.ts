import assert from "node:assert/strict";
import { test } from "node:test";
import { DECISION_MODELS, decisionPreflight, optionProbabilities, parseDecide } from "./decision-models.js";

test("parseDecide checks the prompt, 2-26 distinct options and the model id", () => {
  assert.deepEqual(parseDecide({ prompt: "Which?", options: [" a ", "b"] }), { prompt: "Which?", options: ["a", "b"] });
  assert.ok("error" in parseDecide({ prompt: "", options: ["a", "b"] }));
  assert.ok("error" in parseDecide({ prompt: "p", options: ["a"] }));
  assert.ok("error" in parseDecide({ prompt: "p", options: ["a", "a"] }));
  assert.ok("error" in parseDecide({ prompt: "p", options: ["a", "b"], model: "gpt" }));
  assert.ok(!("error" in parseDecide({ prompt: "p", options: ["a", "b"], model: "nemotron-3.5-decision-8b" })));
});

test("optionProbabilities is a softmax over the options' letters and adds up to 1", () => {
  const p = optionProbabilities(["x", "y", "z"], [{ token: " A", logprob: Math.log(0.6) }, { token: "B", logprob: Math.log(0.2) }, { token: "hello", logprob: -0.1 }]);
  assert.equal(p.length, 3);
  assert.ok(Math.abs(p[0]!.p - 0.75) < 1e-4);
  assert.ok(Math.abs(p[1]!.p - 0.25) < 1e-4);
  assert.ok(p[2]!.p < 1e-6);
});

test("decisionPreflight needs the graphics card and the disk space", () => {
  const m = DECISION_MODELS[0]!;
  assert.equal(decisionPreflight(m, { vramGb: 24, freeDiskGb: 100 }).ok, true);
  assert.equal(decisionPreflight(m, { vramGb: 4, freeDiskGb: 100 }).problems.length, 1);
  assert.equal(decisionPreflight(m, {}).ok, false);
  assert.equal(decisionPreflight(m, { vramGb: 24, freeDiskGb: 2 }).ok, false);
});
