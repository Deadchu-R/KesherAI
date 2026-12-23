import assert from "node:assert/strict";
import { test } from "node:test";
import { planForDeadline, type PlanData } from "./eta-plan.js";
import { cleanTimeLeft, packTimeLeft, unpackPlan } from "./hub-time.js";
import { safeInboxSummary } from "./inbox-summary.js";
import { addQuotaSample, claudeRunsOf, measureClaudeCost, type QuotaHistory } from "./quota-cost.js";
import { workRollup, type WorkRollup } from "./work-estimate.js";

const H = 3_600_000;
const t0 = 1_800_000_000_000;
const reset = t0 + 5 * H;
const q = (at: number, used: number, resetsAt = reset) => ({ at, fiveHour: { usedPercentage: used, resetsAt } });
const run = { startedAt: t0, endedAt: t0 + 4 * H };

test("the cost per agent-hour is the rise between readings over the agent-hours that ran", () => {
  const h: QuotaHistory = { samples: [q(t0, 10), q(t0 + H, 16), q(t0 + 2 * H, 22)], runs: [run] };
  const m = measureClaudeCost(h);
  assert.equal(m.fiveHour.pctPerAgentHour, 6);
  assert.equal(m.week.pctPerAgentHour, undefined);
});

test("readings across a reset, a long gap or with no agent running are not compared", () => {
  const h: QuotaHistory = { samples: [q(t0, 90), q(t0 + H, 3, reset + 5 * H), q(t0 + 5 * H, 40, reset + 5 * H), q(t0 + 6 * H, 50, reset + 5 * H)], runs: [run] };
  const m = measureClaudeCost(h).fiveHour;
  assert.deepEqual([m.pct, m.agentHours, m.pctPerAgentHour], [0, 0, undefined]);
});

test("runs come from the task records and history keeps what can be compared", () => {
  const runs = claudeRunsOf([{ runBy: "claude", status: "done", startedAt: t0, endedAt: t0 + H, codingRuns: [{ agent: "claude", at: t0 + H, ms: H }] }, { runBy: "claude", status: "running", startedAt: t0 }, { runBy: "codex", status: "done", startedAt: t0, endedAt: t0 + H }], t0 + 2 * H);
  const a = addQuotaSample({ samples: [], runs: [] }, q(t0 + 10, 1), runs);
  assert.deepEqual(a.history.runs, [{ startedAt: t0, endedAt: t0 + 2 * H }]);
  assert.equal(addQuotaSample(a.history, q(t0 + 10, 1), runs).changed, false);
});

test("the planner says still measuring, then suggests a share from the measured cost", () => {
  const data: PlanData = { items: [{ id: "a", category: "bug", provider: "claude", minutes: 60 }], lanes: { claude: 1 }, quota: q(t0, 20), measuring: measureClaudeCost({ samples: [], runs: [] }) };
  const waiting = planForDeadline(data, "in 3 hours", [], t0)!;
  assert.match(waiting.summary.map((s) => s.en).join(" "), /80% left.*Still measuring.*0\.0 of 1 agent-hours/);
  assert.equal(waiting.quota!.fiveHour!.suggestedPct, undefined);
  const measured = measureClaudeCost({ samples: [q(t0, 10), q(t0 + H, 16), q(t0 + 2 * H, 22)], runs: [run] });
  assert.equal(planForDeadline({ ...data, measuring: measured }, "in 3 hours", [], t0)!.quota!.fiveHour!.suggestedPct, 6);
});

test("the phone's task list and time-left snapshot keep the planner data", () => {
  const items = Array.from({ length: 500 }, (_, i) => ({ id: `n${i}`, category: "bug", provider: "claude", minutes: 35, noTask: true }));
  const plan: PlanData = { items, lanes: { claude: 1 } };
  const s = safeInboxSummary({ eta: { tasks: {}, categories: [], plan } });
  assert.equal(s.eta!.plan!.items.length, 500);
  const rollup: WorkRollup = workRollup([], [], { S: pace(), M: pace(), L: pace() }, t0);
  const snap = packTimeLeft(rollup, plan);
  assert.equal(snap.plan!.groups.length, 1);
  assert.equal(unpackPlan(snap.plan!).items.length, 500);
  assert.ok(cleanTimeLeft(JSON.parse(JSON.stringify(snap.rollup)), snap.plan)?.plan);
  assert.equal(cleanTimeLeft({ categories: 1 }, undefined), null);
});

function pace() {
  return { minutes: 1, mean: 1, variance: 0, p90: 2, basis: "default" as const, samples: 0 };
}
