import assert from "node:assert/strict";
import { test } from "node:test";
import { LEAD_SESSION, leadHoldOf, leadResumeMessage, leadResumeNoteOf, leadResumePrompt, leadResumeStep } from "./lead-session.js";
import { updateWaitsOf, updateWaitText, type UpdateWaitFacts } from "./update-waits.js";

const MIN = 60_000;
const T = 1_000 * 3600_000;

test("lead hold: active while it called KesherAI in the last 20 minutes", () => {
  assert.equal(leadHoldOf(T - 5 * MIN, T), "active");
  assert.equal(leadHoldOf(T - 5 * MIN, T, T - 30 * MIN), "active");
});

test("lead hold: a stale or never-seen lead never holds the update", () => {
  assert.equal(leadHoldOf(undefined, T), "none");
  assert.equal(leadHoldOf(T - LEAD_SESSION.activeMs, T), "none");
  assert.equal(leadHoldOf(T - 3 * 3600_000, T, T - 10 * MIN), "none");
});

test("lead hold: capped after two hours of waiting, even while it works", () => {
  assert.equal(leadHoldOf(T - MIN, T, T - LEAD_SESSION.capMs), "capped");
  assert.equal(leadHoldOf(T - MIN, T, T - LEAD_SESSION.capMs + MIN), "active");
});

test("update waits: an active lead holds and is forceable; a capped one is listed but does not hold", () => {
  const none: UpdateWaitFacts = { chats: [], downloads: [], updating: false, study: 0, engineBusy: 0, builds: [] };
  const active = updateWaitsOf({ ...none, lead: { lastSeen: T - MIN } }, T);
  assert.equal(active.holding, 1);
  assert.equal(active.canForce, true);
  assert.equal(active.items[0]!.kind, "lead");
  assert.match(updateWaitText(active.items[0]!, true).what, /שיחת הניהול/);
  assert.match(updateWaitText(active.items[0]!, false).why, /current item/);
  const capped = updateWaitsOf({ ...none, lead: { lastSeen: T - MIN, capped: true } }, T);
  assert.equal(capped.holding, 0);
  assert.match(updateWaitText(capped.items[0]!, false).why, /No longer holds/);
});

test("resume note: written only while the lead works", () => {
  assert.equal(leadResumeNoteOf(undefined, T, "update"), undefined);
  assert.equal(leadResumeNoteOf(T - 30 * MIN, T, "update"), undefined);
  assert.deepEqual(leadResumeNoteOf(T - MIN, T, "update", "0.6.640"), { at: T, reason: "update", lastSeen: T - MIN, version: "0.6.640" });
});

test("resume step: waits for the lead to come back, then starts it again; alive and expired notes", () => {
  const note = { at: T, reason: "update", lastSeen: T - MIN };
  const start = T + 2 * MIN;
  assert.equal(leadResumeStep(undefined, start, start), "none");
  assert.equal(leadResumeStep(note, start, start + MIN), "wait");
  assert.equal(leadResumeStep(note, start, start + 3 * MIN, start + 2 * MIN), "alive");
  assert.equal(leadResumeStep(note, start, start + LEAD_SESSION.graceMs), "resume");
  // A life sign from before the restart is not the lead coming back.
  assert.equal(leadResumeStep(note, start, start + LEAD_SESSION.graceMs, T - MIN), "resume");
  assert.equal(leadResumeStep(note, T + LEAD_SESSION.noteMaxAgeMs, T + LEAD_SESSION.noteMaxAgeMs), "expired");
});

test("resume prompt and message: name the update and where the plan is", () => {
  const note = { at: T, reason: "update", lastSeen: T - MIN, version: "0.6.640" };
  const p = leadResumePrompt(note);
  assert.match(p, /update \(0\.6\.640\) installed/);
  assert.match(p, /kesher_lead_inbox/);
  assert.match(p, /docs\/WORK_LIST\.md/);
  assert.match(leadResumeMessage(note, "alive"), /carry on/);
  assert.match(leadResumeMessage(note, "resume"), /started a new lead session/);
  assert.match(leadResumeMessage({ ...note, reason: "restart" }, "alive"), /a restart \(restart\)/);
});
