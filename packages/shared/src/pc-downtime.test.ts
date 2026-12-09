import { test } from "node:test";
import assert from "node:assert/strict";
import { cleanDowntime, cleanQuietHint, detectDowntime, downtimeHelpful, downtimeText, durationText, offlineNoticeDue, offlineNoticeText, quietAtPc, recentDowntime } from "./pc-downtime.js";

// The clock in the lines is the screen's local time: pinned to UTC here.
process.env.TZ = "UTC";

const at = (s: string) => Date.parse(`2026-12-09T${s}:00Z`);

test("a Windows restart that waited at the sign-in screen is found, with the wait", () => {
  const r = detectDowntime({ lastAliveAt: at("01:28"), bootAt: at("01:31"), now: at("08:47") });
  assert.equal(r?.kind, "signin-wait");
  assert.equal(r?.waitedMin, 436);
  assert.equal(r?.bootAt, "2026-12-09T01:31:00.000Z");
});

test("a restart that came back by itself is only a restart", () => {
  const r = detectDowntime({ lastAliveAt: at("01:28"), bootAt: at("01:31"), now: at("01:40") });
  assert.equal(r?.kind, "restart");
});

test("no boot in the gap: closed when it said goodbye, else unknown", () => {
  assert.equal(detectDowntime({ lastAliveAt: at("01:00"), bootAt: at("00:10"), goodbyeAt: at("01:00"), now: at("03:00") })?.kind, "closed");
  assert.equal(detectDowntime({ lastAliveAt: at("01:00"), bootAt: at("00:10"), now: at("03:00") })?.kind, "unknown");
});

test("a first start and a short gap are not downtime", () => {
  assert.equal(detectDowntime({ now: at("08:00") }), undefined);
  assert.equal(detectDowntime({ lastAliveAt: at("07:55"), now: at("08:00") }), undefined);
  assert.equal(detectDowntime({ lastAliveAt: Number.NaN, now: at("08:00") }), undefined);
});

test("the line says when, how long and why, in both languages", () => {
  const r = detectDowntime({ lastAliveAt: at("01:28"), bootAt: at("01:31"), now: at("08:47") })!;
  const now = at("09:00");
  assert.match(downtimeText(r, now, false), /^The PC was down 01:28 – 08:47 \(7 h 19 min\): Windows restarted at 01:31 and the PC waited at the sign-in screen/);
  assert.match(downtimeText(r, now, true), /^המחשב היה למטה 01:28 – 08:47 \(7 שע' 19 דק'\): Windows הופעל מחדש ב-01:31/);
  assert.equal(durationText(120, false), "2 h");
  assert.equal(durationText(5, true), "5 דק'");
  assert.equal(downtimeHelpful(r), true);
  assert.equal(downtimeHelpful(undefined), false);
});

test("a record from outside is cleaned: bad times, kinds and negative numbers are dropped", () => {
  const ok = { from: "2026-12-09T01:00:00Z", to: "2026-12-09T05:00:00Z", kind: "restart", waitedMin: 3.7, extra: 1 };
  assert.deepEqual(cleanDowntime(ok), { from: "2026-12-09T01:00:00.000Z", to: "2026-12-09T05:00:00.000Z", kind: "restart", waitedMin: 3 });
  assert.equal(cleanDowntime({ ...ok, kind: "boom" }), undefined);
  assert.equal(cleanDowntime({ ...ok, to: "2026-12-08T05:00:00Z" }), undefined);
  assert.equal(cleanDowntime({ ...ok, from: "x" }), undefined);
  assert.equal(cleanDowntime({ ...ok, waitedMin: -4 })?.waitedMin, undefined);
  assert.equal(cleanDowntime(null), undefined);
});

test("recent records: only the last days, newest first", () => {
  const mk = (to: string) => ({ from: "2026-12-01T00:00:00.000Z", to, kind: "unknown" as const });
  const list = [mk("2026-12-01T10:00:00.000Z"), mk("2026-12-09T05:00:00.000Z"), mk("2026-12-08T05:00:00.000Z")];
  assert.deepEqual(recentDowntime(list, at("09:00")).map((r) => r.to), ["2026-12-09T05:00:00.000Z", "2026-12-08T05:00:00.000Z"]);
});

// Quiet hours 23:00-08:00 every day, on a PC two hours ahead of UTC (Israel winter: getTimezoneOffset = -120).
const quiet = cleanQuietHint({ schedule: { enabled: true, rows: [{ id: "r1", enabled: true, days: [0, 1, 2, 3, 4, 5, 6], from: "23:00", to: "08:00" }] }, tz: -120 });

test("quiet hours are read on the PC's wall clock, whatever zone the hub runs in", () => {
  assert.ok(quiet);
  assert.equal(quietAtPc(quiet, at("21:30")), true, "23:30 at the PC");
  assert.equal(quietAtPc(quiet, at("05:00")), true, "07:00 at the PC");
  assert.equal(quietAtPc(quiet, at("06:30")), false, "08:30 at the PC");
  assert.equal(quietAtPc(quiet, at("12:00")), false);
  assert.equal(quietAtPc(undefined, at("01:00")), false);
  assert.equal(cleanQuietHint({ schedule: { enabled: false, rows: [] }, tz: 0 }), undefined, "off is no hint");
  assert.equal(cleanQuietHint({ schedule: { enabled: true, rows: [] }, tz: 9999 }), undefined);
});

test("the offline note: only for an off PC, a few hours, queued work, once, never in quiet hours", () => {
  const base = { now: at("12:00"), online: false, lastSeen: at("07:30"), queuedTasks: 2 };
  assert.deepEqual(offlineNoticeDue(base), { hours: 4, queued: 2 });
  assert.equal(offlineNoticeDue({ ...base, online: true }), undefined);
  assert.equal(offlineNoticeDue({ ...base, queuedTasks: 0 }), undefined, "nothing waits");
  assert.equal(offlineNoticeDue({ ...base, lastSeen: at("10:30") }), undefined, "only 1 hour");
  assert.equal(offlineNoticeDue({ ...base, lastSeen: undefined }), undefined);
  assert.equal(offlineNoticeDue({ ...base, toldFor: base.lastSeen }), undefined, "told already for this outage");
  assert.deepEqual(offlineNoticeDue({ ...base, toldFor: at("01:00") }), { hours: 4, queued: 2 }, "a new outage is told again");
  const night = { ...base, now: at("02:00"), lastSeen: at("21:00") - 86_400_000, quiet };
  assert.equal(offlineNoticeDue(night), undefined, "02:00 UTC = 04:00 at the PC: quiet");
  assert.ok(offlineNoticeDue({ ...night, now: at("07:00") }), "09:00 at the PC: after the quiet hours");
});

test("the note's words carry counts only", () => {
  assert.equal(offlineNoticeText({ hours: 7, queued: 3 }, "Home PC", false).body, "Home PC has been offline for 7 hours · 3 tasks waiting");
  assert.equal(offlineNoticeText({ hours: 1, queued: 1 }, "Home PC", true).body, "Home PC לא מחובר כבר 1 שעה · 1 משימה ממתינה");
});
