import assert from "node:assert/strict";
import test from "node:test";
import { APPLE_WATCH_CRITICAL_THRESHOLD, APPLE_WATCH_PUSH_PER_DAY, APPLE_WATCH_REFRESH_PER_HOUR, APPLE_WATCH_RELEVANCE_MIN_DELTA, APPLE_WATCH_RELEVANCE_WINDOW_MS, WATCH_STATUS_MAX_AGE_MS, WATCH_UNTIL_MAX_AHEAD_MS, appleWatchMayPromote, appleWatchRelevanceScore, appleWatchShouldSendRoutine, isAppleWatchCriticalChange, isSaneWatchUntil, isWatchStatus, watchNextLine, watchShortText, watchStatusFreshMs, watchStatusLine, watchStatusMessage, watchStatusOf, watchTasksText } from "./watch-status.js";

/** 2026-12-06 is a Sunday; local-time dates. */
const at = (day: number, h: number, m = 0) => new Date(2026, 11, 6 + day, h, m, 0);
const night = { enabled: true, rows: [{ id: "r1", enabled: true, days: [0, 1, 2, 3, 4, 5, 6], from: "23:00", to: "07:00" }] };

test("no schedules: counts only, no next change, not quiet", () => {
  const s = watchStatusOf({ tasks: 2, approvals: 1, now: at(0, 12) });
  assert.deepEqual(s, { v: 1, tasks: 2, approvals: 1, quiet: false });
  assert.equal(isWatchStatus(s), true);
});

test("bad counts become zero", () => {
  const s = watchStatusOf({ tasks: -3, approvals: Number.NaN, now: at(0, 12) });
  assert.equal(s.tasks, 0);
  assert.equal(s.approvals, 0);
});

test("quiet hours: inside they end at the next edge, outside they begin", () => {
  const inside = watchStatusOf({ tasks: 0, approvals: 0, quietHours: night, now: at(1, 2) });
  assert.equal(inside.quiet, true);
  assert.equal(inside.next?.use, "quiet");
  assert.equal(inside.next?.active, false);
  assert.equal(inside.next?.hhmm, "07:00");
  assert.equal(inside.next?.days, 0);
  const outside = watchStatusOf({ tasks: 0, approvals: 0, quietHours: night, now: at(0, 12) });
  assert.equal(outside.quiet, false);
  assert.equal(outside.next?.active, true);
  assert.equal(outside.next?.hhmm, "23:00");
});

test("a switched-off schedule is ignored", () => {
  const s = watchStatusOf({ tasks: 0, approvals: 0, quietHours: { ...night, enabled: false }, now: at(0, 12) });
  assert.equal(s.quiet, false);
  assert.equal(s.next, undefined);
});

test("the soonest change of the two schedules wins", () => {
  const work = { enabled: true, rows: [{ id: "w", enabled: true, days: [0, 1, 2, 3, 4, 5, 6], from: "22:00", to: "06:00" }] };
  const s = watchStatusOf({ tasks: 0, approvals: 0, autonomousHours: work, quietHours: night, now: at(0, 12) });
  assert.equal(s.next?.use, "autonomous");
  assert.equal(s.next?.hhmm, "22:00");
});

test("the short text: tasks, approvals with a bang, a dash for nothing, 9+ above nine", () => {
  const base = { v: 1 as const, quiet: false };
  assert.equal(watchShortText({ ...base, tasks: 0, approvals: 0 }), "-");
  assert.equal(watchShortText({ ...base, tasks: 2, approvals: 0 }), "2▶");
  assert.equal(watchShortText({ ...base, tasks: 2, approvals: 1 }), "2▶ 1!");
  assert.equal(watchShortText({ ...base, tasks: 12, approvals: 40 }), "9+▶ 9+!");
  assert.ok(watchShortText({ ...base, tasks: 12, approvals: 40 }).length <= 7);
});

test("the tasks-only complication text: a count, 9+ above nine", () => {
  const base = { v: 1 as const, quiet: false, approvals: 3 };
  assert.equal(watchTasksText({ ...base, tasks: 0 }), "0");
  assert.equal(watchTasksText({ ...base, tasks: 4 }), "4");
  assert.equal(watchTasksText({ ...base, tasks: 30 }), "9+");
});

