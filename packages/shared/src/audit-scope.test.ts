import { test } from "node:test";
import assert from "node:assert/strict";
import { assertAuditScope, checkAuditScope, redactEvidence } from "./audit-scope.js";

test("deny by default, allow local and allowlisted", () => {
  assert.equal(checkAuditScope("https://example.com/x").allowed, false);
  assert.equal(checkAuditScope("").allowed, false);
  assert.equal(checkAuditScope("http://localhost:3000").allowed, true);
  assert.equal(checkAuditScope("192.168.1.5:80").allowed, true);
  assert.equal(checkAuditScope("172.32.0.1").allowed, false);
  assert.equal(checkAuditScope("http://a.example.com", ["*.example.com"]).allowed, true);
  assert.equal(checkAuditScope("http://example.com", ["*.example.com"]).allowed, false);
  assert.equal(checkAuditScope("http://example.com", ["example.com"]).allowed, true);
  assert.throws(() => assertAuditScope("http://evil.test"));
});

test("evidence redaction hides cookies and tokens", () => {
  const jwt = "eyJhbGciOiJIUzI1" + "." + "eyJzdWIiOiIxMjM0NTY3" + "." + "abc123def";
  const log = `GET /a?token=abcd1234 HTTP/1.1\nCookie: sid=SECRETVALUE; a=b\nAuthorization: Bearer abcdefghijkl\nbody ${jwt}`;
  const out = redactEvidence(log);
  for (const s of ["abcd1234", "SECRETVALUE", "abcdefghijkl", jwt]) assert.equal(out.includes(s), false);
  assert.match(out, /Cookie: \[hidden\]/);
});
