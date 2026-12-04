import assert from "node:assert/strict";
import { test } from "node:test";
import { designNote, finishedNote, OVERDUE_MS, overdueNote, RESEARCH_PATH, RESEARCH_PREFIX, scheduledDue, waitingNote } from "./research-notify.js";

test("research notes: 'waiting' at most once a day unless the count grows", () => {
  const a = waitingNote(2, {}, "2026-11-30");
  assert.ok(a.note?.title.startsWith(RESEARCH_PREFIX));
  assert.match(a.note!.body, /2 research prompts are waiting to be sent to Gemini/);
  assert.equal(a.note!.path, RESEARCH_PATH);
  assert.equal(waitingNote(2, a.state, "2026-11-30").note, undefined, "same day, same count");
  const less = waitingNote(1, a.state, "2026-11-30");
  assert.equal(less.note, undefined);
  assert.ok(waitingNote(2, less.state, "2026-11-30").note, "grew again from 1 to 2");
  assert.ok(waitingNote(3, a.state, "2026-11-30").note, "the count grew");
  assert.ok(waitingNote(2, a.state, "2026-12-01").note, "a new day");
  assert.equal(waitingNote(0, a.state, "2026-12-01").note, undefined);
});

test("research notes: 'Gemini finished' with the task count", () => {
  const n = finishedNote("Voice mode", 3);
  assert.equal(n.title, `${RESEARCH_PREFIX} Gemini סיים / Gemini finished: Voice mode`);
  assert.equal(n.body, "Gemini finished: Voice mode — 3 tasks added.");
  assert.match(finishedNote("X", 1).body, /1 task added/);
});

test("research notes: a scheduled research more than 2 hours late is told once", () => {
  const now = Date.parse("2026-11-30T20:00:00Z");
  const list = [{ key: "a", title: "KesherAI#3 Voice", dueAt: now - OVERDUE_MS - 1 }, { key: "b", title: "KesherAI#4 Sync", dueAt: now - 60_000 }];
  const r = overdueNote(list, {}, now);
  assert.match(r.note!.body, /hasn't answered yet: KesherAI#3 Voice$/);
  assert.equal(overdueNote(list, r.state, now).note, undefined, "told once");
});

test("research notes: a schedule line's Israel time sets when it is due; without one, a day after it was seen", () => {
  // 30.11 is winter time in Israel (UTC+2): 21:00 there is 19:00 UTC.
  const seen = Date.parse("2026-11-30T17:00:00Z");
  assert.equal(new Date(scheduledDue("Schedule this task: run it once at 21:00 (Israel time).\nKesherAI#3 x", seen)).toISOString(), "2026-11-30T19:00:00.000Z");
  // Seen after the time already passed (the reader runs every few hours): still that day's time.
  assert.equal(new Date(scheduledDue("run it once at 21:00", Date.parse("2026-11-30T21:30:00Z"))).toISOString(), "2026-11-30T19:00:00.000Z");
  assert.equal(scheduledDue("KesherAI#3 x", seen), seen + 24 * 3_600_000);
});

test("research notes: 'Gemini finished design' says boards saved and partial", () => {
  const n = designNote("Home", 3, 1);
  assert.equal(n.body, "Gemini finished design: Home - 3 boards saved (1 partial)");
  assert.ok(n.title.startsWith(RESEARCH_PREFIX));
  assert.equal(n.path, RESEARCH_PATH);
  assert.match(designNote("Home", 2, 0, 1).body, /, 1 too big, skipped$/);
});
