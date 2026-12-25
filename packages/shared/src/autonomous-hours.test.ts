import assert from "node:assert/strict";
import test from "node:test";
import { AUTONOMOUS_HOURS_DEFAULTS, autonomousScheduleOf, cleanAutonomousHours, heldByHours, inAutonomousWindow } from "./autonomous-hours.js";
import { minutesOfDay } from "./schedule.js";

/** A local-time clock (the function reads the PC's local clock, so the tests build local dates). */
const at = (h: number, m = 0) => new Date(2026, 11, 8, h, m, 0);
const night = { enabled: true, from: "23:00", to: "08:00" };

test("disabled or missing: always inside", () => {
  assert.equal(inAutonomousWindow(at(12), undefined), true);
  assert.equal(inAutonomousWindow(at(12), { ...night, enabled: false }), true);
});

test("crossing midnight: from is included, to is not", () => {
  assert.equal(inAutonomousWindow(at(22, 59), night), false);
  assert.equal(inAutonomousWindow(at(23, 0), night), true);
  assert.equal(inAutonomousWindow(at(0, 0), night), true);
  assert.equal(inAutonomousWindow(at(7, 59), night), true);
  assert.equal(inAutonomousWindow(at(8, 0), night), false);
  assert.equal(inAutonomousWindow(at(10, 11), night), false);
});

test("same-day window and equal times", () => {
  const day = { enabled: true, from: "09:00", to: "17:30" };
  assert.equal(inAutonomousWindow(at(8, 59), day), false);
  assert.equal(inAutonomousWindow(at(9, 0), day), true);
  assert.equal(inAutonomousWindow(at(17, 29), day), true);
  assert.equal(inAutonomousWindow(at(17, 30), day), false);
  assert.equal(inAutonomousWindow(at(3), { enabled: true, from: "06:00", to: "06:00" }), true);
});

test("a bad time falls back to the default 23:00-08:00; a number clock works", () => {
  assert.equal(inAutonomousWindow(at(12), { enabled: true, from: "25:00", to: "08:00" }), false);
  assert.equal(inAutonomousWindow(at(23, 30), { enabled: true, from: "25:00", to: "08:00" }), true);
  assert.equal(inAutonomousWindow(at(12).getTime(), night), false);
});

test("minutesOfDay accepts only HH:MM", () => {
  assert.equal(minutesOfDay("00:00"), 0);
  assert.equal(minutesOfDay("23:59"), 1439);
  for (const bad of ["24:00", "7:00", "07:60", "", "07:00:00", 700, undefined]) assert.equal(minutesOfDay(bad), undefined);
});

test("cleanAutonomousHours migrates the old shape to the weekly one and refuses the rest", () => {
  const all = [0, 1, 2, 3, 4, 5, 6];
  assert.deepEqual(cleanAutonomousHours({ enabled: true }), { enabled: true, rows: [{ id: "r1", enabled: true, days: all, from: "23:00", to: "08:00" }] });
  assert.deepEqual(cleanAutonomousHours({ from: "22:30", to: "06:15", extra: 1 }, { enabled: true, from: "23:00", to: "08:00" }), { enabled: true, rows: [{ id: "r1", enabled: true, days: all, from: "22:30", to: "06:15" }] });
  assert.deepEqual(cleanAutonomousHours({}, undefined), AUTONOMOUS_HOURS_DEFAULTS);
  assert.deepEqual(autonomousScheduleOf({ enabled: true, from: "01:00", to: "02:00" }).rows[0]!.from, "01:00");
  assert.deepEqual(autonomousScheduleOf(undefined), AUTONOMOUS_HOURS_DEFAULTS);
  assert.throws(() => cleanAutonomousHours({ enabled: "yes" }));
  assert.throws(() => cleanAutonomousHours({ from: "7pm" }));
  assert.throws(() => cleanAutonomousHours("x"));
  assert.throws(() => cleanAutonomousHours([]));
});

test("only work computed on this computer waits for the hours", () => {
  const closed = at(12);
  assert.equal(heldByHours("local", closed, night), true);
  for (const cloud of ["claude", "codex", "ghostcli", "gemini", "cloud"]) assert.equal(heldByHours(cloud, closed, night), false, cloud);
  assert.equal(heldByHours("local", at(23, 30), night), false);
  assert.equal(heldByHours("local", closed, undefined), false, "the setting is off");
});
