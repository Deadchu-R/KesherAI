/** Golden fixtures of the run-end decisions (K105) for kesher-core's tests/task_outcome.rs. Made-up data only. */
import * as R from "../../../packages/core/src/inbox-runner.js";
import { classifyFailure, classifyStepError } from "../../../packages/shared/src/task-failure.js";
import * as H from "../../../packages/shared/src/task-handoff.js";
import { activeDecision, reviewActions } from "../../../packages/shared/src/task-review.js";
import { writeGolden } from "../golden.mjs";

const cases: unknown[] = [];
const add = (fn: string, input: unknown, out: unknown) => cases.push({ fn, in: input, out: out ?? null });

const notes = [
  "", "Stopped by you.", "  skipped by you", "Held for you: needs npm", "The queue was cleared when KesherAI restarted", "stopped, but it is still marked running",
  "Not sent to GhostCLI [rule: scan:email address]", "looks sensitive", "edit outside the allowed paths", "privacy guard", "declined", "no API key", "check its key", "HTTP 401", "Unauthorized", "not logged in",
  "The server did not complete the request", "quota exceeded", "usage limit", "out of credits", "429 Too Many Requests", "rate-limit", "cooling down", "timed out after the safety limit", "ETIMEDOUT", "ECONNRESET", "fetch failed",
  "model provider error", "got 502 bad gateway", "status 503", "overloaded", "request budget spent", "no progress", "the model is stuck", "tests failed", "1 failing test", "build failed", "3 type errors",
  "Done after 2 min", "something odd", "error 4290", "v1.500", "שגיאה",
];
const input = (o: object) => ({ status: "failed", note: "", steps: [], checks: [], files: 0, pushed: false, ...o });
const failure = (i: ReturnType<typeof input> & { http?: number }) => {
  const f = classifyFailure({ status: i.status as never, note: i.note, stepLog: i.steps.map((s: { code?: string; reason?: string }) => ({ ...(s.code ? { fail: { code: s.code } } : {}), reason: s.reason })) as never, checks: i.checks as never, files: Array.from({ length: i.files }), pushed: i.pushed, ...(i.http ? { http: i.http } : {}) }, 1);
  add("classifyFailure", i, f ? { side: f.side, code: f.code, detail: f.detail ?? null } : null);
};
for (const status of ["failed", "done", "skipped"]) for (const note of notes) failure(input({ status, note }));
for (const note of notes) failure(input({ status: "partial", note, files: 1, pushed: true }));
for (const http of [401, 403, 429, 500, 200]) failure(input({ note: "x", http }));
failure(input({ status: "declined" }));
failure(input({ status: "deferred-quota" }));
failure(input({ steps: [{ code: "other", reason: "a" }, { code: "path-not-allowed", reason: "Path not allowed:  tools/x.json" }] }));
failure(input({ steps: [{ code: "path-not-allowed" }] }));
for (const name of ["unit tests", "Typecheck", "type-check", "lint", "paths", "other"]) failure(input({ files: 2, checks: [{ name: "ok", ok: true }, { name, ok: false }] }));

for (const error of [
  "Refused: this task may not change docs/a.md. It may change only files under: src/**.", "Refused: this task may not change C:\\Users\\bob\\x.ts.  It may change only files under: a.", "Refused: no", "not allowed here: /home/bob/x (see ~/y)", "HTTP 429 from /etc/hosts", "model provider 500", "boom at d:/a/b.ts and /usrx/y and =/tmp/z", "a\n\n  b " + "c".repeat(200), "",
]) {
  const r = classifyStepError(error);
  add("classifyStepError", { error }, [r.reason, r.fail.side, r.fail.code]);
}

