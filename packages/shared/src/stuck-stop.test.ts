import { test } from "node:test";
import assert from "node:assert/strict";
import {
  cleanStuckRecords, isStuckNote, localDayOf, stuckChatNote, stuckMinutes, stuckNote,
  stuckOutcome, stuckResumePrompt, stuckStopActive, stuckStopLine, type StuckStopRecord,
} from "./stuck-stop.js";

test("stuckMinutes defaults, rounds down and caps the timeout", () => {
  assert.equal(stuckMinutes(), 15);
  assert.equal(stuckMinutes({ minutes: 7.9 }), 7);
  assert.equal(stuckMinutes({ minutes: 0 }), 15);
  assert.equal(stuckMinutes({ minutes: 1 }), 1);
  assert.equal(stuckMinutes({ minutes: 120 }), 120);
  assert.equal(stuckMinutes({ minutes: 121 }), 120);
  assert.equal(stuckMinutes({ minutes: Infinity }), 15);
});

test("localDayOf formats dates and timestamps at local midnight", () => {
  const midnight = new Date(2026, 0, 1);
  assert.equal(localDayOf(midnight), "2026-01-01");
  assert.equal(localDayOf(midnight.getTime() - 1), "2025-12-31");
});

test("stuckStopActive follows autonomous hours and the owner's override", () => {
  const from = new Date(2026, 0, 1, 9).getTime();
  const to = new Date(2026, 0, 1, 10).getTime();
  const autonomousHours = { enabled: true, from: "09:00", to: "10:00" };
  assert.equal(stuckStopActive({ now: from }), true);
  assert.equal(stuckStopActive({ now: from - 1, autonomousHours }), false);
  assert.equal(stuckStopActive({ now: from, autonomousHours }), true);
  assert.equal(stuckStopActive({ now: to - 1, autonomousHours }), true);
  assert.equal(stuckStopActive({ now: to, autonomousHours }), false);
  assert.equal(stuckStopActive({ now: to + 1, autonomousHours }), false);
  assert.equal(stuckStopActive({ now: to, autonomousHours, settings: { ownerDay: "2026-01-01" } }), true);
  assert.equal(stuckStopActive({ now: to, autonomousHours, settings: { ownerDay: "2025-12-31" } }), false);
  assert.equal(stuckStopActive({ now: from, autonomousHours, settings: { enabled: false } }), false);
  assert.equal(stuckStopActive({ now: from, autonomousHours, byHand: true }), false);
});

test("stuckOutcome requeues only before the first restart", () => {
  assert.equal(stuckOutcome(undefined), "requeue");
  assert.equal(stuckOutcome(0), "requeue");
  assert.equal(stuckOutcome(1), "fail");
  assert.equal(stuckOutcome(2), "fail");
});

test("stuckNote tells the owner whether the task was requeued or failed", () => {
  assert.match(stuckNote(7, "requeue"), /^Stopped: no progress for 7 min.*back to the queue once.*במשך 7 דק׳/);
  assert.match(stuckNote(120, "fail"), /^Stopped: no progress for 120 min.*Marked failed.*במשך 120 דק׳/);
});

test("isStuckNote recognizes the prefix with CRLF or a cut-off ending", () => {
  assert.equal(isStuckNote("Stopped: no progress for 7 min.\r\nMore details"), true);
  assert.equal(isStuckNote("Stopped: no progress for"), true);
  assert.equal(isStuckNote("Stopped: no progress fo"), false);
  assert.equal(isStuckNote("Log entry\r\nStopped: no progress for 7 min."), false);
  assert.equal(isStuckNote(""), false);
  assert.equal(isStuckNote(), false);
});

test("stuckChatNote gives the duration and how to resume in both languages", () => {
  assert.match(stuckChatNote(15), /^Stopped: no progress for 15 min.*"Continue what was running".*במשך 15 דק׳.*"המשך את מה שרץ"/);
});

test("stuckResumePrompt tells the model where to pick up", () => {
  assert.match(stuckResumePrompt(15), /after 15 minutes without progress.*Continue the task from where it stopped/);
  assert.match(stuckResumePrompt(15), /look at the last tool results.*do not repeat finished steps/);
});

test("stuckStopLine labels chats and tasks in the requested language", () => {
  assert.equal(
    stuckStopLine({ kind: "task", title: "Build", minutes: 7, outcome: "requeue" }, "en"),
    'Task "Build" stopped: no progress for 7 min. It went back to the queue once.',
  );
  assert.equal(
    stuckStopLine({ kind: "chat", title: "", minutes: 15, outcome: "waits" }, "he"),
    'צ׳אט "" נעצר: אין התקדמות במשך 15 דק׳. "המשך את מה שרץ" מחזיר אותו.',
  );
});

const record: StuckStopRecord = { kind: "chat", ref: "chat-1", title: "Build", minutes: 15, outcome: "waits", at: 1 };

test("cleanStuckRecords drops malformed records and enforces field lengths", () => {
  const atLimit = { ...record, ref: "r".repeat(200), title: "a".repeat(120) };
  assert.deepEqual(cleanStuckRecords(undefined), []);
  assert.deepEqual(cleanStuckRecords([]), []);
  assert.deepEqual(cleanStuckRecords([
    null, {}, { ...record, outcome: "fail" }, { ...atLimit, ref: atLimit.ref + "r" }, atLimit,
    { ...record, kind: "task", outcome: "requeue", title: atLimit.title + "b", at: 2, extra: true },
  ]), [
    { ...record, kind: "task", outcome: "requeue", title: atLimit.title, at: 2 },
    atLimit,
  ]);
});

test("cleanStuckRecords keeps the newest 20 stops", () => {
  const twenty = Array.from({ length: 20 }, (_, i) => ({ ...record, ref: `chat-${20 - i}`, at: 20 - i }));
  assert.deepEqual(cleanStuckRecords([...twenty].reverse()), twenty);
  assert.deepEqual(cleanStuckRecords([{ ...record, at: 0 }, ...twenty]), twenty);
});
