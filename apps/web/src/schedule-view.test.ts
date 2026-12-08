import assert from "node:assert/strict";
import test from "node:test";
import { dayChip, dayName, scheduleSummary, scheduleUseOf, USE_WORDS } from "./schedule-view";

const night = { enabled: true, rows: [{ id: "r1", enabled: true, days: [0, 1, 2, 3, 4, 5, 6], from: "23:00", to: "08:00" }] };
const at = (h: number, m = 0) => new Date(2026, 11, 8, h, m); // a Tuesday

test("the summary line: active until the end, starts today or tomorrow", () => {
  assert.equal(scheduleSummary(night, at(2), "he"), "עכשיו פעיל עד 08:00");
  assert.equal(scheduleSummary(night, at(2), "en"), "Active now until 08:00");
  assert.equal(scheduleSummary(night, at(23, 30), "he"), "עכשיו פעיל עד מחר ב-08:00");
  assert.equal(scheduleSummary(night, at(12), "he"), "יופעל היום ב-23:00");
  const morning = { enabled: true, rows: [{ id: "r1", enabled: true, days: [3], from: "09:00", to: "10:00" }] }; // Wednesday only
  assert.equal(scheduleSummary(morning, at(12), "he"), "יופעל מחר ב-09:00");
  assert.equal(scheduleSummary(morning, at(12), "en"), "Starts tomorrow at 09:00");
  assert.equal(scheduleSummary({ enabled: true, rows: [{ ...morning.rows[0]!, days: [5] }] }, at(12), "en"), "Starts Friday at 09:00");
});

test("the summary line: off, always, never, and the old stored shape", () => {
  assert.equal(scheduleSummary(undefined, at(12), "en"), "Off: no hour limit");
  assert.equal(scheduleSummary({ ...night, enabled: false }, at(12), "he"), "כבוי: ללא הגבלת שעות");
  assert.equal(scheduleSummary({ enabled: true, rows: [] }, at(12), "en"), "Never active");
  assert.equal(scheduleSummary({ enabled: true, rows: [{ id: "a", enabled: true, days: [0, 1, 2, 3, 4, 5, 6], from: "00:00", to: "00:00" }] }, at(12), "he"), "פעיל תמיד");
  assert.equal(scheduleSummary({ enabled: true, from: "23:00", to: "08:00" }, at(2), "en"), "Active now until 08:00");
});

test("day names and chips", () => {
  assert.equal(dayName(0, "he"), "ראשון");
  assert.equal(dayName(6, "en"), "Saturday");
  assert.equal(dayChip(1, "en"), "Mo");
  assert.equal(dayChip(6, "he"), "ש׳");
});

test("the update and quiet hours say what the hours do", () => {
  assert.equal(scheduleSummary(night, at(2), "en", "quiet"), "Quiet now until 08:00");
  assert.equal(scheduleSummary(night, at(12), "he", "quiet"), "השקט יתחיל היום ב-23:00");
  assert.equal(scheduleSummary(night, at(12), "en", "updates"), "Automatic install allowed today at 23:00");
  assert.equal(scheduleSummary(undefined, at(12), "en", "updates"), "Off: installs at any free moment");
  assert.equal(scheduleSummary(undefined, at(12), "en", "quiet"), "Off: every notification reaches you");
  for (const u of ["autonomous", "updates", "quiet"] as const) for (const k of ["until", "startsFrom", "off", "master", "hint"] as const) assert.ok(USE_WORDS[u][k][0] && USE_WORDS[u][k][1]);
});

test("which schedule a chat item shows", () => {
  assert.equal(scheduleUseOf(JSON.stringify({ at: 1 })), "autonomous");
  assert.equal(scheduleUseOf(JSON.stringify({ at: 1, which: "quiet" })), "quiet");
  assert.equal(scheduleUseOf(JSON.stringify({ at: 1, which: "updates" })), "updates");
  assert.equal(scheduleUseOf(JSON.stringify({ which: "x" })), "autonomous");
  assert.equal(scheduleUseOf("not json"), "autonomous");
  assert.equal(scheduleUseOf(undefined), "autonomous");
});
