import { test } from "node:test";
import assert from "node:assert/strict";
import { classifyFailure, classifyStepError, summarizeFailures, type FailureInput } from "./task-failure.js";
import { stepNote } from "./task-steps.js";

const c = (i: Partial<FailureInput> & { status: FailureInput["status"] }) => classifyFailure(i, 1);

test("a done run is not a failure", () => {
  assert.equal(c({ status: "done" }), undefined);
});

test("every write refused by the path guard: ours, path-not-allowed, with the path as detail", () => {
  const refusal = "Refused: this task may not change tools/design/scenarios/a.json. It may change only files under: apps/**, docs/** (never: .github/**). Do the work inside those paths.";
  const step = stepNote("write_file", { path: "tools/design/scenarios/a.json" }, 1, refusal);
  assert.equal(step.reason, "path not allowed: tools/design/scenarios/a.json");
  assert.deepEqual(step.fail, { side: "ours", code: "path-not-allowed" });
  const f = c({ status: "failed", note: "The agent ended with end_turn", stepLog: [step, step] })!;
  assert.equal(f.side, "ours");
  assert.equal(f.code, "path-not-allowed");
  assert.equal(f.detail, "tools/design/scenarios/a.json");
  assert.ok(f.hint.he && f.hint.en);
});

test("a step reason hides absolute paths and keeps short text", () => {
  const s = classifyStepError("Refused: reading C:\\Users\\someone\\secret.txt is not allowed");
  assert.ok(!s.reason.includes("someone"));
  assert.equal(s.fail.code, "guard-refused");
});

test("privacy scan: ours, with the rule's name and never the matched text", () => {
  const f = c({ status: "failed", note: "Not sent to GhostCLI: the task's text looks sensitive (the privacy scan found something) [rule: scan:email address]." })!;
  assert.deepEqual([f.side, f.code, f.detail], ["ours", "privacy-scan", "scan:email address"]);
  assert.equal(c({ status: "failed", note: "Not sent to GhostCLI: the task's text looks sensitive." })!.code, "privacy-scan");
});

test("GhostCLI: provider error, then done with nothing pushed is no-output", () => {
  const p = c({ status: "failed", runBy: "ghostcli", note: "Stopped with an error: The model provider returned an error" })!;
  assert.deepEqual([p.side, p.code], ["provider", "provider-error"]);
  const n = c({ status: "failed", runBy: "ghostcli", note: "Done after 2 min", pushed: false, files: [] })!;
  assert.deepEqual([n.side, n.code], ["model", "no-output"]);
  assert.equal(c({ status: "failed", note: "Done after 2 min", pushed: true, files: [{}] })!.code, "unknown");
});

test("stale state, a user's stop, a skip", () => {
  assert.equal(c({ status: "failed", note: "The task's process was gone (stale state), so it was marked ended after your stop." })!.code, "stale-state");
  assert.deepEqual([c({ status: "partial", note: "Stopped by you." })!.side, c({ status: "partial", note: "Stopped by you." })!.code], ["user", "stopped-by-user"]);
  assert.equal(c({ status: "skipped", note: "Skipped by you." })!.code, "stopped-by-user");
});

test("rate limit, quota, auth, timeout, network, stall", () => {
  assert.equal(c({ status: "failed", note: "HTTP 429 too many requests", http: 429 })!.code, "rate-limit");
  assert.equal(c({ status: "failed", note: "x", http: 429 })!.detail, "HTTP 429");
  assert.equal(c({ status: "deferred-quota", note: "OpenCode Go limit reached" })!.code, "quota");
  const a = c({ status: "failed", note: "401 Unauthorized", http: 401 })!;
  assert.deepEqual([a.side, a.code, a.detail], ["provider", "auth", "HTTP 401"]);
  assert.deepEqual([c({ status: "failed", note: "Codex's sign-in failed (401 Unauthorized); sign in again: run codex login and sign in with ChatGPT." })!.side, c({ status: "failed", note: "Codex's sign-in failed (x); sign in again: run codex login." })!.code], ["user", "auth"]);
  assert.deepEqual([c({ status: "failed", note: "GhostCLI has no model to offer now (check its key in Settings > Connections)." })!.side], ["user"]);
  assert.equal(c({ status: "partial", note: "Stopped at the 45-minute safety limit." })!.code, "timeout");
  assert.equal(c({ status: "failed", note: "fetch failed: ECONNRESET" })!.code, "network");
  assert.equal(c({ status: "partial", note: "Stopped: no progress for 10 minutes." })!.code, "stalled");
  assert.equal(c({ status: "partial", note: "Stopped at the request budget (80)." })!.code, "step-budget");
});

test("failed checks: tests, build, paths", () => {
  assert.equal(c({ status: "failed", note: "A check failed.", checks: [{ name: "tests", ok: false, note: "3 failed" }] })!.code, "tests-failed");
  assert.equal(c({ status: "failed", note: "A check failed.", checks: [{ name: "typecheck", ok: false, note: "2 errors" }] })!.code, "build-failed");
  assert.equal(c({ status: "failed", note: "A check failed.", checks: [{ name: "paths", ok: false, note: "outside the allowed paths: x" }] })!.code, "path-not-allowed");
});

test("nothing recognised is unknown; the summary counts by side, code and executor", () => {
  const u = c({ status: "failed", note: "boom", files: [{}] })!;
  assert.deepEqual([u.side, u.code], ["unknown", "unknown"]);
  const now = 100 * 86_400_000;
  const mk = (id: string, runBy: string, f: ReturnType<typeof classifyFailure>, at: number) => ({ id, title: id, runBy, ...(f ? { failure: { ...f, at } } : {}) });
  const quota = classifyFailure({ status: "deferred-quota" }, 0);
  const priv = classifyFailure({ status: "failed", note: "Not sent to GhostCLI: looks sensitive" }, 0);
  const s7 = summarizeFailures([mk("a", "ghostcli", priv, now - 1000), mk("b", "ghostcli", priv, now - 2000), mk("c", "opencode", quota, now - 3 * 86_400_000), mk("old", "gemini", quota, now - 20 * 86_400_000), mk("ok", "gemini", undefined, now)], 7, now);
  assert.equal(s7.total, 3);
  assert.deepEqual([s7.bySide.ours, s7.bySide.provider], [2, 1]);
  assert.deepEqual(s7.top.map((x) => [x.code, x.count, x.example.id]), [["privacy-scan", 2, "a"], ["quota", 1, "c"]]);
  assert.deepEqual(s7.byExecutor.map((x) => [x.executor, x.total, x.topCode]), [["ghostcli", 2, "privacy-scan"], ["opencode", 1, "quota"]]);
  assert.equal(summarizeFailures([mk("old", "gemini", quota, now - 20 * 86_400_000)], 30, now).total, 1);
});

test("classifyFailure: a cut answer put off for a retry is the provider's server, not a quota (11.12)", () => {
  const f = classifyFailure({ status: "deferred-quota", runBy: "ghostcli", note: "GhostCLI's server did not complete the request (GhostCLI server unavailable); the work so far is kept." }, 1);
  assert.equal(f?.code, "provider-error");
  assert.equal(classifyFailure({ status: "deferred-quota", runBy: "ghostcli", note: "GhostCLI limit reached until 2026-12-11T14:00:00.000Z." }, 1)?.code, "quota");
});
