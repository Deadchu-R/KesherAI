import assert from "node:assert/strict";
import { test } from "node:test";
import { HIDDEN_POLL_MS, pollDelay } from "./poll.js";

test("a visible tab keeps its pace, a hidden one polls every 10 s at most", () => {
  assert.equal(pollDelay(3000, false), 3000);
  assert.equal(pollDelay(3000, true), HIDDEN_POLL_MS);
  assert.equal(pollDelay(15_000, true), 15_000);
});
