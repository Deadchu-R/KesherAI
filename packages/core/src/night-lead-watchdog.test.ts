import assert from "node:assert/strict";
import test from "node:test";
import { inNightWindow, NIGHT_LEAD, nightKey, nightLeadTick } from "@kesher/shared";
import { NightLeadWatchdog } from "./night-lead-watchdog.js";

const MIN = 60_000;
// The night of 13→14.12: the lead stopped after 22:32.
const LAST_SEEN = new Date(2026, 11, 13, 22, 32).getTime();
const EVENING = new Date(2026, 11, 13, 22, 50).getTime();

function setup(o: { wakeFails?: boolean } = {}) {
  let clock = EVENING;
  const pings: string[] = [];
  const wakes: string[] = [];
  const w = new NightLeadWatchdog({
    now: () => clock,
    ping: (t) => void pings.push(t),
    wake: async (p) => {
      if (o.wakeFails) throw new Error("Claude Code is not installed on this PC.");
      wakes.push(p);
    },
  });
  w.seen(LAST_SEEN);
  return { w, pings, wakes, at: (ms: number) => (clock = ms), clock: () => clock };
}

test("night window is 23:00–08:00 and a night is keyed by its evening", () => {
  assert.equal(inNightWindow(new Date(2026, 11, 13, 22, 59).getTime()), false);
  assert.equal(inNightWindow(new Date(2026, 11, 13, 23, 0).getTime()), true);
  assert.equal(inNightWindow(new Date(2026, 11, 14, 7, 59).getTime()), true);
  assert.equal(inNightWindow(new Date(2026, 11, 14, 8, 0).getTime()), false);
  assert.equal(nightKey(new Date(2026, 11, 14, 3, 0).getTime()), "2026-12-13");
  assert.equal(nightKey(new Date(2026, 11, 13, 23, 30).getTime()), "2026-12-13");
});

test("a simulated dead lead is detected and woken within one check interval, and the morning report shows it", async () => {
  const s = setup();
  const start = new Date(2026, 11, 13, 23, 0).getTime();
  let wokeAt: number | undefined;
  // Ticks every 5 minutes from 22:50; the lead never shows life again.
  for (let t = EVENING; t <= start + NIGHT_LEAD.checkMs; t += 5 * MIN) {
    s.at(t);
    if ((await s.w.tick()) === "wake") {
      wokeAt = t;
      break;
    }
  }
  assert.ok(wokeAt !== undefined, "the lead was woken");
  assert.ok(wokeAt - start <= NIGHT_LEAD.checkMs, "within one check interval");
  assert.equal(s.pings.length, 1, "asked once before waking");
  assert.equal(s.wakes.length, 1);
  assert.match(s.wakes[0]!, /docs\/HANDOFF\.md/);
  assert.match(s.wakes[0]!, /WORK_LIST/);
  assert.deepEqual(s.w.list().map((e) => e.kind), ["silent", "woken"]);
  const report = s.w.report(new Date(2026, 11, 14, 8, 30).getTime());
  assert.match(report, /שומר הלילה/);
  assert.match(report, /23:15 .*הועירה מחדש/);
  assert.match(report, /נראתה לאחרונה 22:32/);
});

test("a lead that answers the ping is not woken", async () => {
  const s = setup();
  s.at(new Date(2026, 11, 13, 23, 0).getTime());
  assert.equal(await s.w.tick(), "ping");
  s.w.seen(new Date(2026, 11, 13, 23, 4).getTime());
  s.at(new Date(2026, 11, 13, 23, 5).getTime());
  assert.equal(await s.w.tick(), "alive");
  s.at(new Date(2026, 11, 13, 23, 30).getTime());
  assert.equal(await s.w.tick(), "wait");
  assert.equal(s.wakes.length, 0);
  assert.match(s.w.report(new Date(2026, 11, 14, 8, 30).getTime()), /ענתה בכל הבדיקות/);
});

test("a recently active lead is alive without a ping; checks come every 2 hours", () => {
  const t = new Date(2026, 11, 13, 23, 0).getTime();
  const a = nightLeadTick({ wakes: 0 }, t, t - 5 * MIN);
  assert.equal(a.action, "alive");
  assert.equal(nightLeadTick(a.state, t + 60 * MIN, t - 5 * MIN).action, "wait");
  assert.equal(nightLeadTick(a.state, t + 120 * MIN, t - 5 * MIN).action, "ping");
});

test("nothing happens outside the night window", async () => {
  const s = setup();
  s.at(new Date(2026, 11, 14, 9, 0).getTime());
  assert.equal(await s.w.tick(), "outside");
  assert.equal(s.pings.length + s.wakes.length, 0);
});

test("a wake that cannot start is recorded for the morning report", async () => {
  const s = setup({ wakeFails: true });
  s.at(new Date(2026, 11, 13, 23, 0).getTime());
  await s.w.tick();
  s.at(new Date(2026, 11, 13, 23, 20).getTime());
  assert.equal(await s.w.tick(), "wake");
  assert.equal(s.w.list().at(-1)?.kind, "wake-failed");
  assert.match(s.w.report(new Date(2026, 11, 14, 8, 30).getTime()), /ההערה נכשלה .*Claude Code is not installed/);
});

test("wakes stop at the nightly cap", () => {
  const t = new Date(2026, 11, 14, 3, 0).getTime();
  const r = nightLeadTick({ wakes: NIGHT_LEAD.maxWakes, night: nightKey(t), probeAt: t - 20 * MIN, lastCheck: t - 20 * MIN }, t);
  assert.equal(r.action, "cap");
});
