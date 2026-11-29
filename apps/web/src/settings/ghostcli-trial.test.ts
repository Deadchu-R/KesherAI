import { test } from "node:test";
import assert from "node:assert/strict";
import type { RelayReport, RelayRun } from "@kesher/shared";
import { agoParts, hasTrialData, trialVerdict } from "./ghostcli-trial.js";

const NOW = 1_800_000_000_000;
const MIN = 60_000;
const run = (status: RelayRun["status"], minsAgo: number): RelayRun => ({ at: NOW - minsAgo * MIN, id: "t", model: "m", status, ms: MIN });
const report = (over: Partial<RelayReport>): RelayReport => ({ probes: 0, probesOk: 0, runs: 0, done: 0, partial: 0, failed: 0, handedOff: 0, rateLimited: 0, recent: [], byHour: [], ...over });
const health = (ok: boolean, minsAgo: number) => ({ at: NOW - minsAgo * MIN, ok, ms: 900, model: "m", note: "" });

test("a fresh answered check is working, counted from the check", () => {
  assert.deepEqual(trialVerdict(report({ health: health(true, 4), probes: 1, probesOk: 1 }), NOW), { kind: "working", minutesAgo: 4 });
});

test("a finished run newer than the check counts as the last answer", () => {
  const r = report({ health: health(true, 30), recent: [run("done", 2)], runs: 1 });
  assert.deepEqual(trialVerdict(r, NOW), { kind: "working", minutesAgo: 2 });
});

test("a failed check after the last answer is down, with the time of the check", () => {
  const r = report({ health: health(false, 10), recent: [run("done", 120)], runs: 1 });
  assert.deepEqual(trialVerdict(r, NOW), { kind: "down", at: NOW - 10 * MIN });
});

test("a run that finished after a failed check means it answers again", () => {
  const r = report({ health: health(false, 10), recent: [run("partial", 3)], runs: 1 });
  assert.deepEqual(trialVerdict(r, NOW), { kind: "working", minutesAgo: 3 });
});

test("the newest run ending in too many requests is limited", () => {
  const r = report({ health: health(true, 20), recent: [run("rate-limited", 5), run("done", 40)], runs: 2 });
  assert.deepEqual(trialVerdict(r, NOW), { kind: "limited", at: NOW - 5 * MIN });
});

test("runs that only failed, with no answer at all, are down", () => {
  assert.deepEqual(trialVerdict(report({ recent: [run("failed", 7)], runs: 1 }), NOW), { kind: "down", at: NOW - 7 * MIN });
});

test("a handed-off run alone is not a verdict", () => {
  assert.deepEqual(trialVerdict(report({ recent: [run("handed-off", 7)], runs: 1 }), NOW), { kind: "unknown" });
});

test("a clock that is behind never gives negative minutes", () => {
  assert.deepEqual(trialVerdict(report({ health: health(true, -5) }), NOW), { kind: "working", minutesAgo: 0 });
});

test("hasTrialData is false only for an empty or missing report", () => {
  assert.equal(hasTrialData(undefined), false);
  assert.equal(hasTrialData(report({})), false);
  assert.equal(hasTrialData(report({ runs: 1 })), true);
  assert.equal(hasTrialData(report({ health: health(true, 1) })), true);
});

test("agoParts picks the unit", () => {
  assert.deepEqual(agoParts(0), { unit: "now", n: 0 });
  assert.deepEqual(agoParts(4), { unit: "min", n: 4 });
  assert.deepEqual(agoParts(60), { unit: "hour", n: 1 });
  assert.deepEqual(agoParts(1500), { unit: "day", n: 1 });
});
