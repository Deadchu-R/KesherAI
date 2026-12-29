import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { InboxTaskView } from "@kesher/shared";
import { TaskInbox, backfillFailures, clearPrivacyBlock, keepStop, relayRuleMark, rememberFail, retryable, stampFailure, type RunCmd } from "./inbox-runner.js";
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

test("r-20261220-64: the relay rule mark tells security words from private data", () => {
  const words = { risk: "low", allowedPaths: ["docs/**"], title: "t", sensitivity: { level: "sensitive" as const, reasons: ["word: credentials"] } };
  assert.equal(relayRuleMark(words, ""), " [rule: relay:security-words]");
  const priv = { risk: "low", allowedPaths: ["docs/**"], title: "t", sensitivity: { level: "sensitive" as const, reasons: ["private data"] } };
  assert.equal(relayRuleMark(priv, ""), " [rule: relay:private-data]");
  // An ordinary feature word alone does not stop the relay: no rule to name.
  assert.equal(relayRuleMark({ risk: "low", allowedPaths: ["apps/web/**"], title: "Permission card for the phone" }, "Permission card for the phone"), "");
});

test("r-20261220-64: a reassign to a local executor clears the old privacy block, not other history", () => {
  const blocked = (): InboxTaskView => {
    const t = task("p", { note: "Not sent to GhostCLI: the task's text looks sensitive (the privacy scan found something) [rule: relay:security-words].", endedAt: 5 });
    rememberFail(t, "failed", 5);
    return t;
  };
  const a = blocked();
  assert.equal(a.failure?.code, "privacy-scan");
  clearPrivacyBlock(a, "claude");
  assert.equal(a.failure, undefined);
  assert.equal(a.lastFail, undefined);
  // To another remote provider the "did not succeed" line stays (its rule may still apply); the old failure goes.
  const b = blocked();
  clearPrivacyBlock(b, "codex");
  assert.equal(b.failure, undefined);
  assert.ok(b.lastFail);
  // A failure that was not a privacy stop stays in the history line.
  const c = task("c", { note: "Stopped with an error: The model provider failed" });
  rememberFail(c, "failed", 6);
  clearPrivacyBlock(c, "claude");
  assert.ok(c.lastFail);
});

test("r-20261220-64: reassign to Claude Code drops the privacy block on the card", async () => {
  const t = task("r", { note: "Not sent to GhostCLI: the task's text looks sensitive [rule: relay:security-words].", endedAt: 5 });
  rememberFail(t, "failed", 5);
  const { inbox, root } = await inboxWith([t]);
  try {
    const v = await inbox.reassign("r", "claude");
    assert.equal(v.executor, "claude");
    assert.equal(v.status, "waiting");
    assert.equal(v.failure, undefined);
    assert.equal(v.lastFail, undefined);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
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

test("every stop's reason stays on the task, bounded, and a move quoting it adds none", () => {
  const t = { id: "c-1", runBy: "ghostcli", status: "failed", note: "used all its tokens thinking" } as InboxTaskView;
  rememberFail(t, "failed", 1);
  keepStop(t, 2, "Moved to Codex: GhostCLI failed (used all its tokens thinking); one retry here.");
  assert.deepEqual(t.stops, [{ at: 1, by: "ghostcli", note: "used all its tokens thinking" }]);
  for (let i = 0; i < 20; i++) keepStop(t, 3 + i, `stop ${i}`);
  assert.equal(t.stops!.length, 10);
});
