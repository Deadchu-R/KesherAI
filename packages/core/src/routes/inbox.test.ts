import { test } from "node:test";
import assert from "node:assert/strict";
import type { AgentEvent } from "@kesher/shared";
import { phoneRefusedStep } from "./inbox.js";

type Step = Extract<AgentEvent, { type: "approval_request" }>;
const step = (name: string, input: Record<string, unknown>, extra: Record<string, unknown> = {}) =>
  ({ type: "approval_request", requestId: "req-12345678", name, input, preview: "", reason: "", at: "2026-01-01T00:00:00Z", ...extra }) as unknown as Step;

test("phoneRefusedStep: a plain file change may be answered from the phone", () => {
  assert.equal(phoneRefusedStep(step("write_file", { path: "notes.txt" })), false);
  assert.equal(phoneRefusedStep(undefined), false);
});

test("phoneRefusedStep: a dangerous command and screen control are refused", () => {
  assert.equal(phoneRefusedStep(step("run_command", { command: "rm -rf /" })), true);
  assert.equal(phoneRefusedStep(step("computer_click", {}, { control: { why: ["x"] } })), true);
});
