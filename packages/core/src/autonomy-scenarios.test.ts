import assert from "node:assert/strict";
import { test, type TestContext } from "node:test";
import {
  autonomousHours, externalRun, externalTimeout, fallbackModels, feederChecks, feederSettings, minute, morning,
  morningPass, nightBuildChecks, nightBuildHolds, nightLeadChecks, releaseChecks, releaseSettings, reviewChecks, reviewRetryAt,
  reviewSettings, routineChecks, routineHours, selfWorkOutcomes,
  standingWork, summaryChecks, watchdogChecks, workLoopStates,
} from "./autonomy-scenarios.fixtures.js";
import { nextReviewAt, releaseDue, reReviewDue } from "./autonomy.js";
import { ExternalAgents } from "./external-agents.js";
import { LeadMorning } from "./lead-morning.js";
import { dueSlot, holdReason } from "./night-build.js";
import { NightLeadWatchdog } from "./night-lead-watchdog.js";
import { nextRun, routineLocalHeld } from "./routines.js";
import { SelfWorkWatchdog } from "./self-work-watchdog.js";
import { nextFallbackModel, readOutcome } from "./self-work.js";
import { WorkFeeder } from "./work-feeder.js";
import { loopState, standingDue, summaryDue } from "./work-loop.js";

// Process-wide samples of idle decisions for the port. GC and concurrent activity can affect them.
async function idleSample<T>(t: TestContext, decide: () => T | Promise<T>): Promise<T> {
  const heap = process.memoryUsage().heapUsed;
  const cpu = process.cpuUsage();
  const result = await decide();
  const used = process.cpuUsage(cpu);
  t.diagnostic(`Idle CPU ${used.user + used.system} µs, heap delta ${process.memoryUsage().heapUsed - heap} bytes`);
  return result;
}

test("work loop records its quota, backlog and summary decisions", async (t) => {
  for (const { name, input, expected } of workLoopStates) {
    assert.deepEqual(loopState(input), expected, name);
  }
  for (const { name, input, expected } of standingWork) {
    assert.equal(standingDue(input), expected, name);
  }
  const [idle, ...summaries] = summaryChecks;
  assert.equal(await idleSample(t, () => summaryDue(idle!.now, idle!.lastDay)), idle!.expected);
  for (const { now, lastDay, expected } of summaries) {
    assert.equal(summaryDue(now, lastDay), expected);
  }
});

test("work feeder records cap, empty work and retry decisions across hours", async (t) => {
  let current = feederChecks[0]!;
  const attempts: string[] = [];
  const feeder = new WorkFeeder({
    now: () => current.now,
    enabled: () => true,
    state: async () => ({
      settings: feederSettings,
      tasks: [],
      codex: { installed: true, used: current.used },
    }),
    docs: async () => ({ workList: "# Sample work list", ready: current.ready }),
    add: async (pick) => {
      attempts.push(pick.itemId);
      if (current.fail) throw new Error("sample add failure");
      return { id: pick.itemId };
    },
    notify: () => {},
  });
  assert.equal(await idleSample(t, () => feeder.tick()), current.added, current.name);
  assert.equal(attempts.length, current.attempts, current.name);
  for (const scenario of feederChecks.slice(1)) {
    current = scenario;
    assert.equal(await feeder.tick(), scenario.added, scenario.name);
    assert.equal(attempts.length, scenario.attempts, scenario.name);
  }
  assert.deepEqual(attempts, ["RT-1", "RT-2", "RT-2"]);
});

test("autonomy records the release window, release limits and review backoff", async (t) => {
  const [idle, ...releases] = releaseChecks;
  assert.equal(await idleSample(t, () => releaseDue(idle!.merged, idle!.last, releaseSettings, idle!.now)), idle!.expected);
  for (const { name, merged, last, now, expected } of releases) {
    assert.equal(releaseDue(merged, last, releaseSettings, now), expected, name);
  }
  assert.equal(nextReviewAt(1, morning), reviewRetryAt);
  for (const { name, pr, now, expected } of reviewChecks) {
    assert.equal(reReviewDue(pr, reviewSettings, now), expected, name);
  }
});

test("self-work records when to finish, flag a failure, or try another model", async (t) => {
  for (const { response, expected } of selfWorkOutcomes) {
    assert.deepEqual(
      expected.kind === "all" ? await idleSample(t, () => readOutcome(response)) : readOutcome(response),
      expected,
    );
  }
  for (const { tried, candidates, expected } of fallbackModels) {
    assert.equal(nextFallbackModel(tried, candidates), expected);
  }
});

