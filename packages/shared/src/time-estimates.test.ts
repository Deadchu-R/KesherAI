import assert from "node:assert/strict";
import { test } from "node:test";
import { accuracyFactor, DEFAULT_HIGH_RATIO, estimateBuild, estimateCategories, estimateTasks, isRealRun, MAX_FACTOR, MIN_FACTOR, replayAccuracy, runMs, runRange, stepsPredictBetter, type ReplayRun } from "./time-estimates.js";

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

const rec = (n: number, ratio: number, g: { provider?: string; kind?: string; size?: string } = {}) => Array.from({ length: n }, () => ({ estMs: 10 * MIN, actualMs: 10 * MIN * ratio, ...g }));

test("accuracy records: the new fields are optional, and records without them count for all", () => {
  assert.equal(accuracyFactor(rec(4, 3)), 3);
  assert.equal(accuracyFactor(rec(4, 3), { provider: "p", size: "S" }), 3, "no record names the group: the wider value");
});

test("accuracyFactor: per provider + kind + size, falling back to the wider group", () => {
  const records = [...rec(12, 0.5, { provider: "a", kind: "code", size: "S" }), ...rec(12, 4, { provider: "a", kind: "code", size: "L" }), ...rec(12, 1.5, { provider: "b", kind: "code", size: "S" })];
  const s = accuracyFactor(records, { provider: "a", kind: "code", size: "S" });
  const l = accuracyFactor(records, { provider: "a", kind: "code", size: "L" });
  assert.ok(s < 1 && l > 2, `${s} ${l}`);
  assert.ok(accuracyFactor(records, { provider: "b", kind: "code", size: "S" }) > 1);
  const noSize = accuracyFactor(records, { provider: "a", kind: "code" });
  assert.ok(noSize > s && noSize < l, "provider + kind sits between its sizes");
  const unknown = accuracyFactor(records, { provider: "zzz", kind: "code", size: "M" });
  assert.equal(unknown, accuracyFactor(records), "a group nobody ran is the all factor");
});

test("accuracyFactor: a group with few runs is pulled toward its wider group (PRIOR_RUNS)", () => {
  const records = [...rec(20, 1, { provider: "a", kind: "code", size: "M" }), ...rec(1, 4, { provider: "a", kind: "code", size: "S" })];
  const one = accuracyFactor(records, { provider: "a", kind: "code", size: "S" });
  assert.ok(one > 1 && one < 2, `one run of x4 must not win: ${one}`);
  const many = [...rec(20, 1, { provider: "a", kind: "code", size: "M" }), ...rec(40, 4, { provider: "a", kind: "code", size: "S" })];
  assert.ok(accuracyFactor(many, { provider: "a", kind: "code", size: "S" }) > 3, "with its own runs it follows them");
});

test("accuracyFactor: limits are 0.2 and 8, and recent runs weigh more", () => {
  assert.equal(accuracyFactor(rec(5, 50)), MAX_FACTOR);
  assert.equal(accuracyFactor(rec(5, 0.001)), MIN_FACTOR);
  assert.equal(accuracyFactor(rec(5, 5)), 5, "the old cap of 2 is gone");
  const shifted = [...rec(20, 1), ...rec(10, 3)];
  assert.ok(accuracyFactor(shifted) > 1.5, "a 2:1 majority of old runs does not hide the recent shift");
});

test("step estimates are used only when they predict better than the median (leave one out)", () => {
  const good = [{ ms: 10 * MIN, steps: 10 }, { ms: 20 * MIN, steps: 20 }, { ms: 40 * MIN, steps: 40 }, { ms: 30 * MIN, steps: 30 }];
  assert.equal(stepsPredictBetter(good), true);
  const noise = [{ ms: 20 * MIN, steps: 5 }, { ms: 21 * MIN, steps: 50 }, { ms: 19 * MIN, steps: 9 }, { ms: 20 * MIN, steps: 80 }];
  assert.equal(stepsPredictBetter(noise), false);
  const history = noise.map((r) => ({ provider: "p", kind: "code", ...r }));
  assert.equal(runMs({ provider: "p", kind: "code", estSteps: 400 }, history).ms, 20 * MIN, "steps that say nothing do not scale it");
  assert.equal(runMs({ provider: "p", kind: "code", estSteps: 20 }, good.map((r) => ({ provider: "p", kind: "code", ...r }))).ms, 20 * MIN);
});

test("every estimate carries a likely time and a 90% time from the group's own spread", () => {
  const tight = [10, 10, 11, 10, 10].map((m) => ({ provider: "p", kind: "code", ms: m * MIN }));
  const wide = [5, 10, 10, 20, 40].map((m) => ({ provider: "q", kind: "code", ms: m * MIN }));
  const a = runRange({ provider: "p", kind: "code" }, tight);
  const b = runRange({ provider: "q", kind: "code" }, wide);
  assert.ok(a.ms90 >= a.ms && a.ms90 < a.ms * 1.3, "a tight group: 90% is close to likely");
  assert.ok(b.ms90 >= b.ms * 3, "a wide group: 90% is far");
  const none = runRange({ provider: "n", kind: "none" }, []);
  assert.equal(none.ms90, none.ms * DEFAULT_HIGH_RATIO);
  const e = estimateTasks([{ id: "t", provider: "q", kind: "code", running: false }], wide, 0)[0]!;
  assert.ok(e.estMinutes90! > e.estMinutes);
});

test("estimateTasks takes a correction per task", () => {
  const history = [{ provider: "a", kind: "code", ms: 10 * MIN }, { provider: "a", kind: "code", ms: 10 * MIN }];
  const open = [{ id: "x", provider: "a", kind: "code", running: false }];
  assert.equal(estimateTasks(open, history, 0, () => 3)[0]!.estMinutes, 30);
});

/** Providers a (fast) and b (2x slower), sizes S/M/L taking 5/15/45 min for a, interleaved, with a little noise. */
function mixedHistory(): ReplayRun[] {
  const base = { S: 5, M: 15, L: 45 } as const;
  const out: ReplayRun[] = [];
  for (let i = 0; i < 90; i++) {
    const size = (["S", "M", "L"] as const)[i % 3]!;
    const provider = i % 2 === 0 ? "a" : "b";
    const noise = 1 + (((i * 7) % 5) - 2) * 0.05;
    out.push({ provider, kind: "code", size, ms: base[size] * (provider === "a" ? 1 : 2) * noise * MIN, steps: 10 });
  }
  return out;
}

test("replayAccuracy: the new way's median error is clearly lower than the old way's", () => {
  const r = replayAccuracy(mixedHistory());
  assert.ok(r.runs > 50);
  assert.ok(r.newError < r.oldError / 2, `old ${r.oldError.toFixed(2)} new ${r.newError.toFixed(2)}`);
  assert.deepEqual(replayAccuracy([]), { runs: 0, oldError: 0, newError: 0 });
  // Each run is estimated from the runs before it only: changing the last run cannot change the others' errors.
  const h = mixedHistory();
  const last = { ...h[h.length - 1]!, ms: 999 * MIN };
  assert.equal(replayAccuracy(h.slice(0, -1)).runs + 1, replayAccuracy([...h.slice(0, -1), last]).runs);
});
