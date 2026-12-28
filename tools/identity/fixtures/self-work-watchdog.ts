/**
 * Golden fixtures of the self-work watchdog, for tests/self_work_watchdog.rs (UA3.1). Everything is made up. Time is a
 * number and the date a given text, so the fixture does not depend on the computer's clock or zone.
 */
import { SelfWorkWatchdog, WATCHDOG_BACKOFF_MIN, WATCHDOG_DAILY_CAP, WATCHDOG_HEALTHY_MIN, WATCHDOG_USER_GRACE_MIN, watchdogStep, type WatchdogInput, type WatchdogState } from "../../../packages/core/src/self-work-watchdog.js";
import { writeGolden } from "../golden.mjs";

const cases: unknown[] = [{ fn: "constants", o: [[...WATCHDOG_BACKOFF_MIN], WATCHDOG_DAILY_CAP, WATCHDOG_USER_GRACE_MIN, WATCHDOG_HEALTHY_MIN] }];
let seed = 11;
const rand = (n: number) => (seed = (seed * 48271) % 2147483647) % n;
const one = <T>(a: readonly T[]): T => a[rand(a.length)]!;

const NOTES = [undefined, "", "Stopped by you", "stopped BY you.", "Stopped by the guard", " Stopped by you", "a  line\nand\ttabs\u00a0\ufeff\u2028here", "long ".repeat(50), `${"x".repeat(159)}ab`, "נעצר"];
const STATUSES = ["running", "waiting", "done", "blocked", "stopped", "failed"] as const;
const MIN = 60_000;
for (let walk = 0; walk < 60; walk++) {
  let s: WatchdogState = { attempts: 0, today: 0 };
  let now = 1_800_000_000_000 + rand(1000) * MIN;
  let run: WatchdogInput["run"] = rand(4) ? { status: one(STATUSES), endedAt: now } : undefined;
  let day = 1;
  for (let n = 0; n < 60; n++) {
    now += one([0, 1, 4, 5, 9, 10, 14, 15, 29, 30, 59, 60, 61, 500]) * MIN + one([0, -1, 1]);
    if (!rand(25)) day++;
    if (!rand(4)) {
      const note = one(NOTES);
      run = rand(8) ? { status: rand(2) ? one(["failed", "stopped", "done"] as const) : one(STATUSES), ...(rand(3) ? { endedAt: now - one([0, 3, 11, 70]) * MIN } : {}), ...(note !== undefined ? { note } : {}) } : undefined;
    }
    const i: WatchdogInput = { now, localQueued: rand(6) ? 1 + rand(3) : 0, ...(run ? { run } : {}), busy: !rand(8), date: `2027-01-${String(day).padStart(2, "0")}` };
    const r = watchdogStep(s, i);
    cases.push({ fn: "step", s, i, o: r });
    s = r.state;
  }
}

// The class: what it does with a restart that fails and with a hand-over that moves nothing.
for (let walk = 0; walk < 40; walk++) {
  let now = 1_800_000_000_000;
  let fails = false;
  let moved = 0;
  let calls: string[] = [];
  let run: WatchdogInput["run"] = undefined;
  let queued = 1;
  const w = new SelfWorkWatchdog({
    now: () => now,
    localQueued: async () => queued,
    run: async () => run,
    busy: async () => false,
    restart: async (why) => {
      calls.push(`restart ${why}`);
      if (fails) throw new Error("no");
    },
    handOff: async (why) => (calls.push(`handOff ${why}`), moved),
    notify: (title, body) => void calls.push(`notify ${title}|${body}`),
  });
  const steps: unknown[] = [];
  run = rand(5) ? { status: "failed", endedAt: now, note: "boom" } : undefined;
  for (let n = 0; n < 20; n++) {
    now += one([5, 15, 60, 61]) * MIN;
    [fails, moved, queued, calls] = [!rand(3), rand(2), rand(5) ? 2 : 0, []];
    const action = await w.tick();
    const { day: _day, ...state } = w.state;
    steps.push({ now, fails, moved, queued, action, calls, state });
  }
  cases.push({ fn: "ticks", run: run ?? null, o: steps });
}
writeGolden("self-work-watchdog", cases);