test("self-work watchdog counts a failed restart and hands off after the retry limit", async (t) => {
  let current = watchdogChecks[0]!;
  let restarts = 0;
  let handoffs = 0;
  const watchdog = new SelfWorkWatchdog({
    now: () => morning + current.elapsed * minute,
    localQueued: async () => current.queued,
    run: async () => ({ status: "failed", endedAt: morning }),
    busy: async () => false,
    restart: async () => {
      restarts++;
      if (current.fail) throw new Error("sample restart failure");
    },
    handOff: async () => ++handoffs,
    notify: () => {},
  });
  assert.deepEqual(await idleSample(t, () => watchdog.tick()), { type: "none" });
  for (const scenario of watchdogChecks.slice(1)) {
    current = scenario;
    assert.equal((await watchdog.tick()).type, scenario.action, scenario.name);
    assert.equal(restarts, scenario.restarts, scenario.name);
  }
  assert.equal(handoffs, 1);
});

test("night lead checks its hours and silence limit and records a failed wake", async (t) => {
  let current = nightLeadChecks[0]!;
  let wakes = 0;
  const watchdog = new NightLeadWatchdog({
    now: () => current.now,
    lastSeen: () => current.silentMinutes === undefined ? undefined : current.now - current.silentMinutes * minute,
    wake: async () => {
      wakes++;
      if (current.fail) throw new Error("sample wake failure");
    },
  });
  assert.equal(await idleSample(t, () => watchdog.tick()), undefined);
  for (const scenario of nightLeadChecks.slice(1)) {
    current = scenario;
    assert.equal((await watchdog.tick())?.ok, scenario.expected, scenario.name);
  }
  assert.equal(wakes, 2);
  assert.deepEqual(watchdog.list().map(({ at, ok, error }) => ({ at, ok, error })), [
    { at: nightLeadChecks[3]!.now, ok: false, error: "sample wake failure" },
    { at: nightLeadChecks[4]!.now, ok: true, error: undefined },
  ]);
});

test("routines record schedule limits and when background local work is held", async (t) => {
  const [idle, ...schedules] = routineChecks;
  assert.equal(await idleSample(t, () => nextRun(idle!.schedule, idle!.after, idle!.last)), idle!.expected);
  for (const { schedule, after, last, expected } of schedules) {
    assert.equal(nextRun(schedule, after, last), expected);
  }
  const registry = {
    resolve(id: string) {
      if (id === "missing") throw new Error("sample model lookup failure");
      return { provider: { location: id } };
    },
  };
  for (const { now, model, expected } of routineHours) {
    assert.equal(routineLocalHeld(registry, model, autonomousHours, now), expected);
  }
});

test("night builds record when a scheduled slot opens and expires", async (t) => {
  const settings = { time: "23:00" };
  const [idle, ...slots] = nightBuildChecks;
  assert.equal(await idleSample(t, () => dueSlot(settings, new Date(idle!.now))), idle!.expected);
  for (const { now, expected } of slots) {
    assert.equal(dueSlot(settings, new Date(now)), expected);
  }
  for (const { state, expected } of nightBuildHolds) {
    assert.equal(holdReason(state), expected);
  }
});

test("the morning pass records the daily limit, empty board and retry after a read fails", async (t) => {
  let now = morning - 1;
  let reads = 0;
  const pass = new LeadMorning({
    now: () => now,
    settings: () => morningPass.settings,
    tasks: async () => {
      reads++;
      if (reads === 2) throw new Error("sample board read failure");
      return reads === 1 ? [] : [morningPass.task];
    },
    actors: {
      setPriority: async () => assert.fail("the pass must only propose"),
      skip: async () => assert.fail("the pass must only propose"),
      forClaude: () => assert.fail("the pass must only propose"),
    },
  });
  await idleSample(t, () => pass.tick());
  assert.equal(reads, 0);
  now = morning;
  await pass.tick();
  assert.deepEqual(pass.list(), []);
  await pass.tick();
  assert.equal(reads, 1);
  now = morningPass.nextMorning;
  await assert.rejects(pass.tick(), /sample board read failure/);
  await pass.tick();
  assert.equal(reads, 3);
  assert.deepEqual(pass.list().map(({ action }) => action), [{ type: "close", id: morningPass.task.id }]);
});

test("the external agent loop records its silence limit and accepts a new report after failure", async (t) => {
  let now = morning;
  const agents = new ExternalAgents({
    manual: true,
    now: () => now,
    git: () => undefined,
    observe: () => {},
    phone: () => {},
  });
  await idleSample(t, () => agents.tick());
  assert.deepEqual(agents.list(), []);
  agents.report(externalRun);
  now += externalTimeout;
  agents.tick();
  assert.equal(agents.list()[0]?.status, "running");
  now++;
  agents.tick();
  assert.deepEqual(agents.list().map(({ status, result }) => ({ status, result })), [
    { status: "failed", result: "No report for 3 hours" },
  ]);
  agents.report(externalRun);
  assert.deepEqual(agents.list().map(({ status, startedAt }) => ({ status, startedAt })), [
    { status: "running", startedAt: now },
  ]);
});
