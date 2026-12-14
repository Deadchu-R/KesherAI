import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { NightLeadWatchdog, inNightWindow, DEAD_THRESHOLD_MS } from "./night-lead-watchdog.js";

/** A fixed clock that can be advanced. */
function fakeClock(start: number) {
  let now = start;
  return {
    now: () => now,
    advance(ms: number) {
      now += ms;
    },
    set(ms: number) {
      now = ms;
    },
  };
}

/** Returns a Date at the given hour today (local time). */
function todayAtHour(hour: number): number {
  const d = new Date();
  d.setHours(hour, 0, 0, 0);
  return d.getTime();
}

describe("inNightWindow", () => {
  it("is true at 23:00 and 07:59", () => {
    assert.equal(inNightWindow(todayAtHour(23)), true);
    assert.equal(inNightWindow(todayAtHour(7)), true);
  });

  it("is false at 08:00 and 22:59", () => {
    assert.equal(inNightWindow(todayAtHour(8)), false);
    assert.equal(inNightWindow(todayAtHour(22)), false);
  });
});

describe("NightLeadWatchdog", () => {
  it("does nothing outside the night window", async () => {
    const clock = fakeClock(todayAtHour(12));
    let woke = 0;
    const w = new NightLeadWatchdog({ now: clock.now, leadLastSeen: () => undefined, wake: async () => void woke++ });
    await w.load();
    const ev = await w.tick();
    assert.equal(ev, undefined);
    assert.equal(woke, 0);
    assert.equal(w.list().length, 0);
  });

  it("does nothing when the lead is alive", async () => {
    const clock = fakeClock(todayAtHour(23));
    const lastSeen = clock.now() - 60_000; // 1 minute ago
    let woke = 0;
    const w = new NightLeadWatchdog({ now: clock.now, leadLastSeen: () => lastSeen, wake: async () => void woke++ });
    await w.load();
    const ev = await w.tick();
    assert.equal(ev, undefined);
    assert.equal(woke, 0);
  });

  it("wakes a dead lead and records the event", async () => {
    const clock = fakeClock(todayAtHour(23));
    const lastSeen = clock.now() - DEAD_THRESHOLD_MS - 1000; // just over the threshold
    let woke = 0;
    const posts: string[] = [];
    const notes: string[] = [];
    const w = new NightLeadWatchdog({
      now: clock.now,
      leadLastSeen: () => lastSeen,
      wake: async () => void woke++,
      post: (t) => posts.push(t),
      notify: (t) => notes.push(t),
    });
    await w.load();
    const ev = await w.tick();
    assert.ok(ev);
    assert.equal(ev.woke, true);
    assert.equal(ev.lastSeen, lastSeen);
    assert.equal(woke, 1);
    assert.equal(posts.length, 1);
    assert.equal(notes.length, 1);
    assert.equal(w.list().length, 1);
    assert.equal(w.list()[0].woke, true);
  });

  it("records a failed wake", async () => {
    const clock = fakeClock(todayAtHour(1));
    const lastSeen = clock.now() - DEAD_THRESHOLD_MS - 1000;
    const notes: string[] = [];
    const w = new NightLeadWatchdog({
      now: clock.now,
      leadLastSeen: () => lastSeen,
      wake: async () => {
        throw new Error("no Claude");
      },
      notify: (t) => notes.push(t),
    });
    await w.load();
    const ev = await w.tick();
    assert.ok(ev);
    assert.equal(ev.woke, false);
    assert.ok(ev.error?.includes("no Claude"));
    assert.equal(notes.length, 1);
    assert.equal(w.list().length, 1);
    assert.equal(w.list()[0].woke, false);
  });

  it("never wakes when there is no wake function", async () => {
    const clock = fakeClock(todayAtHour(3));
    const lastSeen = clock.now() - DEAD_THRESHOLD_MS - 1000;
    const w = new NightLeadWatchdog({ now: clock.now, leadLastSeen: () => lastSeen });
    await w.load();
    const ev = await w.tick();
    assert.ok(ev);
    assert.equal(ev.woke, false);
    assert.ok(ev.error?.includes("no way to start"));
  });
});