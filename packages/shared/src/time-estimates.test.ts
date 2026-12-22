import assert from "node:assert/strict";
import { test } from "node:test";
import { accuracyFactor, estimateBuild, estimateCategories, estimateTasks, isRealRun, runMs } from "./time-estimates.js";

const MIN = 60_000;
const hist = [
  { provider: "helpers", model: "m1", kind: "code", ms: 10 * MIN },
  { provider: "helpers", model: "m1", kind: "code", ms: 20 * MIN },
  { provider: "other", kind: "design", ms: 4 * MIN },
];

test("runMs uses the most specific measured history", () => {
  assert.deepEqual(runMs({ provider: "helpers", model: "m1", kind: "code" }, hist), { ms: 15 * MIN, basis: "model" });
  assert.equal(runMs({ provider: "x", kind: "code", estSteps: 3 }, []).basis, "steps");
});

test("estimateTasks counts the line: wait for the running task, then own run", () => {
  const now = 1_000_000_000;
  const out = estimateTasks(
    [
      { id: "a", provider: "helpers", model: "m1", kind: "code", running: true, startedAt: now - 5 * MIN },
      { id: "b", provider: "helpers", model: "m1", kind: "code", running: false, queuePos: 1 },
    ],
    hist,
    now,
  );
  assert.equal(out.find((e) => e.id === "a")!.estMinutes, 10);
  const b = out.find((e) => e.id === "b")!;
  assert.equal(b.estMinutes, 25);
  assert.equal(b.etaAt, now + 25 * MIN);
});

test("accuracy factor, build and category estimates", () => {
  assert.equal(accuracyFactor([{ estMs: 1, actualMs: 2 }]), 1);
  assert.equal(accuracyFactor(Array.from({ length: 3 }, () => ({ estMs: 10, actualMs: 15 }))), 1.5);
  const b = estimateBuild(0, [10 * MIN, 14 * MIN], 2 * MIN);
  assert.equal(b.estMinutes, 10);
  assert.equal(b.samples, 2);
  const c = estimateCategories([{ category: "x", runMinutes: 10 }, { category: "x", runMinutes: 5 }], 0);
  assert.deepEqual(c, [{ category: "x", open: 2, estMinutes: 15, etaAt: 15 * MIN }]);
});

test("estimateTasks: a provider with three lanes runs three at once", () => {
  const open = [1, 2, 3, 4].map((n) => ({ id: `t${n}`, provider: "ghostcli", kind: "task", running: false, queuePos: n }));
  const history = [{ provider: "ghostcli", kind: "task", ms: 600_000 }, { provider: "ghostcli", kind: "task", ms: 600_000 }];
  const got = estimateTasks(open, history, 0, 1, (p) => (p === "ghostcli" ? 3 : 1));
  assert.deepEqual(got.map((e) => e.estMinutes), [10, 10, 10, 20]);
});

test("runMs: a bigger task takes longer, and empty runs do not count as history", () => {
  const history = [
    { provider: "p", kind: "code", ms: 10 * MIN, steps: 20 },
    { provider: "p", kind: "code", ms: 20 * MIN, steps: 40 },
  ];
  assert.equal(runMs({ provider: "p", kind: "code", estSteps: 60 }, history).ms, 30 * MIN);
  assert.equal(isRealRun({ ms: 5_000 }), false, "marked as built without a run");
  assert.equal(isRealRun({ ms: 5 * MIN, steps: 1 }), false);
  assert.equal(isRealRun({ ms: 5 * MIN, steps: 12 }), true);
});
