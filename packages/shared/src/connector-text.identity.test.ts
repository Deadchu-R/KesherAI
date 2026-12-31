/** Builds the connector-text cases by calling the TypeScript; the Rust port must give the same (made-up data only). */
import { test } from "node:test";
import assert from "node:assert/strict";
import * as t from "./connector-text.js";
import { readGolden, writeGolden } from "../../../tools/identity/golden.mjs";

process.env.TZ = "UTC";

const AT = Date.parse("2026-12-20T10:00:00Z");
const rows = [
  { taskId: "t1", title: "Fix the map", state: "running", executor: "claude", queuePos: 2, steps: 3, estSteps: 9, estMinutes: 75, etaAt: AT, kind: "code", attention: "needs-you", attentionReason: "approval", overlaps: ["t2", "t3"], updatedAt: AT },
  { taskId: "t2", title: "מחקר על מפות", state: "failed", executor: "auto", steps: 1, estMinutes: 60, model: "example", updatedAt: AT - 5000 },
  { taskId: "t3", title: "", state: "done", executor: "local", queuePos: 0, steps: 0, estMinutes: 0, attention: "idle", overlaps: [] },
  { taskId: "t4", title: "Part", state: "partial", executor: "codex", estMinutes: 130 },
  { taskId: "t5", title: "Queued", state: "queued", executor: "gemini" },
];
const review = { totalFiles: 2, added: 5, removed: 1, files: [{ path: "a.ts", status: "M", added: 5, removed: 1, binary: false }, { path: "b.png", status: "A", added: 0, removed: 0, binary: true }], diff: "+x", decision: "approved" };
const detail = { ...rows[0], branch: "wip/x", tokens: 1200, lineReason: "waits for t2", result: "עובד", cause: "c", review, stepLog: [{ tool: "read_file", target: "a.ts", at: AT - 10000 }, { tool: "run", error: true, reason: "exit 1", at: AT }, { tool: "note" }, { tool: "x", error: true }] };
const bare = { taskId: "b1", title: "Bare", state: "queued", executor: "auto", stepLog: [] };
const stopped = { ...bare, result: "", cause: "stopped", review: { totalFiles: 0, added: 0, removed: 0, files: [] } };
const answers = [{ task: detail, at: AT + 1000 }, { task: bare, at: AT }, { task: stopped, at: AT }];
const sinces: unknown[] = [undefined, null, "", "2026-12-20T09:59:59Z", "2026-12-20", "2026-12-20T10:00:00", AT, AT + 100000, String(AT - 20000), " 123456789 ", "12345678", "not a time", -1, true, {}, ["x"], "א".repeat(60)];
const fieldSets: unknown[] = [undefined, null, [], ["id", "title", "id"], ["state", "queue", "steps", "attention", "updatedAt", "kind", "model", "executor"], ["branch", "result", "latest_steps", "changes"], ["nope"], ["id", 3, null, "bad"], "id", 7];
const quotas = [
  { name: "Claude", state: "out", until: AT, tokensToday: 100, cacheReadToday: 5, week: { tokens: 1000, cacheRead: 20 }, sources: [{ label: "Code", kind: "cli", share: 0.615 }, { label: "Chat", kind: "app", share: 0.385 }], bars: [{ label: "5h", left: 0.425, resetAt: AT }, { label: "week", used: 3, limit: 10, outAt: AT, resetAt: AT + 60000 }, { label: "x", used: 4, outAt: AT }, { label: "y" }, { label: "z", left: 0, outAt: AT + 1, resetAt: AT }], batchTokens: 5000, batchSavedUsd: 0.125 },
  { name: "GhostCLI", state: "ok", bars: [], todayByTask: { tasks: 7, done: 4, failed: 1, server: 1, limited: 0, stopped: 1, successPct: 80 }, today: { runs: 12 }, batchSavedUsd: 1.005 },
  { name: "Other", state: "ok", bars: [], todayByTask: { tasks: 3, done: 1, failed: 0, server: 2, limited: 0, stopped: 0 }, batchTokens: 0, week: { tokens: 0, cacheRead: 0 } },
];
const agents = [{ kind: "claude", state: "working", label: "main", task: { taskId: "t1", title: "Fix", now: { tool: "edit", target: "a.ts" } } }, { kind: "codex", state: "idle" }, { kind: "local", state: "working", task: { taskId: "t2", title: "מפה", now: { tool: "run" } } }, { kind: "x", state: "idle", task: { taskId: "t3", title: "T" } }];
const approvals = [{ requestId: "r1", conversationId: "c1", tool: "run", who: "Claude", reason: "network", preview: "curl example", editField: "command" }, { requestId: "r2", conversationId: "c2", tool: "write", reason: "מסוכן", preview: "p", locked: true, editField: "x" }, { requestId: "r3", conversationId: "c3", tool: "t", reason: "r", preview: "" }];
const jobs = [{ jobId: "j1", kind: "image", state: "done", title: "A cat", outputs: 2, firstFile: "cat.png" }, { jobId: "j2", kind: "video", state: "failed", title: "", outputs: 1, error: "no memory", canRetry: true }, { jobId: "j3", kind: "other", state: "waiting", title: "x", outputs: 0 }];
const base = { installed: "1.0.0", source: "package", newer: false, notes: [] as string[], installing: false, whenFree: false, holding: 0, canForce: true, waits: [] as Array<{ what: string; why: string }> };
const updates = [
  base,
  { ...base, checkError: "offline" },
  { ...base, building: "1.1.0", buildEstMinutes: 12, checkError: "offline" },
  { ...base, building: "1.1.0" },
  { ...base, newer: true, latest: "1.1.0", notes: ["one", "שתיים"] },
  { ...base, newer: true, latest: "1.1.0", holding: 1, canForce: false, waits: [{ what: "a task", why: "running" }], whenFree: true, error: "failed before" },
  { ...base, newer: true, latest: "1.1.0", holding: 2, waits: [{ what: "a", why: "" }, { what: "b", why: "c" }] },
  { ...base, installing: true, latest: "1.1.0", step: "download", newer: true, holding: 1, waits: [{ what: "a", why: "" }] },
  { ...base, installing: true },
  { ...base, restartRequired: true, newer: true, latest: "1.1.0" },
  { ...base, restartRequired: true },
];
const batches: Array<Record<string, unknown>> = [{}, { actions: [] }, { actions: "x" }, { actions: Array(21).fill({}) }, { actions: [{ taskId: "t1", action: "run" }, 3] }, { actions: [["x"]] }, { actions: [null] }, { actions: [{ action: "done", taskId: "t1", note: "n", extra: 1, to: null, confirm: true, model: "m" }] }];
const batchRows = [[{ taskId: "t1", action: "run", ok: true, text: "" }], [{ taskId: "t1", action: "run", ok: true, text: "started" }, { taskId: "t2", action: "stop", ok: false, text: "not running" }]];

