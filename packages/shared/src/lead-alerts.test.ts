import assert from "node:assert/strict";
import { test } from "node:test";
import { FailureWatch, failedRunAlerts, leadAlertSettings, type FailureEvent } from "./lead-alerts.js";

const S = { on: true, count: 3, windowMin: 60 };
const MIN = 60_000;
const ev = (at: number, id: string, provider: string, side: FailureEvent["side"], reason = "boom"): FailureEvent => ({ at, taskId: id, provider, ...(side ? { side } : {}), reason });

test("settings: off by default, numbers clamped to their ranges", () => {
  assert.deepEqual(leadAlertSettings(), { on: false, count: 3, windowMin: 60 });
  assert.deepEqual(leadAlertSettings({ on: true, count: 1, windowMin: 99999 }), { on: true, count: 2, windowMin: 1440 });
  assert.equal(leadAlertSettings({ count: Number.NaN }).count, 3);
});

test("X failures of one kind in the window give ONE summary with ids, providers and the last reason", () => {
  const w = new FailureWatch();
  w.fail(ev(0, "t1", "gemini", "provider", "quota"));
  w.fail(ev(MIN, "t2", "ghostcli", "provider", "rate-limit"));
  assert.equal(w.due(2 * MIN, S).length, 0);
  w.fail(ev(3 * MIN, "t3", "gemini", "provider", "429 again"));
  const out = w.due(3 * MIN, S);
  assert.equal(out.length, 1);
  assert.match(out[0]!.text, /3 failures in 60 min: provider-side/);
  assert.match(out[0]!.text, /t1, t2, t3/);
  assert.match(out[0]!.text, /gemini, ghostcli/);
  assert.match(out[0]!.text, /Last: 429 again/);
  // The same window does not speak again, even with more failures.
  w.fail(ev(4 * MIN, "t4", "gemini", "provider"));
  w.fail(ev(5 * MIN, "t5", "gemini", "provider"));
  w.fail(ev(6 * MIN, "t6", "gemini", "provider"));
  assert.equal(w.due(6 * MIN, S).length, 0);
  // After the window the kind has nothing new, but the provider failed 3 in a row since: one streak message, once.
  assert.match(w.due(70 * MIN, S).map((m) => m.text).join(), /gemini failed 3 runs in a row/);
  assert.equal(w.due(71 * MIN, S).length, 0);
});

test("the kinds are told apart: our own guard, the provider and a model with no output do not mix", () => {
  const w = new FailureWatch();
  w.fail(ev(0, "a", "ghostcli", "ours", "privacy-scan"));
  w.fail(ev(MIN, "b", "gemini", "provider"));
  w.fail(ev(2 * MIN, "c", "local", "model", "no-output"));
  w.fail(ev(3 * MIN, "d", "ghostcli", "ours", "privacy-scan"));
  assert.equal(w.due(3 * MIN, S).length, 0);
  w.fail(ev(4 * MIN, "e", "ghostcli", "ours", "privacy-scan"));
  const out = w.due(4 * MIN, S);
  assert.equal(out.length, 1);
  assert.match(out[0]!.text, /own guards/);
  assert.doesNotMatch(out[0]!.text, /\bb\b/);
});

test("the same provider failing X runs in a row speaks once; a success starts it over; failures out of the window do not add up", () => {
  const w = new FailureWatch();
  // Spread over more than the window, so only the streak can fire.
  w.fail(ev(0, "a", "opencode", "model"));
  w.fail(ev(70 * MIN, "b", "opencode", "model"));
  assert.equal(w.due(70 * MIN, S).length, 0);
  w.ok("opencode");
  w.fail(ev(140 * MIN, "c", "opencode", "model"));
  assert.equal(w.due(140 * MIN, S).length, 0);
  w.fail(ev(210 * MIN, "d", "opencode", "model"));
  w.fail(ev(280 * MIN, "e", "opencode", "model"));
  const out = w.due(280 * MIN, S);
  assert.equal(out.length, 1);
  assert.match(out[0]!.text, /opencode failed 3 runs in a row/);
});

test("a stop by the user is never counted", () => {
  const w = new FailureWatch();
  for (let i = 0; i < 5; i++) w.fail(ev(i * MIN, `u${i}`, "gemini", "user"));
  assert.equal(w.due(5 * MIN, S).length, 0);
});

test("failed GitHub runs: one message per run, only real failures, names cleaned", () => {
  const told = new Set<number>();
  const runs = [
    { id: 3, name: "Release <build>", conclusion: "failure" },
    { id: 2, name: "Security", conclusion: "success" },
    { id: 1, name: "Security check", conclusion: "timed_out" },
  ];
  const out = failedRunAlerts(runs, told);
  assert.equal(out.length, 2);
  assert.match(out[0]!.text, /"Release build" \(failure, run 3\)/);
  assert.equal(failedRunAlerts(runs, told).length, 0);
});

test("failed GitHub runs: the branch is named (release builds run on release)", () => {
  const out = failedRunAlerts([{ id: 9, name: "Release", conclusion: "failure", branch: "release" }, { id: 8, name: "CI", conclusion: "failure" }], new Set());
  assert.match(out[0]!.text, /^GitHub run failed on release: "Release"/);
  assert.match(out[1]!.text, /^GitHub run failed on main: "CI"/);
});
