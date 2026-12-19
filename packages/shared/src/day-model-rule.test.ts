import { test } from "node:test";
import assert from "node:assert/strict";
import { backgroundLoadVerdict, isModelDay, unloadAtDay } from "./day-model-rule.js";

const at = (h: number, m = 0) => new Date(2026, 11, 19, h, m);

test("day is 08:00-23:00 when no autonomous hours are set", () => {
  assert.equal(isModelDay(at(7, 59)), false);
  assert.equal(isModelDay(at(8, 0)), true);
  assert.equal(isModelDay(at(22, 59)), true);
  assert.equal(isModelDay(at(23, 0)), false);
  assert.equal(isModelDay(at(2)), false);
});

test("with autonomous hours on, day is outside them", () => {
  const hours = { enabled: true, from: "01:00", to: "06:00" };
  assert.equal(isModelDay(at(3), { autonomousHours: hours }), false);
  assert.equal(isModelDay(at(23, 30), { autonomousHours: hours }), true);
  // Off: the default night again.
  assert.equal(isModelDay(at(23, 30), { autonomousHours: { ...hours, enabled: false } }), false);
});

test("a background load waits by day unless the switch allows it", () => {
  const no = backgroundLoadVerdict(at(10));
  assert.equal(no.ok, false);
  assert.ok(!no.ok && /background job waits for the night/.test(no.en) && /מחכה ללילה/.test(no.he));
  assert.deepEqual(backgroundLoadVerdict(at(10), { backgroundByDay: true }), { ok: true });
  assert.deepEqual(backgroundLoadVerdict(at(2)), { ok: true });
});

test("at day start only an idle model a background job loaded goes", () => {
  const day = at(8, 1);
  assert.equal(unloadAtDay({ kind: "request", busy: false, keepLoaded: false }, day), true);
  assert.equal(unloadAtDay({ kind: "request", busy: true, keepLoaded: false }, day), false);
  assert.equal(unloadAtDay({ kind: "request", busy: false, keepLoaded: true }, day), false);
  for (const kind of ["chat", "chosen", "helper", "startup", "settings", undefined]) assert.equal(unloadAtDay({ kind, busy: false, keepLoaded: false }, day), false, String(kind));
  assert.equal(unloadAtDay({ kind: "request", busy: false, keepLoaded: false }, at(3)), false);
  assert.equal(unloadAtDay({ kind: "request", busy: false, keepLoaded: false }, day, { backgroundByDay: true }), false);
});
