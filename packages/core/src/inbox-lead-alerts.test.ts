import assert from "node:assert/strict";
import { test } from "node:test";
import type { InboxTaskView } from "@kesher/shared";
import { claudeHandoffTarget, FAILED_ON_MOST, failureReason, rememberFail, sendFailedOnMost, sendTooBigForClaude } from "./inbox-runner.js";

const task = (o: Partial<InboxTaskView> = {}): InboxTaskView => ({ id: "t-1", title: "Fix the thing", status: "failed", executor: "auto", ...o }) as InboxTaskView;

test("rememberFail keeps the distinct executors that failed the task; a done run clears them; a stop by the user is not counted", () => {
  const t = task({ runBy: "gemini", note: "Quota reached (429)" });
  rememberFail(t, "failed", 1000);
  t.runBy = "gemini";
  rememberFail(t, "failed", 2000);
  t.runBy = "ghostcli";
  rememberFail(t, "failed", 3000);
  assert.deepEqual(t.failedOn, ["gemini", "ghostcli"]);
  const u = task({ runBy: "local", note: "Stopped by you." });
  rememberFail(u, "failed", 1000);
  assert.equal(u.failedOn, undefined);
  rememberFail(t, "done", 4000);
  assert.equal(t.failedOn, undefined);
});

test("a task that failed on most executors is sent once, alone, with its id and last failure", () => {
  const sent: Array<[string, string]> = [];
  const asked = new Set<string>();
  const t = task({ failedOn: ["gemini", "ghostcli"], failure: { side: "provider", code: "quota", detail: "daily quota", hint: { he: "", en: "" }, at: 1 } });
  assert.equal(sendFailedOnMost(t, (k, x) => sent.push([k, x]), asked), false);
  t.failedOn!.push("opencode");
  assert.equal(t.failedOn!.length, FAILED_ON_MOST);
  assert.equal(sendFailedOnMost(t, (k, x) => sent.push([k, x]), asked), true);
  assert.equal(sendFailedOnMost(t, (k, x) => sent.push([k, x]), asked), false);
  assert.equal(sent.length, 1);
  assert.equal(sent[0]![0], "failed-on-most-providers");
  assert.match(sent[0]![1], /t-1.*gemini, ghostcli, opencode.*quota - daily quota/);
});

test("nothing is sent while the task will run again, is not failed, or no channel exists", () => {
  const f = { failedOn: ["a", "b", "c"] };
  assert.equal(sendFailedOnMost(task({ ...f, retryAt: 5 }), () => undefined, new Set()), false);
  assert.equal(sendFailedOnMost(task({ ...f, status: "waiting" }), () => undefined, new Set()), false);
  assert.equal(sendFailedOnMost(task(f), undefined, new Set()), false);
});

test("the reason is the classified one, never the raw note (it may hold a path)", () => {
  assert.equal(failureReason({ status: "failed" }), "failed");
  assert.equal(failureReason({ status: "failed", failure: { side: "model", code: "no-output", hint: { he: "", en: "" }, at: 1 } }), "no-output");
});

test("a Claude Code task held by the quota guard goes to the channel once as task-too-big; other blocks do not", () => {
  const sent: Array<[string, string]> = [];
  const asked = new Set<string>();
  const t = task({ status: "waiting", runBy: "claude", size: "L" });
  const quota = { msg: "Claude's weekly usage is at 96% (KesherAI stops at 95%): no new task until later.", code: 429, until: Date.UTC(2026, 11, 5, 13, 0) };
  assert.equal(sendTooBigForClaude(t, { msg: "Claude Code is running another task; one at a time.", code: 409 }, (k, x) => sent.push([k, x]), asked), false);
  assert.equal(sendTooBigForClaude(t, quota, (k, x) => sent.push([k, x]), asked), true);
  assert.equal(sendTooBigForClaude(t, quota, (k, x) => sent.push([k, x]), asked), false);
  assert.equal(sent.length, 1);
  assert.equal(sent[0]![0], "task-too-big");
  assert.match(sent[0]![1], /t-1 "Fix the thing" \(L\).*weekly usage is at 96%.*2026-12-05 13:00 UTC/);
  assert.equal(sendTooBigForClaude(task({ id: "t-2", runBy: "opencode" }), quota, () => undefined, asked), false);
  assert.equal(sendTooBigForClaude(task({ id: "t-3", runBy: "claude" }), quota, undefined, asked), false);
  assert.equal(sendTooBigForClaude(task({ id: "t-3", runBy: "claude" }), undefined, () => undefined, asked), false);
  // The failed-on-most set is shared but keyed apart: the same task may still get its failed-on-most message.
  assert.ok(asked.has("big:t-1") && !asked.has("t-1"));
});

test("claudeHandoffTarget: too large goes to Claude Code while it is free, else to Claude's own agent; the quota guard moves a Claude Code task (r-20261203-71)", () => {
  const quota = { code: 429 };
  const off = { code: 409 };
  // Too large for another executor: Claude Code when nothing holds it, Claude's own agent when something does.
  assert.equal(claudeHandoffTarget(task({ runBy: "gemini-code" }), undefined), "claude");
  assert.equal(claudeHandoffTarget(task({ runBy: "gemini-code" }), quota), "opus");
  assert.equal(claudeHandoffTarget(task({ runBy: "gemini-code" }), off), "opus");
  assert.equal(claudeHandoffTarget(task({ runBy: "ghostcli", kind: "research" }), undefined), "opus");
  // A Claude Code task moves only for the quota guard (code 429), never for "off" or "not installed".
  assert.equal(claudeHandoffTarget(task({ runBy: "claude" }), quota), "opus");
  assert.equal(claudeHandoffTarget(task({ runBy: "claude" }), off), undefined);
  assert.equal(claudeHandoffTarget(task({ runBy: "claude" }), undefined), undefined);
  // Locked to "only this executor", or already on Claude's own agent: it stays.
  assert.equal(claudeHandoffTarget(task({ runBy: "claude", onlyThis: true }), quota), undefined);
  assert.equal(claudeHandoffTarget(task({ runBy: "gemini-code", onlyThis: true }), undefined), undefined);
  assert.equal(claudeHandoffTarget(task({ runBy: "opus" }), quota), undefined);
});
