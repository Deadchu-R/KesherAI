import { test } from "node:test";
import assert from "node:assert/strict";
import { sevenQuestionGate, verifyFinding, type Finding } from "./finding-verify.js";

const scope = { hosts: ["localhost"], ports: [8080] };
const base: Finding = {
  id: "f1",
  title: "Open task list",
  url: "http://localhost:8080/api/tasks",
  checks: [{ label: "GET without key", url: "http://localhost:8080/api/tasks", observed: "HTTP 200 [{\"id\":1}]", expect: "200" }],
  facts: { attackerReachable: true, needsAuth: false, realDataExposed: true, exposure: "loopback", alreadyMitigated: false },
};

test("verify: CONFIRMED, FAILED and PLAUSIBLE", () => {
  assert.equal(verifyFinding(base, scope).verdict, "CONFIRMED");
  const failed = { ...base, checks: [{ ...base.checks[0]!, observed: "HTTP 401" }] };
  assert.equal(verifyFinding(failed, scope).verdict, "FAILED");
  assert.equal(verifyFinding({ ...base, checks: [] }, scope).verdict, "PLAUSIBLE");
  const mixed = { ...base, checks: [base.checks[0]!, failed.checks[0]!] };
  assert.equal(verifyFinding(mixed, scope).verdict, "PLAUSIBLE");
});

test("verify: out-of-scope checks are skipped and never read; absent-expectations work", () => {
  const r = verifyFinding({ ...base, checks: [{ ...base.checks[0]!, url: "http://evil.test/x" }] }, scope);
  assert.equal(r.verdict, "PLAUSIBLE");
  assert.equal(r.checks[0]!.result, "skipped");
  assert.equal(r.checks[0]!.excerpt, "");
  const hdr = { label: "no CSP", observed: "content-type: text/html", expect: "content-security-policy", expectAbsent: true };
  assert.equal(verifyFinding({ ...base, checks: [hdr] }, scope).verdict, "CONFIRMED");
});

test("verify: excerpts are redacted and cut", () => {
  const c = { label: "x", observed: "Authorization: Bearer abcdef1234567890 " + "a".repeat(400), expect: "authorization" };
  const r = verifyFinding({ ...base, checks: [c] }, scope);
  assert.doesNotMatch(r.checks[0]!.excerpt, /abcdef1234567890/);
  assert.ok(r.checks[0]!.excerpt.length <= 200);
});

test("gate: seven answers and the action", () => {
  const g = sevenQuestionGate(base, scope);
  assert.equal(Object.keys(g.answers).length, 7);
  assert.equal(g.answers["remote-exploitable"], "no");
  assert.equal(g.answers["reproduced-read-only"], "yes");
  assert.equal(g.action, "fix-now");
  assert.equal(sevenQuestionGate({ ...base, url: "http://evil.test/" }, scope).action, "drop");
  assert.equal(sevenQuestionGate({ ...base, facts: undefined }, scope).action, "review");
  assert.equal(sevenQuestionGate({ ...base, facts: undefined }, scope).unknown, 5);
});
