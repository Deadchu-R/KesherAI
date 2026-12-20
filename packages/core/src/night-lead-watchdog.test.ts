import { describe, test } from "node:test";
import assert from "node:assert/strict";
import { NightLeadWatchdog, inNightWindow, nightWakePrompt } from "./night-lead-watchdog.js";

/** A fixed night-time clock (02:00 local). */
const NIGHT_MS = new Date(2026, 11, 14, 2, 0, 0).getTime();
/** A fixed day-time clock (10:00 local). */
const DAY_MS = new Date(2026, 11, 14, 10, 0, 0).getTime();

describe("inNightWindow", () => {
  test("inside: 02:00", () => assert.ok(inNightWindow(new Date(NIGHT_MS))));
  test("inside: 23:30", () => assert.ok(inNightWindow(new Date(2026, 11, 13, 23, 30, 0))));
  test("outside: 10:00", () => assert.ok(!inNightWindow(new Date(DAY_MS))));
  test("boundary: 08:00 is outside", () => assert.ok(!inNightWindow(new Date(2026, 11, 14, 8, 0, 0))));
});

test("the anti-stuck check runs on every tick, even by day, and a failure does not stop the tick", async () => {
  let n = 0;
  const w = new NightLeadWatchdog({ now: () => new Date(2026, 11, 19, 14, 0).getTime(), antiStuck: async () => { n++; throw new Error("boom"); } });
  assert.equal(await w.tick(), undefined);
  assert.equal(n, 1);
});

test("the wake prompt names the plan's files and never pastes them", () => {
  const p = nightWakePrompt(NIGHT_MS);
  assert.match(p, /docs\/HANDOFF\.md/);
  assert.ok(p.length < 1500);
});

describe("NightLeadWatchdog", () => {
  test("tick does nothing outside the night window", async () => {
    let woke = 0;
    const dog = new NightLeadWatchdog({
      now: () => DAY_MS,
      lastSeen: () => undefined,
      wake: async () => { woke++; },
    });
    const ev = await dog.tick();
    assert.equal(ev, undefined);
    assert.equal(woke, 0);
  });

  test("tick does nothing when the lead is alive", async () => {
    let woke = 0;
    const dog = new NightLeadWatchdog({
      now: () => NIGHT_MS,
      lastSeen: () => NIGHT_MS - 30 * 60_000, // 30 min ago, under the 90-min threshold
      wake: async () => { woke++; },
    });
    const ev = await dog.tick();
    assert.equal(ev, undefined);
    assert.equal(woke, 0);
  });

  test("tick wakes a dead lead and records the event", async () => {
    const wakes: string[] = [];
    const notes: string[] = [];
    const dog = new NightLeadWatchdog({
      now: () => NIGHT_MS,
      lastSeen: () => NIGHT_MS - 3 * 60 * 60_000, // 3 hours ago
      wake: async (p) => { wakes.push(p); },
      notify: (t) => { notes.push(t); },
    });
    const ev = await dog.tick();
    assert.ok(ev, "an event was recorded");
    assert.equal(ev.ok, true);
    assert.equal(wakes.length, 1);
    assert.match(wakes[0]!, /went silent/);
    assert.equal(notes.length, 1);
    assert.match(notes[0]!, /שיחת הניהול/);
    const list = dog.list();
    assert.equal(list.length, 1);
    assert.equal(list[0]!.ok, true);
  });

  test("tick leaves a night with no lead alone, and one where the owner did not turn it on", async () => {
    let woke = 0;
    const wake = async () => { woke++; };
    assert.equal(await new NightLeadWatchdog({ now: () => NIGHT_MS, lastSeen: () => undefined, wake }).tick(), undefined);
    assert.equal(await new NightLeadWatchdog({ now: () => NIGHT_MS, lastSeen: () => NIGHT_MS - 3 * 60 * 60_000, enabled: () => false, wake }).tick(), undefined);
    assert.equal(woke, 0);
  });

  test("tick records a failed wake", async () => {
    const dog = new NightLeadWatchdog({
      now: () => NIGHT_MS,
      lastSeen: () => NIGHT_MS - 3 * 60 * 60_000,
      wake: async () => { throw new Error("spawn failed"); },
    });
    const ev = await dog.tick();
    assert.ok(ev);
    assert.equal(ev.ok, false);
    assert.match(ev.error ?? "", /spawn failed/);
  });

  test("tick without a wake function records failure", async () => {
    const dog = new NightLeadWatchdog({
      now: () => NIGHT_MS,
      lastSeen: () => NIGHT_MS - 3 * 60 * 60_000,
    });
    const ev = await dog.tick();
    assert.ok(ev);
    assert.equal(ev.ok, false);
    assert.match(ev.error ?? "", /no way to wake/);
  });
});
