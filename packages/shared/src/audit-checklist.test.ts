import { test } from "node:test";
import assert from "node:assert/strict";
import { AUDIT_POINTS, mapFilesToPoints, pickAuditRange, releaseNumber, renderAuditChecklist } from "./audit-checklist.js";

test("releaseNumber reads 0.6.NN subjects only", () => {
  assert.equal(releaseNumber("0.6.639: thing"), 639);
  assert.equal(releaseNumber("inbox: mark all read"), undefined);
});

test("pickAuditRange takes the newest release and the one 5 back", () => {
  const commits = [
    { sha: "e", subject: "fix x" },
    { sha: "d", subject: "0.6.639: a" },
    { sha: "c2", subject: "0.6.635: b" },
    { sha: "c1", subject: "0.6.635: b first" },
    { sha: "b", subject: "0.6.634: c" },
  ];
  assert.deepEqual(pickAuditRange(commits), { version: "0.6.639", from: "b" });
  assert.deepEqual(pickAuditRange(commits, 4), { version: "0.6.639", from: "c2" });
  assert.equal(pickAuditRange([{ sha: "x", subject: "nope" }]), undefined);
});

test("mapFilesToPoints routes files and skips tests", () => {
  const m = mapFilesToPoints(["packages/core/src/routes/auth.ts", "apps/web/src/Chat.tsx", "packages/core/src/routes/auth.test.ts", "plugins/x/hook.ts"]);
  assert.deepEqual(m.security, ["packages/core/src/routes/auth.ts"]);
  assert.ok(m.phone?.includes("apps/web/src/Chat.tsx") && m.rtl?.includes("apps/web/src/Chat.tsx"));
  assert.ok(m.sandbox?.includes("plugins/x/hook.ts"));
  assert.equal(Object.keys(m).length, AUDIT_POINTS.length);
});

test("renderAuditChecklist has 6 sections with checkboxes", () => {
  const md = renderAuditChecklist("0.6.639", "abcdef1234", ["packages/core/src/routes/auth.ts"], "2026-12-14");
  assert.equal(md.match(/^## \d\./gm)?.length, 6);
  assert.ok(md.includes("- [ ] ") && md.includes("`packages/core/src/routes/auth.ts`") && md.includes("abcdef123.."));
});
