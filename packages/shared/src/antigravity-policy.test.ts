import assert from "node:assert/strict";
import test from "node:test";
import { antigravityPolicy, isAttendedTrigger } from "./antigravity-policy.js";

test("a user trigger is attended and allowed", () => {
  assert.equal(isAttendedTrigger("user"), true);
  assert.equal(antigravityPolicy({ trigger: "user" }).allow, true);
});

test("unattended triggers are refused and routed to API or local", () => {
  for (const trigger of ["queue", "loop", "standing", "failover"] as const) {
    const v = antigravityPolicy({ trigger });
    assert.equal(v.allow, false);
    assert.equal(v.routeTo, "opencode");
  }
  assert.equal(antigravityPolicy({ trigger: "loop", smallLowRisk: true }).routeTo, "local");
});

test("allowUnattended opens the gate", () => {
  assert.equal(antigravityPolicy({ trigger: "queue" }, { allowUnattended: true }).allow, true);
});
