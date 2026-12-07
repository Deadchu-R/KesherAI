import { test } from "node:test";
import assert from "node:assert/strict";
import { checkAudit, checkSecurityWiring, parseAuditIgnore } from "./audit-check.js";

const advisories = {
  "1": { id: 1, github_advisory_id: "GHSA-aaaa", cves: ["CVE-2026-1"], severity: "high", module_name: "foo", title: "bad" },
  "2": { id: 2, github_advisory_id: "GHSA-bbbb", severity: "moderate", module_name: "bar" },
  "3": { id: 3, github_advisory_id: "GHSA-cccc", severity: "critical", module_name: "baz" },
};

test("audit: only high and critical block", () => {
  const r = checkAudit({ advisories }, [], "2026-12-07");
  assert.equal(r.findings.length, 2);
  assert.ok(!r.findings.some((f) => f.message.includes("bar")));
});

test("audit: an ignore entry (by GHSA or CVE id) covers it until it expires", () => {
  const ign = [{ id: "ghsa-aaaa", reason: "dev-only path, no exposure", expires: "2027-01-01" }, { id: "GHSA-cccc", reason: "waiting on upstream fix", expires: "2026-12-01" }];
  const r = checkAudit({ advisories }, ign, "2026-12-07");
  assert.equal(r.findings.length, 1);
  assert.match(r.findings[0].message, /baz/);
  assert.ok(r.notes.some((n) => n.includes("foo") && n.includes("dev-only")));
  assert.ok(r.notes.some((n) => n.includes("expired")));
  assert.equal(checkAudit({ advisories }, [{ id: "CVE-2026-1", reason: "accepted for now ok", expires: "2027-01-01" }], "2026-12-07").findings.length, 1);
});

test("audit: an unreachable registry is a note, not a failure", () => {
  const r = checkAudit({ error: { code: "ENOTFOUND" } }, [], "2026-12-07");
  assert.deepEqual(r.findings, []);
  assert.match(r.notes[0], /skipped.*ENOTFOUND/);
  assert.deepEqual(checkAudit(undefined, [], "2026-12-07").findings, []);
});

test("audit ignore file: every entry needs an id, a reason and a date", () => {
  assert.deepEqual(parseAuditIgnore({ ignore: [] }), { entries: [], findings: [] });
  assert.deepEqual(parseAuditIgnore(undefined).entries, []);
  const p = parseAuditIgnore({ ignore: [{ id: "GHSA-x", reason: "a real reason here", expires: "2027-02-01" }, { id: "GHSA-y", reason: "", expires: "2027-02-01" }, { id: "GHSA-z", reason: "long enough reason", expires: "soon" }] });
  assert.equal(p.entries.length, 1);
  assert.equal(p.findings.length, 2);
});

test("security wiring: ci.yml must run the audit gate and gitleaks with full history", () => {
  const good = "fetch-depth: 0\n- run: pnpm audit:check\n- uses: gitleaks/gitleaks-action@v2";
  assert.deepEqual(checkSecurityWiring(good), []);
  assert.equal(checkSecurityWiring("- run: pnpm test").length, 3);
});
