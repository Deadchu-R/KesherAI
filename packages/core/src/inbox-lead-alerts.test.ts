import assert from "node:assert/strict";
import { test } from "node:test";
import type { InboxTaskView } from "@kesher/shared";
import { FAILED_ON_MOST, failureReason, rememberFail, sendFailedOnMost } from "./inbox-runner.js";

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
