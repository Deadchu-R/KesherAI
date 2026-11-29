import { test } from "node:test";
import assert from "node:assert/strict";
import { runNoteAllowed } from "./run-notify.js";

test("run notifications: failed and approval tell by default, done only when turned on, other notes always", () => {
  assert.equal(runNoteAllowed("run-done", {}), false);
  assert.equal(runNoteAllowed("run-done", { runDone: true }), true);
  assert.equal(runNoteAllowed("run-failed", {}), true);
  assert.equal(runNoteAllowed("run-failed", { runFailed: false }), false);
  assert.equal(runNoteAllowed("run-approval", {}), true);
  assert.equal(runNoteAllowed("run-approval", { runApproval: false }), false);
  assert.equal(runNoteAllowed(undefined, { runDone: false, runFailed: false, runApproval: false }), true);
});
