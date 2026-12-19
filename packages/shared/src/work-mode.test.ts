import { test } from "node:test";
import assert from "node:assert/strict";
import { cleanWorkMode, lanesToRenew, nextClockTime, planWorkFill, workModeState, type WorkLane } from "./work-mode.js";

const NOW = new Date(2026, 11, 19, 11, 0, 0).getTime();
const lane = (executor: WorkLane["executor"], o: Partial<WorkLane> = {}): WorkLane => ({ executor, open: true, lanes: 1, running: 0, waiting: 0, ...o });

test("cleanWorkMode: agents 1-12 (default 3), known executors once, default the free/flat-rate ones", () => {
  assert.deepEqual(cleanWorkMode(undefined), { on: false, agents: 3, executors: ["ghostcli", "opencode", "gemini-code"] });
  assert.equal(cleanWorkMode({ agents: 40 }).agents, 12);
  assert.equal(cleanWorkMode({ agents: 0 }).agents, 1);
  assert.deepEqual(cleanWorkMode({ executors: ["claude", "claude", "antigravity", "x"] }).executors, ["claude"]);
});

test("workModeState: off, on, ended at its end time", () => {
  assert.equal(workModeState(undefined, NOW), "off");
  assert.equal(workModeState({ on: true }, NOW), "on");
  assert.equal(workModeState({ on: true, until: NOW + 1 }, NOW), "on");
  assert.equal(workModeState({ on: true, until: NOW }, NOW), "ended");
});

test("nextClockTime: today when ahead, tomorrow when passed, undefined for a bad value", () => {
  assert.equal(nextClockTime("15:00", NOW), new Date(2026, 11, 19, 15, 0).getTime());
  assert.equal(nextClockTime("09:30", NOW), new Date(2026, 11, 20, 9, 30).getTime());
  assert.equal(nextClockTime("25:00", NOW), undefined);
});

test("planWorkFill: wakes lanes with their own work first, then moves the next tasks to idle lanes, up to the target", () => {
  const plan = planWorkFill({
    settings: { on: true, agents: 3 },
    now: NOW,
    lanes: [lane("ghostcli", { lanes: 3, running: 1, waiting: 1 }), lane("opencode"), lane("gemini-code", { open: false, waiting: 2 })],
    candidates: [
      { id: "a", runBy: "ghostcli" },
      { id: "b", runBy: "gemini-code" },
      { id: "c", runBy: "antigravity" },
    ],
    fits: () => true,
  });
  assert.equal(plan.state, "on");
  assert.equal(plan.running, 1);
  assert.deepEqual(plan.wake, ["ghostcli"]);
  // "a" is taken by GhostCLI's own free lane; "b" waits on a closed executor and moves to a free lane.
  assert.deepEqual(plan.moves, [{ id: "b", from: "gemini-code", to: "ghostcli" }]);
});

test("planWorkFill: keeps the safety rules, never moves a hand-locked task, nothing when the target is met or it ended", () => {
  const lanes = [lane("ghostcli"), lane("opencode")];
  const base = { now: NOW, lanes, candidates: [{ id: "p", runBy: "antigravity" }, { id: "q", runBy: "antigravity", onlyThis: true }] };
  const safe = planWorkFill({ ...base, settings: { on: true, agents: 2 }, fits: (_id, to) => to === "opencode" });
  assert.deepEqual(safe.moves, [{ id: "p", from: "antigravity", to: "opencode" }]);
  assert.equal(safe.unfilled, 1);
  const met = planWorkFill({ ...base, lanes: [lane("ghostcli", { running: 1 }), lane("opencode", { running: 1 })], settings: { on: true, agents: 2 }, fits: () => true });
  assert.deepEqual(met.moves, []);
  const ended = planWorkFill({ ...base, settings: { on: true, agents: 2, until: NOW - 1 }, fits: () => true });
  assert.equal(ended.state, "ended");
  assert.deepEqual(ended.moves, []);
  assert.deepEqual(planWorkFill({ ...base, settings: { on: false }, fits: () => true }).moves, []);
});

test("planWorkFill: Claude Code and Codex are filled only when listed", () => {
  const p = planWorkFill({ settings: { on: true, agents: 1 }, now: NOW, lanes: [lane("claude")], candidates: [{ id: "x", runBy: "antigravity" }], fits: () => true });
  assert.deepEqual(p.moves, []);
  const q = planWorkFill({ settings: { on: true, agents: 1, executors: ["claude"] }, now: NOW, lanes: [lane("claude")], candidates: [{ id: "x", runBy: "antigravity" }], fits: () => true });
  assert.deepEqual(q.moves, [{ id: "x", from: "antigravity", to: "claude" }]);
});

test("lanesToRenew: a lane idle with work at two looks in a row is renewed", () => {
  const lanes = [lane("ghostcli", { waiting: 2 }), lane("opencode", { running: 1, waiting: 1 })];
  const first = lanesToRenew(new Set(), lanes);
  assert.deepEqual([...first.idle], ["ghostcli"]);
  assert.deepEqual(first.renew, []);
  assert.deepEqual(lanesToRenew(first.idle, lanes).renew, ["ghostcli"]);
});
