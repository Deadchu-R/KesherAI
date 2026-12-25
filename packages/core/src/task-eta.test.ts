import assert from "node:assert/strict";
import { test } from "node:test";
import { defaultLanes, etaAccuracy, etaOf, resetEtaMemory, type EtaInput } from "./task-eta.js";

const now = 1_800_000_000_000;
const minute = 60_000;

function queuedTask(id: string, runBy: EtaInput["t"]["runBy"] = "claude"): EtaInput {
  return { id, kind: "code", estSteps: 6, t: { status: "queued", runBy } };
}

test("etaOf returns empty estimates for an empty task list", () => {
  assert.deepEqual(etaOf([], now), { tasks: new Map(), categories: [], runMinutes: new Map() });
});

test("etaOf estimates a single queued task from its steps", () => {
  const { tasks, runMinutes } = etaOf([queuedTask("task")], now);

  assert.deepEqual(tasks, new Map([
    ["task", { id: "task", estMinutes: 2, etaAt: now + 2 * minute, basis: "steps" }],
  ]));
  assert.deepEqual(runMinutes, new Map([["task", 2]]));
});

test("defaultLanes gives Codex and GhostCLI three lanes and other providers one", () => {
  assert.equal(defaultLanes("codex"), 3);
  assert.equal(defaultLanes("ghostcli"), 3);
  assert.equal(defaultLanes("claude"), 1);
  assert.equal(defaultLanes("unknown"), 1);
});

test("etaOf schedules each provider's queue with its default lane count", () => {
  const providers = ["codex", "ghostcli", "claude"] as const;
  const inputs = providers.flatMap((provider) =>
    [4, 3, 2, 1].map((queuePos) => ({ ...queuedTask(`${provider}-${queuePos}`, provider), queuePos })),
  );
  const { tasks } = etaOf(inputs, now);

  for (const provider of providers) {
    const expected = provider === "claude" ? [2, 4, 6, 8] : [2, 2, 2, 4];
    const minutes = [1, 2, 3, 4].map((position) => tasks.get(`${provider}-${position}`)?.estMinutes);
    assert.deepEqual(minutes, expected, provider);
  }
});

test("etaOf sums task run times by category", () => {
  const first = queuedTask("first");
  const second = queuedTask("second");
  const { categories } = etaOf([
    { ...first, t: { ...first.t, category: "1" } },
    { ...second, estSteps: 9, t: { ...second.t, category: "1" } },
    queuedTask("uncategorized"),
  ], now);

  assert.deepEqual(categories, [
    { category: "1", open: 2, estMinutes: 5, etaAt: now + 5 * minute },
    { category: "other", open: 1, estMinutes: 2, etaAt: now + 2 * minute },
  ]);
});

test("resetEtaMemory clears accuracy records and pending estimates", (t) => {
  resetEtaMemory();
  t.after(resetEtaMemory);
  const first = queuedTask("first");
  const pending = queuedTask("pending");
  etaOf([
    { ...first, t: { ...first.t, status: "running", startedAt: now } },
    { ...pending, t: { ...pending.t, status: "running", startedAt: now } },
  ], now);
  const endedAt = now + 3 * minute;
  etaOf([{ ...first, t: { ...first.t, status: "done", startedAt: now, endedAt } }], endedAt);
  assert.deepEqual(etaAccuracy(), [{ estMs: 2 * minute, actualMs: 3 * minute }]);

  resetEtaMemory();
  assert.deepEqual(etaAccuracy(), []);
  etaOf([{ ...pending, t: { ...pending.t, status: "done", startedAt: now, endedAt } }], endedAt);
  assert.deepEqual(etaAccuracy(), []);
});
