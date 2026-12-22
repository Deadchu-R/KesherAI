import { test } from "node:test";
import assert from "node:assert/strict";
import type { AgentEvent } from "@kesher/shared";
import { turnEnd } from "./task-run-steps.js";

const events = (...list: Array<{ type: string; text?: string }>): AgentEvent[] => list as unknown as AgentEvent[];
const stop = { type: "note", text: "Stopped after 60 steps. Send a message to let it continue." };

test("a task run that stopped at the step cap is told apart from a finished one", () => {
  const said = { type: "assistant", text: "Reading the boards." };
  assert.equal(turnEnd(events({ type: "user" }, said, stop)), "step-cap");
  assert.equal(turnEnd(events({ type: "user" }, said)), "ended");
  // After "continue" the old stop note belongs to the turn before.
  assert.equal(turnEnd(events({ type: "user" }, said, stop, { type: "user" })), "starting");
});
