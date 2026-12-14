import { test } from "node:test";
import assert from "node:assert/strict";
import { relayReport, type CodexState, type RelayRun } from "@kesher/shared";
import { codexHead, codexTrialNumbers } from "./codex-trial.js";

const NOW = 1_800_000_000_000;
const st = (over: Partial<CodexState>): CodexState => ({ installed: true, loggedIn: true, account: "chatgpt", used: 0, ...over });

test("codexHead: the first thing that holds Codex back, in order; ready when nothing does", () => {
  assert.equal(codexHead(undefined, true, 20, NOW), undefined);
  assert.equal(codexHead(st({ installed: false }), true, 20, NOW), "not-installed");
  assert.equal(codexHead(st({ loggedIn: false, account: "none" }), true, 20, NOW), "signed-out");
  assert.equal(codexHead(st({ account: "api-key" }), true, 20, NOW), "api-key");
  assert.equal(codexHead(st({ account: "unknown" }), true, 20, NOW), "unknown-login");
  assert.equal(codexHead(st({}), false, 20, NOW), "off");
  assert.equal(codexHead(st({ until: NOW + 60_000 }), true, 20, NOW), "limit");
  assert.equal(codexHead(st({ until: NOW - 60_000 }), true, 20, NOW), "ready", "an old limit is over");
  assert.equal(codexHead(st({ used: 20 }), true, 20, NOW), "cap");
  assert.equal(codexHead(st({ used: 3 }), true, 20, NOW), "ready");
});

test("codexTrialNumbers: per task, only Codex's side counts (KesherAI's stops and retries of one task do not)", () => {
  const run = (id: string, status: RelayRun["status"], why?: string): RelayRun => ({ at: NOW - 1000, id, model: "codex", status, ms: 60_000, ...(why ? { why } : {}) });
  const log = [run("a", "failed", "server"), run("a", "done"), run("b", "failed"), run("c", "failed", "stall"), run("d", "rate-limited"), run("e", "failed", "auth")];
  const report = relayReport(log, 0, NOW - 3_600_000);
  const n = codexTrialNumbers(st({ report }));
  assert.deepEqual(n.today, { tasks: 5, done: 1, theirs: 2, stopped: 2, pct: 33 }, "a: retried and done; b: the model; d: the limit; c and e: not counted");
  assert.deepEqual(n.all, n.today);
  assert.deepEqual(codexTrialNumbers(st({})), {});
});
