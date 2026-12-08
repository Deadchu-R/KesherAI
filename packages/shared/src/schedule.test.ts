import assert from "node:assert/strict";
import test from "node:test";
import { cleanRowLabel, MAX_ROW_LABEL, cleanSchedule, defaultSchedule, isInSchedule, minutesOfDay, nextScheduleChange, normalizeSchedule, presetRows, type ScheduleRow, type WeeklySchedule } from "./schedule.js";

/** 2026-12-06 is a Sunday. Local-time dates (the code reads the local clock). */
const at = (day: number, h: number, m = 0) => new Date(2026, 11, 6 + day, h, m, 0);
const row = (over: Partial<ScheduleRow> = {}): ScheduleRow => ({ id: "a", enabled: true, days: [0, 1, 2, 3, 4, 5, 6], from: "23:00", to: "08:00", ...over });
const sched = (...rows: ScheduleRow[]): WeeklySchedule => ({ enabled: true, rows });

test("master switch off or nothing stored: always inside", () => {
  assert.equal(isInSchedule(undefined, at(0, 12)), true);
  assert.equal(isInSchedule({ ...sched(row()), enabled: false }, at(0, 12)), true);
  assert.equal(nextScheduleChange({ ...sched(row()), enabled: false }, at(0, 12)), undefined);
});

test("crossing midnight: the window belongs to the day it starts on", () => {
  const s = sched(row({ days: [0], from: "23:00", to: "08:00" })); // Sunday night only
  assert.equal(isInSchedule(s, at(0, 22, 59)), false);
  assert.equal(isInSchedule(s, at(0, 23, 0)), true);
  assert.equal(isInSchedule(s, at(1, 0, 0)), true); // Monday 00:00
  assert.equal(isInSchedule(s, at(1, 7, 59)), true);
  assert.equal(isInSchedule(s, at(1, 8, 0)), false);
  assert.equal(isInSchedule(s, at(1, 23, 30)), false); // Monday night is not listed
  assert.equal(isInSchedule(s, at(0, 3, 0)), false); // Sunday early morning belongs to Saturday night
});

test("Saturday night wraps to Sunday morning", () => {
  const s = sched(row({ days: [6] }));
  assert.equal(isInSchedule(s, at(6, 23, 30)), true); // Saturday 12th
  assert.equal(isInSchedule(s, at(7, 1, 0)), true); // Sunday 13th, the same window
  assert.equal(isInSchedule(s, at(7, 8, 0)), false);
  assert.equal(isInSchedule(s, at(6, 2, 0)), false); // Saturday early morning belongs to Friday night
});

test("same-day window, equal times mean the whole day, empty days or switched-off rows count for nothing", () => {
  const day = sched(row({ days: [1], from: "09:00", to: "17:30" }));
  assert.equal(isInSchedule(day, at(1, 8, 59)), false);
  assert.equal(isInSchedule(day, at(1, 9, 0)), true);
  assert.equal(isInSchedule(day, at(1, 17, 30)), false);
  assert.equal(isInSchedule(day, at(2, 10, 0)), false);
  assert.equal(isInSchedule(sched(row({ days: [3], from: "06:00", to: "06:00" })), at(3, 3, 0)), true);
  assert.equal(isInSchedule(sched(row({ days: [] })), at(1, 23, 30)), false);
  assert.equal(isInSchedule(sched(row({ enabled: false })), at(1, 23, 30)), false);
  assert.equal(isInSchedule(sched(), at(1, 12)), false); // "never"
});

test("overlapping rows add up", () => {
  const s = sched(row({ id: "a", days: [1], from: "08:00", to: "12:00" }), row({ id: "b", days: [1], from: "10:00", to: "14:00" }));
  assert.equal(isInSchedule(s, at(1, 9)), true);
  assert.equal(isInSchedule(s, at(1, 13)), true);
  assert.equal(isInSchedule(s, at(1, 14)), false);
  const c = nextScheduleChange(s, at(1, 9))!;
  assert.deepEqual([c.at.getHours(), c.active, c.daysAhead], [14, false, 0]); // 12:00 is not a change: row b still covers it
});

