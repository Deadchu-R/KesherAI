import { test } from "node:test";
import assert from "node:assert/strict";
import { approvalRiskFields } from "./inbox.js";

const base = { type: "approval_request" as const, requestId: "req-12345678", at: "2026-01-01T00:00:00.000Z", preview: "", reason: "needs approval" };

test("approvalRiskFields: a plain command may be approved from the phone", () => {
  const f = approvalRiskFields({ ...base, name: "run_command", input: { command: "ls" } } as never);
  assert.equal(f.phoneYes, true);
  assert.notEqual(f.risk, "HIGH");
});

test("approvalRiskFields: a browser or computer step is HIGH and deny-only", () => {
  const f = approvalRiskFields({ ...base, name: "browser_click", control: { why: ["x"] } } as never);
  assert.equal(f.risk, "HIGH");
  assert.equal(f.phoneYes, false);
});

test("approvalRiskFields: a step that is not a command or file change is MEDIUM and may be approved", () => {
  const f = approvalRiskFields({ ...base, name: "web_fetch", input: {} } as never);
  assert.equal(f.risk, "MEDIUM");
  assert.equal(f.phoneYes, true);
});
