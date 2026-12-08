import assert from "node:assert/strict";
import test from "node:test";
import { idleMinutesNow, unloadHoursNow, UNLOAD_HOURS_IDLE_MINUTES, isScheduleUse, quietMutesNote, quietNow, updatesAllowedNow } from "./schedule-uses.js";

/** 2026-12-06 is a Sunday; local-time dates. */
const at = (day: number, h: number) => new Date(2026, 11, 6 + day, h, 0, 0);
const night = { enabled: true, rows: [{ id: "r1", enabled: true, days: [0, 1, 2, 3, 4, 5, 6], from: "23:00", to: "08:00" }] };

test("update hours: absent or off allow always; on allows only inside", () => {
  assert.equal(updatesAllowedNow(undefined, at(0, 12)), true);
  assert.equal(updatesAllowedNow({ ...night, enabled: false }, at(0, 12)), true);
  assert.equal(updatesAllowedNow(night, at(0, 12)), false);
  assert.equal(updatesAllowedNow(night, at(0, 23)), true);
  assert.equal(updatesAllowedNow({ enabled: true, from: "23:00", to: "08:00" }, at(1, 3)), true); // old shape
});

test("quiet hours: off or absent is never quiet; on is quiet inside", () => {
  assert.equal(quietNow(undefined, at(0, 3)), false);
  assert.equal(quietNow({ ...night, enabled: false }, at(0, 3)), false);
  assert.equal(quietNow(night, at(0, 3)), true);
  assert.equal(quietNow(night, at(0, 12)), false);
});

test("quiet hours mute everything except approvals and untagged alerts", () => {
  const q = at(0, 2);
  assert.equal(quietMutesNote({ kind: "chat", phone: true, category: "chats" }, night, q), true);
  assert.equal(quietMutesNote({ category: "reminders", phone: true }, night, q), true);
  assert.equal(quietMutesNote({}, night, q), true); // small background note
  assert.equal(quietMutesNote({ actions: [{}] }, night, q), false); // approval buttons
  assert.equal(quietMutesNote({ question: "ok?" }, night, q), false);
  assert.equal(quietMutesNote({ category: "approvals" }, night, q), false);
  assert.equal(quietMutesNote({ phone: true }, night, q), false); // untagged alert (disk, security)
  assert.equal(quietMutesNote({ category: "chats" }, night, at(0, 12)), false); // outside the hours
  assert.equal(quietMutesNote({ category: "chats" }, undefined, q), false); // setting missing
});

test("isScheduleUse", () => {
  assert.equal(isScheduleUse("quiet"), true);
  assert.equal(isScheduleUse("x"), false);
  assert.equal(isScheduleUse(undefined), false);
});

test("unload hours: off or absent change nothing; inside they only shorten the idle time (also a model set to stay loaded)", () => {
  for (const cfg of [undefined, { ...night, enabled: false }]) {
    assert.equal(unloadHoursNow(cfg, at(0, 2)), false);
    assert.equal(idleMinutesNow(10, cfg, at(0, 2)), 10);
    assert.equal(idleMinutesNow(0, cfg, at(0, 2)), 0);
  }
  assert.equal(idleMinutesNow(10, night, at(0, 12)), 10, "outside the hours");
  assert.equal(idleMinutesNow(10, night, at(0, 2)), UNLOAD_HOURS_IDLE_MINUTES);
  assert.equal(idleMinutesNow(0, night, at(0, 2)), UNLOAD_HOURS_IDLE_MINUTES);
  assert.equal(idleMinutesNow(0.5, night, at(0, 2)), 0.5, "never longer than before");
  assert.equal(isScheduleUse("unload"), true);
});
