import { test } from "node:test";
import assert from "node:assert/strict";
import { changeSelfHours, type SelfHoursSettings } from "./self-hours.js";

/** Nights only, 23:00-07:00 every day. */
const NIGHTS = { enabled: true, rows: [{ id: "n", enabled: true, days: [0, 1, 2, 3, 4, 5, 6], from: "23:00", to: "07:00" }] };
const at = (h: number, m = 0) => new Date(2026, 11, 19, h, m).getTime();

test("self hours: on needs an end within 12 h, writes only localOpenUntil; status and off say where things stand", async () => {
  const s: SelfHoursSettings = { autonomousHours: NIGHTS };
  let saves = 0;
  const save = async () => void saves++;
  assert.match((await changeSelfHours(s, save, "status", undefined, at(12))).text, /Off\. Outside the autonomous hours/);
  assert.equal((await changeSelfHours(s, save, "on", {}, at(12))).ok, false, "on needs its end");
  assert.equal((await changeSelfHours(s, save, "on", { hours: 13 }, at(12))).ok, false, "12 h at most");
  assert.equal(saves, 0);
  const on = await changeSelfHours(s, save, "on", { until: "15:00" }, at(12));
  assert.equal(on.ok, true);
  assert.match(on.text, /until 15:00/);
  assert.equal(s.localOpenUntil, at(15));
  assert.deepEqual(s.autonomousHours, NIGHTS, "the hours themselves are never changed");
  assert.match((await changeSelfHours(s, save, "status", undefined, at(13))).text, /On until 15:00/);
  // After its end it reads as off by itself.
  assert.match((await changeSelfHours(s, save, "status", undefined, at(16))).text, /^Off\./);
  const off = await changeSelfHours(s, save, "off", undefined, at(13));
  assert.match(off.text, /Turned off\. Outside the autonomous hours/);
  assert.equal(s.localOpenUntil, undefined);
  assert.equal(saves, 2);
});

test("self hours: with the autonomous hours off there is nothing to open and nothing is saved", async () => {
  const s: SelfHoursSettings = {};
  let saves = 0;
  const r = await changeSelfHours(s, async () => void saves++, "on", { hours: 2 }, at(12));
  assert.match(r.text, /hours are off/);
  assert.equal(s.localOpenUntil, undefined);
  assert.equal(saves, 0);
});
