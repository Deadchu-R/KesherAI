import { test } from "node:test";
import assert from "node:assert/strict";
import type { WorkLane, WorkModeSettings } from "@kesher/shared";
import { applyWorkModeChange, WorkModeKeeper, workModeStatus } from "./work-mode-keeper.js";

const NOW = new Date(2026, 11, 19, 11, 0, 0).getTime();

function setup(settings: WorkModeSettings, lanes: WorkLane[], candidates: Array<{ id: string; runBy: string }>) {
  const moved: string[] = [];
  let wakes = 0;
  const notes: string[] = [];
  let clock = NOW;
  const keeper = new WorkModeKeeper({
    settings: () => settings,
    turnOff: async () => void (settings.on = false),
    snapshot: async () => ({ lanes, candidates, fits: () => true }),
    move: async (id, to) => {
      if (id === "bad") throw new Error("Not for GhostCLI: private");
      moved.push(`${id}>${to}`);
    },
    wake: () => void wakes++,
    notify: (t) => void notes.push(t),
    now: () => clock,
  });
  return { keeper, moved, notes, wakes: () => wakes, tick: (ms = 0) => ((clock += ms), keeper.tick()) };
}

test("keeper: off does nothing; on moves the next task to an idle lane and wakes the lines", async () => {
  const off = setup({ on: false }, [{ executor: "ghostcli", open: true, lanes: 1, running: 0, waiting: 0 }], [{ id: "a", runBy: "antigravity" }]);
  await off.tick();
  assert.deepEqual(off.moved, []);
  assert.equal(off.wakes(), 0);
  const on = setup({ on: true, agents: 1 }, [{ executor: "ghostcli", open: true, lanes: 1, running: 0, waiting: 0 }], [{ id: "bad", runBy: "antigravity" }, { id: "a", runBy: "antigravity" }]);
  await on.tick();
  // The refused move is written down; the plan's move of "bad" failed, so "a" waits for the next look.
  assert.deepEqual(on.moved, []);
  assert.equal(on.keeper.status().events[0]?.kind, "error");
  assert.equal(on.wakes(), 1);
});

test("keeper: a lane idle with work at two looks is renewed; at the end time the mode turns off and says so", async () => {
  const settings: WorkModeSettings = { on: true, agents: 2, until: NOW + 5 * 60_000 };
  const k = setup(settings, [{ executor: "opencode", open: true, lanes: 1, running: 0, waiting: 2 }], []);
  await k.tick();
  assert.equal(k.keeper.status().events.filter((e) => e.kind === "renew").length, 0);
  await k.tick(60_000);
  assert.equal(k.keeper.status().events.filter((e) => e.kind === "renew").length, 1);
  assert.equal(k.keeper.status().last?.target, 2);
  const end = await k.tick(10 * 60_000);
  assert.equal(end?.state, "ended");
  assert.equal(settings.on, false);
  assert.equal(k.notes.length, 1);
  assert.equal(k.keeper.status().state, "off");
});

test("applyWorkModeChange: checks each value; an end time that passed does not stop a new start", () => {
  const a = applyWorkModeChange(undefined, { on: true, agents: 4, until: "15:00", executors: ["ghostcli", "claude"] }, NOW);
  assert.deepEqual(a, { on: true, agents: 4, until: new Date(2026, 11, 19, 15, 0).getTime(), executors: ["ghostcli", "claude"] });
  assert.throws(() => applyWorkModeChange(a, { agents: 13 }, NOW), /agents/);
  assert.throws(() => applyWorkModeChange(a, { until: "soon" }, NOW), /until/);
  assert.throws(() => applyWorkModeChange(a, { executors: ["antigravity"] }, NOW), /executors/);
  assert.equal(applyWorkModeChange(a, { until: "" }, NOW).until, undefined);
  assert.equal(applyWorkModeChange({ on: false, until: NOW - 1 }, { on: true }, NOW).until, undefined);
  assert.equal(workModeStatus({ config: { taskInbox: { workMode: a } } }).state, "off");
});
