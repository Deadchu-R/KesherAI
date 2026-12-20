import { test } from "node:test";
import assert from "node:assert/strict";
import { BackgroundQueue, previewCard, supportsBackgroundDisplay } from "./background-display.js";

const safe = { flagSecure: false, passwordField: false, apiLevel: 34 };

test("needs Android 14", () => {
  assert.equal(supportsBackgroundDisplay(33), false);
  assert.equal(supportsBackgroundDisplay(34), true);
});

test("same-app tasks queue and the next starts on finish", () => {
  const q = new BackgroundQueue();
  assert.equal(q.add("a", "com.x", "one").state, "running");
  assert.equal(q.add("b", "com.x", "two").state, "queued");
  assert.equal(q.add("c", "com.y", "other").state, "running");
  assert.equal(q.finish("a", true)?.id, "b");
});

test("pauses on a password or secure screen and resumes after", () => {
  const q = new BackgroundQueue();
  const t = q.add("a", "com.x", "login");
  assert.equal(q.report("a", { ...safe, passwordField: true })?.pauseReason, "password");
  assert.equal(previewCard(t, { ...safe, passwordField: true }).needsHandover, true);
  assert.equal(previewCard(t, safe).showFrame, false);
  assert.equal(q.report("a", safe)?.state, "running");
  assert.equal(q.report("a", { ...safe, flagSecure: true })?.pauseReason, "flag-secure");
});
