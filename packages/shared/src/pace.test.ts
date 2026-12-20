import { test } from "node:test";
import assert from "node:assert/strict";
import { calibrate, estimateEta, estimateQueued, etaRangeText, recentPace, recordRun, type PaceRun } from "./pace.js";

const MIN = 60000;
const done = (id: string, est: number, fin: number, minutes: number): PaceRun => ({ taskId: id, executor: "claude", model: "m", kind: "code", startedAt: 0, stepAt: [], estSteps: est, endedAt: minutes * MIN, finalSteps: fin });

test("calibrate learns seconds per step and the real ratio", () => {
  const c = calibrate([done("a", 22, 100, 50), done("b", 20, 80, 40), done("c", 10, 50, 25)], { executor: "claude", model: "m", kind: "code" })!;
  assert.equal(c.runs, 3);
  assert.ok(Math.abs(c.ratio - 100 / 22) < 1e-9);
  assert.equal(c.secPerStep, 30);
  assert.equal(calibrate([], { executor: "claude" }), undefined);
});

test("calibrate falls back to the executor alone", () => {
  assert.equal(calibrate([done("a", 10, 20, 10)], { executor: "claude", model: "x", kind: "design" })?.runs, 1);
  assert.equal(calibrate([done("a", 10, 20, 10)], { executor: "codex" }), undefined);
});

test("estimateEta corrects the estimate and gives an ordered range", () => {
  const hist = [done("a", 22, 100, 50), done("b", 20, 80, 40), done("c", 10, 50, 25)];
  const run: PaceRun = { taskId: "r", executor: "claude", model: "m", kind: "code", startedAt: 0, estSteps: 22, stepAt: Array.from({ length: 10 }, (_, i) => (i + 1) * 30000) };
  const e = estimateEta(run, hist, 300000);
  assert.equal(e.estSteps, 100);
  assert.equal(e.steps, 10);
  assert.ok(e.etaRange[0] < e.eta && e.eta < e.etaRange[1]);
  assert.ok(e.eta > 300000);
  assert.equal(e.confidence, "high");
});

test("estimateEta without history is low confidence", () => {
  const e = estimateEta({ taskId: "r", executor: "x", startedAt: 0, stepAt: [1000], estSteps: 10 }, [], 60000);
  assert.equal(e.confidence, "low");
  assert.ok(e.etaRange[0] < e.etaRange[1]);
});

test("recentPace, recordRun, queue and range text", () => {
  assert.equal(recentPace({ taskId: "r", executor: "x", startedAt: 0, stepAt: [] }, 1000), 0);
  assert.equal(recentPace({ taskId: "r", executor: "x", startedAt: 0, stepAt: [30000, 60000] }, 60000), 2);
  assert.equal(recordRun([done("a", 1, 1, 1)], done("a", 2, 2, 2)).length, 1);
  const q = estimateQueued(3, [10 * MIN, 20 * MIN], 30 * MIN, 0);
  assert.equal(q.start, 40 * MIN);
  assert.equal(q.eta, 70 * MIN);
  const d = new Date(2026, 11, 20, 16, 50).getTime();
  assert.equal(etaRangeText([d, d + 30 * MIN]), "16:50–17:20");
});
