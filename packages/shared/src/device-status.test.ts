import { test } from "node:test";
import assert from "node:assert/strict";
import { agoText, awayText, cleanAwayNote, computerState, sinceClock } from "./device-status.js";

// The clock in the lines is the screen's local time: pinned to UTC here.
process.env.TZ = "UTC";

const now = Date.parse("2026-11-21T12:00:00Z");

test("status: answering is online, a sleep message makes it asleep, the rest is offline", () => {
  assert.equal(computerState({ online: true }), "online");
  assert.equal(computerState({ online: true, asleepSince: "2026-11-21T11:00:00Z" }), "online", "back wins over an old sleep mark");
  assert.equal(computerState({ online: false, asleepSince: "2026-11-21T11:58:00Z" }), "asleep");
  assert.equal(computerState({ online: false }), "offline", "an older computer never says it sleeps");
});

test("the away note keeps counts and the self-work flag only", () => {
  assert.deepEqual(cleanAwayNote({ downloads: 3.9, tasks: 0, selfWork: "yes", x: 1 }), { downloads: 3 });
  assert.deepEqual(cleanAwayNote({ downloads: 1e9, selfWork: true }), { downloads: 9999, selfWork: true });
  assert.deepEqual(cleanAwayNote(null), {});
});

test("the sleep line, Hebrew and English, with the clock time it said so and what was running", () => {
  const at = "2026-11-21T11:58:00Z";
  assert.equal(awayText({ at }, now, false), "Sleeping since 11:58 (said so)");
  assert.equal(awayText({ at }, now, true), "בשינה מאז 11:58 (הודיע)");
  assert.equal(awayText({ at, note: { downloads: 3 } }, now, false), "Sleeping since 11:58 (said so) · 3 downloads paused");
  assert.equal(awayText({ at, note: { downloads: 3, selfWork: true } }, now, true), "בשינה מאז 11:58 (הודיע) · 3 הורדות מושהות · עבודה עצמית נעצרה");
  assert.equal(awayText({ at, note: { tasks: 1 } }, now, false), "Sleeping since 11:58 (said so) · 1 task stopped");
  assert.equal(awayText({}, now, false), "Sleeping");
});

test("shut down, restarted or closed: Off since, not sleeping; an update wins over off", () => {
  assert.deepEqual(cleanAwayNote({ off: true, tasks: 2 }), { tasks: 2, off: true });
  assert.deepEqual(cleanAwayNote({ off: "yes" }), {});
  assert.deepEqual(cleanAwayNote({ off: true, update: "0.6.500" }), { update: "0.6.500" });
  assert.equal(awayText({ at: "2026-11-21T09:10:00Z", note: { off: true } }, now, false), "Off since 09:10 (said so)");
  assert.equal(awayText({ at: "2026-11-21T09:10:00Z", note: { off: true } }, now, true), "כבוי מאז 09:10 (הודיע)");
});

test("since: the time today, the date and time on an earlier day", () => {
  assert.equal(sinceClock("2026-11-21T21:10:00Z", Date.parse("2026-11-21T22:00:00Z")), "21:10");
  assert.equal(sinceClock("2026-11-20T21:10:00Z", now), "20.11 21:10");
  assert.equal(sinceClock("nope", now), "");
});

test("ago: minutes, hours, days", () => {
  assert.equal(agoText("2026-11-21T11:59:40Z", now, false), "just now");
  assert.equal(agoText("2026-11-21T09:00:00Z", now, true), "לפני 3 שע'");
  assert.equal(agoText("2026-11-18T12:00:00Z", now, false), "3 days ago");
  assert.equal(agoText("nope", now, false), "");
});

test("an away note for an update keeps a version only, and says restarting instead of sleep", () => {
  assert.deepEqual(cleanAwayNote({ update: "0.6.498", tasks: 1 }), { tasks: 1, update: "0.6.498" });
  assert.deepEqual(cleanAwayNote({ update: "0.6.498; rm -rf" }), {});
  const now = Date.parse("2026-11-27T15:52:00Z");
  assert.equal(awayText({ at: "2026-11-27T15:50:00Z", note: { update: "0.6.498" } }, now, false), "PC restarting for update 0.6.498 · 2 min ago");
  assert.match(awayText({ at: "2026-11-27T15:50:00Z", note: { update: "0.6.498" } }, now, true), /^המחשב מופעל מחדש לעדכון 0\.6\.498/);
});
