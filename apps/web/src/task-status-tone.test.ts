import { test } from "node:test";
import assert from "node:assert/strict";
import { researchTone, statusTone } from "./task-status-tone.js";

test("statusTone: done and running are good, failures bad, waiting muted", () => {
  assert.equal(statusTone("done"), "good");
  assert.equal(statusTone("running"), "good");
  assert.equal(statusTone("failed"), "bad");
  assert.equal(statusTone("needs-approval"), "warn");
  assert.equal(statusTone("waiting"), "muted");
  assert.equal(statusTone("something-new"), "muted");
});

test("researchTone follows the prompt's state", () => {
  assert.equal(researchTone("done"), "good");
  assert.equal(researchTone("scheduled"), "warn");
  assert.equal(researchTone("not-sent"), "muted");
});