test("the line in English and Hebrew, with the next change", () => {
  const s = watchStatusOf({ tasks: 2, approvals: 1, quietHours: night, now: at(1, 2) });
  assert.equal(watchStatusLine(s, "en"), "2 running · 1 waiting · Quiet until 07:00");
  assert.equal(watchStatusLine(s, "he"), "2 רצות · 1 ממתינות · שקט עד 07:00");
  const idle = watchStatusOf({ tasks: 0, approvals: 0, now: at(0, 12) });
  assert.equal(watchStatusLine(idle, "en"), "Nothing running");
  assert.equal(watchStatusLine(idle, "he"), "שום דבר לא רץ");
});

test("tomorrow and a later weekday are named", () => {
  const weekend = { enabled: true, rows: [{ id: "x", enabled: true, days: [5], from: "10:00", to: "12:00" }] };
  const s = watchStatusOf({ tasks: 0, approvals: 0, autonomousHours: weekend, now: at(0, 12) });
  assert.equal(s.next?.days, 5);
  assert.equal(watchNextLine(s, "en"), "Work hours from Fri 10:00");
  const tomorrow = { ...s, next: { ...s.next!, days: 1 } };
  assert.equal(watchNextLine(tomorrow, "en"), "Work hours from tomorrow 10:00");
  assert.equal(watchNextLine(tomorrow, "he"), "שעות עבודה מ-מחר 10:00");
});

test("freshness: until the next change, never over two hours, never under a second", () => {
  const now = at(0, 12).getTime();
  const s = watchStatusOf({ tasks: 0, approvals: 0, quietHours: night, now });
  assert.equal(watchStatusFreshMs(s, now), WATCH_STATUS_MAX_AGE_MS, "the next edge (23:00) is 11 h away");
  const soon = watchStatusOf({ tasks: 0, approvals: 0, quietHours: night, now: at(0, 22, 55) });
  assert.equal(watchStatusFreshMs(soon, at(0, 22, 55).getTime()), 5 * 60_000);
  assert.equal(watchStatusFreshMs({ ...soon, next: { ...soon.next!, at: 0 } }, 5000), 1000);
  assert.equal(watchStatusFreshMs({ v: 1, tasks: 0, approvals: 0, quiet: false }, now), WATCH_STATUS_MAX_AGE_MS);
});

test("the message carries the words in both languages and when to stop trusting it", () => {
  const now = at(0, 22, 55).getTime();
  const m = watchStatusMessage(watchStatusOf({ tasks: 1, approvals: 0, quietHours: night, now }), now);
  assert.equal(m.short, "1▶");
  assert.equal(m.tasksShort, "1");
  assert.equal(m.line.en, "1 running · Quiet from 23:00");
  assert.equal(m.line.he, "1 רצות · שקט מ-23:00");
  assert.equal(m.until, now + 5 * 60_000);
});

test("isWatchStatus refuses other shapes", () => {
  assert.equal(isWatchStatus(null), false);
  assert.equal(isWatchStatus({ v: 2, tasks: 0, approvals: 0, quiet: false }), false);
  assert.equal(isWatchStatus({ v: 1, tasks: "1", approvals: 0, quiet: false }), false);
});

test("the until time is within a minute back and 8 days ahead", () => {
  const now = 1_000_000_000_000;
  assert.equal(isSaneWatchUntil(now + 60_000, now), true);
  assert.equal(isSaneWatchUntil(now - 60_000, now), true);
  assert.equal(isSaneWatchUntil(now - 60_001, now), false);
  assert.equal(isSaneWatchUntil(now + WATCH_UNTIL_MAX_AHEAD_MS, now), true);
  assert.equal(isSaneWatchUntil(now + WATCH_UNTIL_MAX_AHEAD_MS + 1, now), false);
  for (const bad of [Number.NaN, Infinity, "5", null, undefined]) assert.equal(isSaneWatchUntil(bad, now), false);
});

test("the message the computer makes always has a sane until", () => {
  const now = at(0, 12).getTime();
  assert.equal(isSaneWatchUntil(watchStatusMessage(watchStatusOf({ tasks: 1, approvals: 0, now }), now).until, now), true);
});
