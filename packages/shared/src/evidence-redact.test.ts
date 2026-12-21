import { test } from "node:test";
import assert from "node:assert/strict";
import { redactEvidence, EVIDENCE_MASK } from "./evidence-redact.js";

test("evidence: bearer, authorization, cookies and kd_/kw_ keys are masked", () => {
  const s = redactEvidence("Authorization: Bearer abcdef1234567890\nCookie: sid=abc; theme=dark\nkey kd_abcdef123456 and kw_Zz9Yy8Xx7W");
  assert.ok(!/abcdef1234567890|sid=abc|kd_abcdef|kw_Zz9/.test(s));
  assert.ok(s.includes(EVIDENCE_MASK));
});

test("evidence: emails and phone numbers are masked, plain text is untouched", () => {
  const s = redactEvidence("mail someone@corp.io or call 050-123-4567");
  assert.ok(!s.includes("someone@corp.io") && !s.includes("123-4567"));
  assert.equal(redactEvidence("status 200 ok"), "status 200 ok");
});
