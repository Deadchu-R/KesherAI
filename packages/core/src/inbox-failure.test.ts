import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { InboxTaskView } from "@kesher/shared";
import { TaskInbox, backfillFailures, relayRuleMark, rememberFail, retryable, stampFailure, type RunCmd } from "./inbox-runner.js";
import { runRowOf } from "./dispatch-runs.js";

const task = (id: string, extra: Partial<InboxTaskView> = {}): InboxTaskView => ({ id, title: id, executor: "ghostcli", risk: "low", from: "roee", base: "origin/main", allowedPaths: ["docs/**"], forbiddenPaths: [], check: "", maxMinutes: 30, maxFiles: 5, goal: "g", status: "failed", runBy: "ghostcli", branch: `b/${id}`, resultWritten: false, ...extra }) as InboxTaskView;

async function inboxWith(tasks: InboxTaskView[]) {
  const root = mkdtempSync(join(tmpdir(), "kesher-failure-"));
  const repo = join(root, "repo");
  mkdirSync(join(repo, ".git"), { recursive: true });
  writeFileSync(join(root, "inbox.json"), JSON.stringify({ tasks, today: { date: "", used: 0 } }));
  const noGit: RunCmd = async () => ({ code: 1, out: "not in tests" });
  const inbox = new TaskInbox({ settings: () => ({ enabled: true, repo, branch: "kesher-inbox" }), file: join(root, "inbox.json"), git: noGit, run: noGit, startAgent: () => Promise.reject(new Error("no")), notify: () => undefined, busy: async () => ({ free: true, reasons: [] }) });
  return { inbox, root };
}

test("stampFailure: a failed end gets a failure, a done end clears it, a recorded cause is kept", () => {
  const t = task("a", { note: "Stopped with an error: The model provider failed", startedAt: 10 });
  stampFailure(t, 20);
  assert.equal(t.failure?.code, "provider-error");
  t.note = "Handed on from GhostCLI (partial) to OpenCode Go";
  rememberFail(t, "failed", 30);
  assert.equal(t.failure?.code, "provider-error", "the later note does not replace the real cause");
  t.status = "done";
  stampFailure(t, 40);
  assert.equal(t.failure, undefined);
});

test("backfill: ended tasks get a failure from their saved notes, once", () => {
  const list = [task("x", { note: "Not sent to GhostCLI: the task's text looks sensitive." }), task("y", { status: "done" }), task("z", { status: "deferred-quota", note: "limit reached" })];
  assert.equal(backfillFailures(list, 5), 2);
  assert.equal(list[0]!.failure?.code, "privacy-scan");
  assert.equal(list[1]!.failure, undefined);
  assert.equal(backfillFailures(list, 6), 0);
});

test("the privacy rule is named, the matched text is not", () => {
  const mark = relayRuleMark({ risk: "low", allowedPaths: ["docs/**"], title: "t", goal: "g" }, "mail me at someone@real-person.dev");
  assert.equal(mark, " [rule: scan:email address]");
  assert.ok(!mark.includes("real-person"));
  assert.equal(relayRuleMark({ risk: "high", allowedPaths: ["docs/**"] }, ""), " [rule: relay:high-risk]");
});

test("a user's stop is never retried; the run row carries side and code", () => {
  assert.equal(retryable("Stopped by you."), false);
  assert.equal(retryable("Codex's sign-in failed (401); sign in again: run codex login and sign in with ChatGPT."), false);
  const t = task("r", { note: "Stopped at the 45-minute safety limit.", startedAt: 0, endedAt: 60_000, status: "partial" });
  stampFailure(t, 60_000);
  const row = runRowOf(t, 60_000)!;
  assert.deepEqual([row.side, row.code], ["model", "timeout"]);
});

test("stop with no process: a task stuck on running leaves it with the reason; a task not running answers false", async () => {
  const { inbox, root } = await inboxWith([task("s1"), task("s2", { status: "waiting" })]);
  try {
    await inbox.failures(7);
    const saved = (inbox as unknown as { saved: { tasks: InboxTaskView[] } }).saved;
    saved.tasks[0]!.status = "running";
    assert.equal(await inbox.stop("s1"), true);
    assert.equal(saved.tasks[0]!.status, "failed");
    assert.equal(saved.tasks[0]!.failure?.code, "stale-state");
    assert.equal(await inbox.stop("s2"), false);
    const sum = await inbox.failures(7);
    assert.ok(sum.byCode.some((x) => x.code === "stale-state"));
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