const msgs = ["", "retry in 1h35m", "Try again in 20 minutes", "resets 3 H", "available after 120m", "retry later", "quota; resetting 5m", "retry " + "x".repeat(45) + " 5m", "retry in 1234h", "rate limit", "buy more credits", "upgrade your plan", "concurrent limit", "too many requests at once", "muitas solicitações", "503 Service Unavailable", "upstream_error 502", "522: Retry shortly", "<!DOCTYPE html><html><body>x</body></html>", "<div><script>a()</script><h1>Oops&nbsp;&amp; no</h1></div>", "<title >t</title><style>p{}</style> done", "plain " + "y".repeat(400), "ECONNRESET", "did not complete the request 504", "GhostCLI said 500", "nothing"];
for (const msg of msgs) {
  add("quotaUntil", { msg, now: 1000 }, R.quotaUntil(msg, 1000));
  add("errorFlags", { msg }, [R.isQuotaError(msg), R.isConcurrencyError(msg), R.isProviderTransientError(msg), R.retryable(msg), R.searchRetryDue(msg, undefined)]);
  add("cleanProviderError", { msg, max: 300 }, R.cleanProviderError(msg));
  add("ghostcliErrorClass", { msg }, R.ghostcliErrorClass(msg, false));
}
for (const msg of ["Held for you", "  Stopped by you", "sign in again", "a security rule", "Web search returned nothing."]) add("errorFlags", { msg }, [R.isQuotaError(msg), R.isConcurrencyError(msg), R.isProviderTransientError(msg), R.retryable(msg), R.searchRetryDue(msg, undefined)]);
for (const parallel of [undefined, 0, 1, 2.5, 9]) for (const serialUntil of [0, 100]) add("ghostcliLanes", { parallel, serialUntil, now: 50 }, R.ghostcliLanes(parallel, serialUntil, 50));
for (const n of [0, 1, 2, 3, 6, 40]) add("numbers", { n }, [R.ghostcliBusyWait(n), R.searchBackoffMs(n)]);
for (const size of ["S", "M", "L", undefined]) add("requestBudget", { size, base: 81 }, R.requestBudget(size ? { size } : {}, 81));
for (const path of ["a.ts", "x/y.log", "out.txt", "a/build-out.txt", "notes.txt", "a/notes.txt", "README.txt", "prev_x.test.ts", "x.bak.ts", "x_copy", "x.old", "!hk.has(k)).sort()", "src/copy-button.tsx", "src/x-orig.spec.ts", "output.txt", "dir/"]) add("isScratchFile", { path }, R.isScratchFile(path));
for (const kind of ["code", "research", undefined]) for (const runBy of ["claude", "opus", "ghostcli"]) for (const onlyThis of [true, false]) for (const code of [undefined, 429, 409]) add("claudeHandoffTarget", { kind, runBy, onlyThis, code }, R.claudeHandoffTarget({ ...(kind ? { kind } : {}), runBy, onlyThis } as never, code ? { code } : undefined));
for (const status of ["partial", "failed", "done"]) for (const files of [0, 2]) for (const summary of ["", "s".repeat(80)]) for (const blocked of [false, true]) add("handoffWorth", { status, files, pushed: true, summary, blocked }, H.handoffWorth({ status: status as never, files, pushed: true, summary, blocked }));
for (const size of ["S", "M", "L"] as const) for (const done of [0, 3]) add("leftoverSize", { size, done }, H.leftoverSize(size, done));
const step = (by: string, status = "failed") => ({ by, status });
for (const chain of [[], [step("claude", "partial")], [step("claude"), step("claude")], [step("ghostcli"), step("claude", "partial")], [step("ghostcli"), step("claude", "done"), step("claude")], [step("local"), step("ghostcli"), step("local")]]) {
  add("chain", { chain }, [H.stopsInRow(chain as never, "claude"), H.stoppedExecutors(chain as never), H.claudeKeeps({ runBy: "claude", status: "partial" }, chain as never)]);
}
for (const status of ["done", "partial", "failed"]) for (const branch of [true, false]) for (const pushed of [true, false]) for (const review of [undefined, { decision: "approved", at: 5 }, { decision: "changes", at: 50 }, { decision: "rejected", at: 50 }]) for (const endedAt of [undefined, 10]) {
  const t = { status, ...(branch ? { branch: "b" } : {}), pushed, ...(review ? { ownerReview: { ...review, by: "o" } } : {}), ...(endedAt ? { endedAt } : {}) };
  add("review", { status, branch, pushed, decision: review?.decision, at: review?.at, endedAt }, [activeDecision(t as never)?.decision ?? null, reviewActions(t as never)]);
}
writeGolden("task-outcome", cases);
