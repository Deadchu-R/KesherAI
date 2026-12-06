import assert from "node:assert/strict";
import { test } from "node:test";
import { FANOUT_TRACE_KIND, fanoutFromResult, hopName, orderedHops, shortDuration, traceFromData } from "./fanout-surface.js";

const trace = {
  question: "Which engine for a phone game?\nmore",
  at: 1765000000000,
  ms: 12500,
  hops: [
    { role: "planner", model: "lead", ms: 900 },
    { role: "worker", index: 1, subtask: "Unreal on phones?", findings: ["heavy"], confidence: 0.6 },
    { role: "worker", index: 0, subtask: "Unity on phones?", failed: true },
    { role: "synthesizer", ms: 12500 },
  ],
};

test("a fanout step opens a Team answer item with its stored trace", () => {
  const it = fanoutFromResult("fanout_synthesize", true, { surface: { kind: FANOUT_TRACE_KIND, data: trace } });
  assert.equal(it?.kind, "fanout-trace");
  assert.equal(it?.id, "fanout-1765000000000");
  assert.equal(it?.title, "Which engine for a phone game?");
  assert.equal(traceFromData(it?.data)?.hops.length, 4);
});

test("other steps, failed steps and damaged data open nothing", () => {
  assert.equal(fanoutFromResult("delegate", true, { surface: { kind: FANOUT_TRACE_KIND, data: trace } }), undefined);
  assert.equal(fanoutFromResult("fanout_synthesize", false, { surface: { kind: FANOUT_TRACE_KIND, data: trace } }), undefined);
  assert.equal(fanoutFromResult("fanout_synthesize", true, { surface: { kind: FANOUT_TRACE_KIND, data: { question: "q", at: 1, hops: [{ role: "boss" }] } } }), undefined);
  assert.equal(traceFromData("{not json"), undefined);
});

test("hops are shown planner first, workers by number, synthesizer last", () => {
  const t = traceFromData(JSON.stringify(trace))!;
  assert.deepEqual(orderedHops(t.hops).map((h) => hopName(h, false)), ["Planner", "Worker 1", "Worker 2", "Synthesizer"]);
  assert.equal(hopName(t.hops[1]!, true), "עובד 2");
});

test("durations read short in both languages", () => {
  assert.equal(shortDuration(850, false), "850 ms");
  assert.equal(shortDuration(12500, false), "13 s");
  assert.equal(shortDuration(125000, false), "2:05 min");
  assert.equal(shortDuration(125000, true), "2:05 דק'");
});