test("old one-window shape migrates into one row for all days", () => {
  const old = { enabled: true, from: "23:00", to: "08:00" };
  assert.deepEqual(normalizeSchedule(old), { enabled: true, rows: [{ id: "r1", enabled: true, days: [0, 1, 2, 3, 4, 5, 6], from: "23:00", to: "08:00" }] });
  assert.equal(isInSchedule(old, at(3, 23, 30)), true);
  assert.equal(isInSchedule(old, at(3, 12, 0)), false);
  assert.equal(isInSchedule({ ...old, enabled: false }, at(3, 12, 0)), true);
  assert.deepEqual(normalizeSchedule({ enabled: true, from: "25:00" })!.rows[0], { id: "r1", enabled: true, days: [0, 1, 2, 3, 4, 5, 6], from: "23:00", to: "08:00" });
  assert.equal(normalizeSchedule(undefined), undefined);
  assert.equal(normalizeSchedule("x"), undefined);
});

test("normalizeSchedule drops bad rows and repeated ids", () => {
  const n = normalizeSchedule({ enabled: true, rows: [{ id: "x", days: [1, 1, 9], from: "10:00", to: "11:00" }, { id: "x", days: [2, 1], from: "10:00", to: "11:00" }, { id: "x", days: [3], from: "7", to: "11:00" }, null] })!;
  assert.deepEqual(n.rows.map((r) => [r.id, r.days]), [["x", [1, 2]]]);
});

test("nextScheduleChange: active until the end, inactive until the next start (tomorrow)", () => {
  const night = sched(row());
  const a = nextScheduleChange(night, at(0, 23, 30))!;
  assert.deepEqual([a.active, a.at.getHours(), a.at.getMinutes(), a.daysAhead], [false, 8, 0, 1]);
  const b = nextScheduleChange(night, at(1, 12, 0))!;
  assert.deepEqual([b.active, b.at.getHours(), b.daysAhead], [true, 23, 0]);
  const c = nextScheduleChange(sched(row({ days: [3] })), at(0, 12, 0))!; // only Wednesday night: Sunday -> Wednesday
  assert.deepEqual([c.active, c.at.getDay(), c.daysAhead], [true, 3, 3]);
});

test("nextScheduleChange: always and never have no change; adjacent whole days merge", () => {
  assert.equal(nextScheduleChange(sched(...presetRows("always")), at(0, 12)), undefined);
  assert.equal(nextScheduleChange(sched(...presetRows("never")), at(0, 12)), undefined);
  const twoDays = sched(row({ days: [1, 2], from: "00:00", to: "00:00" }));
  const c = nextScheduleChange(twoDays, at(1, 5))!;
  assert.deepEqual([c.active, c.at.getDay(), c.at.getHours()], [false, 3, 0]); // Monday and Tuesday run into each other
});

test("presets", () => {
  assert.deepEqual(presetRows("weekdays", true)[0]!.days, [0, 1, 2, 3, 4]);
  assert.deepEqual(presetRows("weekdays")[0]!.days, [1, 2, 3, 4, 5]);
  assert.deepEqual(presetRows("weekend", true)[0]!.days, [5, 6]);
  assert.deepEqual(presetRows("weekend")[0]!.days, [6, 0]);
  assert.equal(presetRows("never").length, 0);
});

test("cleanSchedule: rows, legacy from/to, and refusals", () => {
  const cur = { enabled: true, from: "23:00", to: "08:00" };
  assert.deepEqual(cleanSchedule({ from: "22:30" }, cur).rows[0], { id: "r1", enabled: true, days: [0, 1, 2, 3, 4, 5, 6], from: "22:30", to: "08:00" });
  assert.deepEqual(cleanSchedule({ enabled: true }, undefined), { ...defaultSchedule(), enabled: true });
  const out = cleanSchedule({ rows: [{ id: "k", days: [5, 1], from: "01:00", to: "02:00", extra: 1 }, { days: [2], from: "03:00", to: "04:00", enabled: false }] }, cur);
  assert.deepEqual(out.rows, [{ id: "k", enabled: true, days: [1, 5], from: "01:00", to: "02:00" }, { id: "r1", enabled: false, days: [2], from: "03:00", to: "04:00" }]);
  assert.throws(() => cleanSchedule({ enabled: "yes" }));
  assert.throws(() => cleanSchedule({ from: "7pm" }));
  assert.throws(() => cleanSchedule({ rows: [{ days: [7], from: "01:00", to: "02:00" }] }));
  assert.throws(() => cleanSchedule({ rows: [{ days: [1], from: "1:00", to: "02:00" }] }));
  assert.throws(() => cleanSchedule({ rows: Array.from({ length: 21 }, () => row()) }));
  assert.throws(() => cleanSchedule("x"));
  assert.throws(() => cleanSchedule([]));
});

