import { test } from "node:test";
import assert from "node:assert/strict";
import { deleteHints, libraryEntry, nextPrompt, promptIdOf, promptStatus, withSchedule, type ChatRecord } from "./research-status.js";

const DAY = 86_400_000;

test("prompt matching: the KesherAI#<n> line names the prompt", () => {
  assert.equal(promptIdOf("KesherAI#12 voice cloning"), 12);
  assert.equal(promptIdOf("\u200fkesherai#7"), 7);
  assert.equal(promptIdOf("KesherAI research: voice"), undefined);
  assert.equal(promptIdOf("My holiday plan"), undefined);
});

test("status transitions: not sent → sent → scheduled → done", () => {
  const req = { id: 3, status: "asked" as const };
  assert.equal(promptStatus(req, []), "not-sent");
  assert.equal(promptStatus(req, [{ id: "a", title: "KesherAI#4 x", reqId: 4, at: 1 }]), "not-sent");
  assert.equal(promptStatus(req, [{ id: "a", title: "KesherAI#3 x", reqId: 3, at: 1 }]), "sent");
  assert.equal(promptStatus(req, [{ id: "a", title: "KesherAI#3 x", reqId: 3, at: 1, scheduled: true }]), "scheduled");
  assert.equal(promptStatus(req, [{ id: "a", title: "KesherAI#3 x", reqId: 3, at: 1, scheduled: true }, { id: "b", title: "KesherAI#3 x", reqId: 3, at: 2, file: "f.md" }]), "done");
  assert.equal(promptStatus({ id: 3, status: "done" }, []), "done");
});

test("continue: the oldest prompt not sent yet", () => {
  assert.equal(nextPrompt([{ id: 5, status: "not-sent" }, { id: 2, status: "done" }, { id: 4, status: "not-sent" }]), 4);
  assert.equal(nextPrompt([{ id: 2, status: "sent" }]), undefined);
});

test("delete suggestions: old saved, duplicates, scheduling-only done elsewhere; marks win", () => {
  const now = 100 * DAY;
  const chats: ChatRecord[] = [
    { id: "old", title: "KesherAI#1 a", reqId: 1, at: now - 10 * DAY, file: "a.md" },
    { id: "fresh", title: "KesherAI#2 b", reqId: 2, at: now - DAY, file: "b.md" },
    { id: "dupOld", title: "KesherAI#2 b", reqId: 2, at: now - 2 * DAY },
    { id: "sched", title: "KesherAI#3 c", reqId: 3, at: now - DAY, scheduled: true },
    { id: "schedWait", title: "KesherAI#4 d", reqId: 4, at: now - DAY, scheduled: true },
    { id: "kept", title: "KesherAI#5 e", reqId: 5, at: now - 30 * DAY, file: "e.md", mark: "keep" },
  ];
  const hints = Object.fromEntries(deleteHints(chats, new Set([1, 2, 3, 5]), now).map((h) => [h.id, h.reason]));
  assert.deepEqual(hints, { old: "saved-old", dupOld: "duplicate", sched: "schedule-done-elsewhere" });
});

test("copy with schedule puts the line first, only for HH:MM", () => {
  assert.equal(withSchedule("KesherAI#1 x\n\nbody", "07:05"), "Schedule this task: run it once at 07:05 (Israel time). Title the chat exactly as the next line.\nKesherAI#1 x\n\nbody");
  assert.equal(withSchedule("p", "25:00"), "p");
});

test("library entry: title, date, source, tasks and the first paragraph", () => {
  const text = "# Voice cloning\n\nSource: Gemini scheduled action, read by KesherAI\n\nKesherAI#4 Voice cloning\n\nVoice cloning tools compared: XTTS, F5 and others, with what to take for KesherAI.\n\nTasks:\n- S: add F5\n- M: compare\n";
  const e = libraryEntry("gemini-2026-11-30-voice-cloning", text);
  assert.equal(e.title, "Voice cloning");
  assert.equal(e.date, "2026-11-30");
  assert.equal(e.source, "reader");
  assert.equal(e.tasks, 2);
  assert.match(e.summary, /^Voice cloning tools compared/);
  assert.equal(libraryEntry("x", "# T\n\nSource: Gemini connector (kesher_submit_research)\n").source, "connector");
});
