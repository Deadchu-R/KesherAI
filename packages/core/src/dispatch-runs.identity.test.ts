/** The cases dispatch_runs.rs replays. Made-up data only. `KESHER_GOLDEN_WRITE=1` writes the fixture. */
import assert from "node:assert/strict";
import { appendFileSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { summarizeRuns, taskClassOf, type InboxTaskView } from "@kesher/shared";
import { readGolden, writeGolden } from "../../../tools/identity/golden.mjs";
import { cleanFailReason, DispatchLog, DispatchRuns, runRowOf } from "./dispatch-runs.js";

const me = { username: "dana", home: "/home/dana" };
const task = (over: Record<string, unknown>) => ({ id: "t1", title: "Add a route", executor: "auto", risk: "low", goal: "", status: "done", runBy: "opencode", allowedPaths: [], ...over }) as unknown as InboxTaskView;

async function cases(): Promise<unknown[]> {
  const out: unknown[] = [];
  const notes = [
    null, "", "  ", "plain failure", "Check failed in packages/core/src/x.ts\n see /home/dana/kesher/log.txt and C:\\Users\\dana\\a.txt",
    "mail a.b@example.com now", "key sk-abcdefghijklmnopqrstuvwxyz0123456789 leaked", "open ~/notes/a and (/var/log/x) or x=/opt/y/z", "docs/a.md and src/tmp/x stay",
    "D:/work/proj/file.ts broke", "שגיאה בקובץ /home/dana/a ונכשל", "x".repeat(400), "א".repeat(200), "\t a \u00a0 b \ufeff c ", "/tmpfile and /rootless stay",
  ];
  for (const note of notes) out.push({ fn: "clean", note, value: cleanFailReason(note ?? undefined, me) ?? null });
  const tasks = [
    task({ status: "waiting", startedAt: 1 }), task({ status: "failed" }), task({ status: "skipped", startedAt: 1 }),
    task({ status: "failed", startedAt: 0, endedAt: 90_000, modelUsed: "mimo", title: "Fix the crash", note: "tsc failed" }),
    task({ startedAt: 0, endedAt: 60_000, note: "fine" }), task({ startedAt: 1000 }), task({ status: "partial", startedAt: 5000, endedAt: 1, model: "m".repeat(120), size: "S", kind: "research" }),
    task({ status: "deferred-quota", startedAt: 0, endedAt: 333_333, failure: { side: "provider", code: "quota", extra: 1 }, note: "quota" }),
    task({ startedAt: 0, endedAt: 1, failure: { side: "provider", code: "quota" } }), task({ status: "declined", startedAt: 0, endedAt: 3000, failure: { side: "task" } }),
  ];
  for (const t of tasks) out.push({ fn: "row", task: t, value: runRowOf(t, 100_000, me) ?? null });
  const classed = [
    { kind: "research", title: "Fix" }, { title: "Code review of the server" }, { title: "reviews" }, { title: "preview the page" }, { title: "add tests" }, { title: "testimony" }, { title: "update the work list" },
    { title: "work-list" }, { title: "research log" }, { title: "Bugfix" }, { title: "bugs in login" }, { title: "fails" }, { title: "בדיקת אבטחה" }, { title: "תיקון באג" }, { title: "סקירה" }, { title: "Add", goal: "write documentation" },
    { title: "Add", allowedPaths: ["docs/a.txt", "README.MD"] }, { title: "Add", allowedPaths: ["docs/a.txt", "src/a.ts"] }, { title: "Add", allowedPaths: [] }, {},
  ];
  for (const t of classed) out.push({ fn: "class", task: t, value: taskClassOf(t as never) });
  const root = mkdtempSync(join(tmpdir(), "kd-"));
  try {
    const rowsIn = [0, 1, 2, 3, 4, 5].map((i) => runRowOf(task({ id: `t${i}`, startedAt: 0, endedAt: i * 61_000, status: i % 3 === 1 ? "failed" : "done", note: i % 3 === 1 ? `boom ${i}` : "" }), 0)!);
    const file = join(root, "r.jsonl");
    appendFileSync(file, 'junk\n{"at":1}\n\n');
    const before = readFileSync(file, "utf8");
    const store = new DispatchRuns(file, 4);
    const steps: unknown[] = [];
    for (const row of rowsIn) {
      await store.append(row);
      steps.push({ row, text: readFileSync(file, "utf8"), rows: await store.rows() });
    }
    out.push({ fn: "store", log: false, cap: 4, before, steps, summary: await store.summary() });
    const logFile = join(root, "d.jsonl");
    const log = new DispatchLog(logFile, 8);
    const logSteps: unknown[] = [];
    for (let i = 0; i < 14; i++) {
      const row = { at: i, what: i % 2 ? "order" : "assign", id: `t${i}`, executor: "ghostcli", score: 0.5, reason: "r", excluded: [] };
      await log.append(row as never);
      logSteps.push({ row, text: readFileSync(logFile, "utf8"), rows: await log.rows() });
    }
    const newest = [];
    for (const limit of [null, 0, 3, 2.9, 5000, -4]) newest.push({ limit, value: await log.newest(limit ?? undefined) });
    out.push({ fn: "store", log: true, cap: 8, before: "", steps: logSteps, newest });
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
  const run = (executor: string, model: string, cls: string, at: number, status: string, minutes: number, why?: string) => ({ at, executor, model, cls, status, ok: status === "done", minutes, ...(why ? { why } : {}) });
  const rows = [
    run("opencode", "b", "fix", 5, "failed", 1.3, "one"), run("opencode", "b", "fix", 9, "failed", 2), run("opencode", "A", "fix", 1, "done", 0.1), run("opencode", "a", "fix", 1, "done", 0.2),
    run("codex", "z-1", "code", 3, "deferred-quota", 7, "quota"), run("codex", "z_1", "code", 3, "done", 0.25), run("antigravity", "", "test", 2, "partial", 3, "half"), run("antigravity", "", "test", 2, "done", 4),
  ];
  out.push({ fn: "summary", rows, value: summarizeRuns(rows as never) });
  return out;
}

test("dispatch runs Rust identity", async () => {
  const c = await cases();
  if (process.env.KESHER_GOLDEN_WRITE === "1") writeGolden("dispatch_runs", c);
  assert.deepEqual(readGolden("dispatch_runs").map((x) => JSON.stringify(x)), c.map((x) => JSON.stringify(x)));
});