test("minutesOfDay accepts only HH:MM", () => {
  assert.equal(minutesOfDay("00:00"), 0);
  assert.equal(minutesOfDay("23:59"), 1439);
  for (const bad of ["24:00", "7:00", "07:60", "", "07:00:00", 700, undefined]) assert.equal(minutesOfDay(bad), undefined);
});

test("daylight saving (Asia/Jerusalem): a night window keeps its wall-clock edges", () => {
  const prev = process.env.TZ;
  process.env.TZ = "Asia/Jerusalem";
  try {
    // 2026-03-27 02:00 -> 03:00 (spring forward, Friday night), 2026-10-25 02:00 -> 01:00 (fall back, Sunday morning).
    const night = sched(row());
    const spring = new Date(2026, 2, 27, 23, 30);
    const c = nextScheduleChange(night, spring)!;
    assert.deepEqual([c.active, c.at.getFullYear(), c.at.getMonth(), c.at.getDate(), c.at.getHours()], [false, 2026, 2, 28, 8]);
    assert.equal(isInSchedule(night, new Date(2026, 2, 28, 3, 30)), true); // 02:30 does not exist; 03:30 is inside
    const fall = nextScheduleChange(night, new Date(2026, 9, 24, 23, 30))!;
    assert.deepEqual([fall.active, fall.at.getDate(), fall.at.getHours()], [false, 25, 8]);
    const before = nextScheduleChange(night, new Date(2026, 9, 25, 12, 0))!;
    assert.deepEqual([before.active, before.at.getDate(), before.at.getHours(), before.daysAhead], [true, 25, 23, 0]);
    // "Tomorrow" across a 25-hour day is still one calendar day ahead.
    const next = nextScheduleChange(sched(row({ days: [1] })), new Date(2026, 9, 25, 12, 0))!; // Sunday noon, window Monday 23:00
    assert.deepEqual([next.at.getDate(), next.daysAhead], [26, 1]);
  } finally {
    if (prev === undefined) delete process.env.TZ; else process.env.TZ = prev;
  }
});

test("row labels: cleaned, capped, optional, and rows without one stay as they were", () => {
  assert.equal(cleanRowLabel("  Night   builds \n"), "Night builds");
  assert.equal(cleanRowLabel("a\u0000b\u202Ec\u200Fd"), "a b c d", "control and direction characters go");
  assert.equal(cleanRowLabel("לילה ‏ שקט"), "לילה שקט");
  assert.equal(cleanRowLabel("x".repeat(500))?.length, MAX_ROW_LABEL);
  assert.equal(Array.from(cleanRowLabel("😀".repeat(100)) ?? "").length, MAX_ROW_LABEL, "counted in characters, not code units");
  for (const bad of [undefined, null, 5, {}, "", "   ", "\u200B"]) assert.equal(cleanRowLabel(bad), undefined);
  // Saved through the API: sanitized, empty ones dropped, a wrong type refused.
  const out = cleanSchedule({ rows: [{ id: "a", days: [1], from: "09:00", to: "17:00", label: " Work\u0007  hours " }, { id: "b", days: [2], from: "09:00", to: "17:00", label: "  " }, { id: "c", days: [3], from: "09:00", to: "17:00" }] });
  assert.deepEqual(out.rows.map((r) => r.label), ["Work hours", undefined, undefined]);
  assert.ok(!("label" in out.rows[1]!), "no empty key is stored");
  assert.throws(() => cleanSchedule({ rows: [{ id: "a", days: [1], from: "09:00", to: "17:00", label: 7 }] }), /label must be text/);
  // Stored, read back, and an old stored row without a label.
  const back = normalizeSchedule({ enabled: true, rows: [{ id: "a", enabled: true, days: [1], from: "09:00", to: "17:00", label: "Lunch\n" }, { id: "b", days: [1], from: "10:00", to: "11:00" }] });
  assert.deepEqual(back?.rows.map((r) => r.label), ["Lunch", undefined]);
  // The label never changes what is inside the schedule.
  assert.equal(isInSchedule(sched(row({ days: [1], from: "09:00", to: "17:00", label: "x" })), at(1, 10)), true);
  assert.equal(JSON.stringify(normalizeSchedule({ enabled: true, from: "22:00", to: "06:00" })), JSON.stringify({ enabled: true, rows: [{ id: "r1", enabled: true, days: [0, 1, 2, 3, 4, 5, 6], from: "22:00", to: "06:00" }] }));
});
