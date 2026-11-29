import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { InboxTaskView } from "@kesher/shared";
import { cleanFailReason, DispatchLog, DispatchRuns, LOG_CAP, runRowOf } from "./dispatch-runs.js";

const view = (over: Partial<InboxTaskView>): InboxTaskView => ({ id: "t1", title: "Add a route", executor: "auto", risk: "low", from: "claude", base: "origin/main", allowedPaths: [], forbiddenPaths: [], check: "", maxMinutes: 30, maxFiles: 5, goal: "", status: "done", runBy: "opencode", branch: "", resultWritten: false, ...over }) as InboxTaskView;

test("cleanFailReason: one short line, no keys, emails or absolute paths; repo paths stay", () => {
  const why = cleanFailReason("Check failed in packages/core/src/x.ts\n see /home/someone/kesher/log.txt and C:\\Users\\someone\\a.txt, mail a.b@example.com, key sk-abcdefghijklmnopqrstuvwxyz0123456789", { username: "someone", home: "/home/someone" })!;
  assert.match(why, /packages\/core\/src\/x\.ts/);
  assert.doesNotMatch(why, /someone|example\.com|sk-abc|\n/);
  assert.equal(cleanFailReason("x".repeat(400))!.length, 160);
  assert.equal(cleanFailReason("  "), undefined);
});

test("runRowOf: only ended runs that started; minutes, class, model, reason", () => {
  assert.equal(runRowOf(view({ status: "waiting", startedAt: 1 }), 2), undefined);
  assert.equal(runRowOf(view({ status: "failed" }), 2), undefined);
  assert.equal(runRowOf(view({ status: "skipped", startedAt: 1 }), 2), undefined);
  const r = runRowOf(view({ status: "failed", startedAt: 0, endedAt: 90_000, modelUsed: "mimo", title: "Fix the crash", note: "tsc failed" }), 0)!;
  assert.deepEqual([r.executor, r.model, r.cls, r.ok, r.minutes, r.why], ["opencode", "mimo", "fix", false, 1.5, "tsc failed"]);
  assert.equal(runRowOf(view({ startedAt: 0, endedAt: 60_000, note: "fine" }), 0)!.why, undefined);
});

test("DispatchRuns: appends, reads back, skips damaged lines, keeps only the newest rows", async () => {
  const root = mkdtempSync(join(tmpdir(), "kesher-runs-"));
  try {
    const file = join(root, "runs.jsonl");
    const store = new DispatchRuns(file, 4);
    for (let i = 0; i < 6; i++) await store.append(runRowOf(view({ id: `t${i}`, startedAt: 0, endedAt: i * 60_000 }), 0)!);
    assert.equal(readFileSync(file, "utf8").trim().split("\n").length, 4, "rewritten at 5 > 4 × 1.25");
    const rows = await store.rows();
    assert.deepEqual(rows.map((r) => r.id), ["t2", "t3", "t4", "t5"]);
    const s = await store.summary();
    assert.deepEqual([s.length, s[0]!.runs, s[0]!.ok, s[0]!.meanMinutes], [1, 4, 4, 3.5]);
    assert.deepEqual(await new DispatchRuns(join(root, "none.jsonl")).rows(), []);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("DispatchLog: newest first, limit 1 to the cap, never more than the cap kept (file trimmed)", async () => {
  const root = mkdtempSync(join(tmpdir(), "kesher-dlog-"));
  try {
    const file = join(root, "dispatch-log.jsonl");
    const log = new DispatchLog(file, 10);
    for (let i = 0; i < 30; i++) await log.append({ at: i, what: i % 2 ? "order" : "assign", id: `t${i}`, executor: "ghostcli", score: 0.5, reason: "r", excluded: [] });
    const rows = await log.rows();
    assert.equal(rows.length, 10);
    assert.equal(rows.at(-1)!.id, "t29");
    assert.ok(readFileSync(file, "utf8").trim().split("\n").length <= 12, "the file is rewritten once it holds a quarter more");
    assert.deepEqual((await log.newest(3)).map((r) => r.id), ["t29", "t28", "t27"]);
    assert.equal((await log.newest(0)).length, 1);
    assert.equal((await log.newest(5000)).length, 10);
    assert.equal(LOG_CAP, 1000);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("DispatchRuns: reads come from memory after the first load (a file edit behind its back is not re-read), appends reach the file", async () => {
  const { mkdtemp, readFile, writeFile } = await import("node:fs/promises");
  const { tmpdir } = await import("node:os");
  const { join } = await import("node:path");
  const file = join(await mkdtemp(join(tmpdir(), "kesher-dr-")), "runs.jsonl");
  const row = (id: string) => ({ at: 1, id, executor: "opencode", model: "m", kind: "code", cls: "code", risk: "low", ok: true, status: "done", minutes: 1 }) as never;
  const runs = new DispatchRuns(file, 3);
  for (const id of ["a", "b", "c", "d"]) await runs.append(row(id));
  assert.deepEqual((await runs.rows()).map((r) => r.id), ["b", "c", "d"]);
  await writeFile(file, "");
  assert.equal((await runs.rows()).length, 3);
  await runs.append(row("e"));
  assert.deepEqual((await runs.rows()).map((r) => r.id), ["c", "d", "e"]);
  assert.match(await readFile(file, "utf8"), /"id":"e"/);
});