function cases(): unknown[] {
  const out: unknown[] = [];
  const add = (fn: string, args: unknown[], result: unknown): void => void out.push({ fn, args, out: result ?? null });
  for (const list of [[], rows, rows.slice(2)]) add("tasks", [list], t.tasksText(list as never));
  for (const a of answers) add("task", [a], t.taskText(a as never));
  for (const list of [[], quotas]) add("quotas", [list], t.quotasText(list as never));
  for (const list of [[], agents]) add("agents", [list], t.agentsText(list as never));
  for (const [list, can] of [[[], false], [approvals, false], [approvals, true], [approvals, null]] as const) add("approvals", [list, can], t.approvalsText(list as never, can ?? undefined));
  for (const list of [[], jobs]) add("jobs", [list], t.jobsText(list as never));
  for (const u of updates) for (const done of ["", "Checked."]) add("update", [u, done], t.updateText(u as never, done));
  for (const s of sinces) add("sinceFault", [s ?? null], t.sinceFault(s));
  for (const f of fieldSets) add("fieldsFault", [f ?? null], t.fieldsFault(f, t.TASK_LIST_FIELDS));
  for (const f of fieldSets) for (const a of answers) add("taskShaped", [a, f ?? null, null], t.taskShapedText(a as never, { fields: f }));
  for (const s of sinces) for (const f of [null, ["id", "latest_steps"]]) add("taskShaped", [answers[0], f, s ?? null], t.taskShapedText(answers[0] as never, { fields: f, since: s }));
  for (const summary of [undefined, true, "true"]) for (const limit of [undefined, 1, 2, 0, 1.5, "2", 500]) for (const fields of [null, ["id", "title", "updatedAt", "queue", "steps", "kind"]]) {
    add("tasksShaped", [rows, { summary: summary ?? null, limit: limit ?? null, fields }], t.tasksShapedText(rows as never, { summary, limit, fields, now: AT }));
  }
  for (const s of sinces) add("tasksShaped", [rows, { since: s ?? null, summary: true }], t.tasksShapedText(rows as never, { since: s, summary: true, now: AT }));
  add("tasksShaped", [[rows[4]], { summary: true }], t.tasksShapedText([rows[4]] as never, { summary: true, now: AT }));
  add("tasksShaped", [[], { summary: true }], t.tasksShapedText([], { summary: true, now: AT }));
  for (const b of batches) add("batchQueries", [b], t.taskBatchQueries(b));
  for (const r of batchRows) add("batchText", [r], t.taskBatchText(r));
  return out;
}

test("connector text cases are the recorded ones", () => {
  const made = cases();
  if (process.env.KESHER_GOLDEN_WRITE === "1") writeGolden("connector_text", made);
  assert.deepEqual(readGolden("connector_text").map((c) => JSON.stringify(c)), made.map((c) => JSON.stringify(c)));
});
