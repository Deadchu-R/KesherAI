import assert from "node:assert/strict";
import { test } from "node:test";
import { FANOUT_TRACE_LIMITS, fanoutCounts, parseFanoutTrace } from "./fanout-trace.js";

test("a stored trace is read with every field checked and cut", () => {
  const t = parseFanoutTrace({
    question: "  q  ",
    at: 5,
    ms: -3,
    hops: [
      { role: "worker", index: 0, subtask: "x".repeat(900), confidence: 7, findings: ["a", 3, "", "b"], openQuestions: "no", text: "  ", failed: "yes" },
      { role: "hacker" },
      null,
    ],
  });
  assert.ok(t);
  assert.equal(t.question, "q");
  assert.equal(t.ms, 0);
  assert.equal(t.hops.length, 1);
  const h = t.hops[0]!;
  assert.equal(h.subtask!.length, FANOUT_TRACE_LIMITS.subtask);
  assert.equal(h.confidence, 1);
  assert.deepEqual(h.findings, ["a", "b"]);
  assert.equal(h.openQuestions, undefined);
  assert.equal(h.text, undefined);
  assert.equal(h.failed, undefined);
});

test("a trace without a question, time or known hops is refused, and long ones are capped", () => {
  assert.equal(parseFanoutTrace({ at: 1, hops: [{ role: "planner" }] }), undefined);
  assert.equal(parseFanoutTrace({ question: "q", hops: [{ role: "planner" }] }), undefined);
  assert.equal(parseFanoutTrace({ question: "q", at: 1, hops: [] }), undefined);
  assert.equal(parseFanoutTrace("nope"), undefined);
  const many = parseFanoutTrace({ question: "q", at: 1, hops: Array.from({ length: 20 }, () => ({ role: "worker" })) });
  assert.equal(many?.hops.length, FANOUT_TRACE_LIMITS.hops);
});

test("counts workers and failed workers only", () => {
  const t = parseFanoutTrace({ question: "q", at: 1, hops: [{ role: "planner", failed: true }, { role: "worker" }, { role: "worker", failed: true }] })!;
  assert.deepEqual(fanoutCounts(t), { workers: 2, failed: 1 });
});
