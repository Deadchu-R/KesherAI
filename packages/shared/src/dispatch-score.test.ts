import { test } from "node:test";
import assert from "node:assert/strict";
import { scoreExecutors, summarizeRuns, taskClassOf, type DispatchRunRow, type DispatchTask } from "./dispatch-score.js";
import type { ExecutorRoom } from "./quota-failover.js";

const task = (over: Partial<DispatchTask> = {}): DispatchTask => ({ kind: "code", cls: "code", size: "S", risk: "low", status: "waiting", executor: "auto", runBy: "ghostcli", relayOk: true, trainOk: true, sensitive: false, ...over });
const open: ExecutorRoom = { open: true };
const allOpen = { antigravity: { open: true, needsTap: true }, ghostcli: { open: true, relay: true }, opencode: open, local: open, gemini: { open: true, training: true }, claude: open, opus: open };
const row = (over: Partial<DispatchRunRow>): DispatchRunRow => ({ at: 1, id: "t1", executor: "ghostcli", model: "m", kind: "code", cls: "code", risk: "low", ok: true, status: "done", minutes: 10, ...over });
const names = (r: ReturnType<typeof scoreExecutors>) => r.picks.map((p) => p.executor);

test("taskClassOf: research, words in title/goal, docs paths, else code", () => {
  assert.equal(taskClassOf({ kind: "research", title: "fix the bug" }), "research");
  assert.equal(taskClassOf({ title: "Review the diff" }), "review");
  assert.equal(taskClassOf({ title: "Add tests for the store" }), "test");
  assert.equal(taskClassOf({ title: "Update the README" }), "docs");
  assert.equal(taskClassOf({ title: "x", goal: "Fix the crash on start" }), "fix");
  assert.equal(taskClassOf({ title: "תיקון כפתור" }), "fix");
  assert.equal(taskClassOf({ title: "Tidy", allowedPaths: ["docs/A.md", "NOTES.md"] }), "docs");
  assert.equal(taskClassOf({ title: "Add a route" }), "code");
});

test("summarizeRuns: per (executor, model, class); quota stops are not runs but are the last failure", () => {
  const s = summarizeRuns([
    row({ ok: true, minutes: 10 }),
    row({ ok: false, status: "failed", minutes: 20, at: 5, why: "check failed" }),
    row({ ok: false, status: "deferred-quota", minutes: 1, at: 9, why: "quota" }),
    row({ model: "other", minutes: 4 }),
  ]);
  assert.equal(s.length, 2);
  const m = s.find((x) => x.model === "m")!;
  assert.deepEqual([m.runs, m.ok, m.meanMinutes, m.lastFailAt, m.lastFailWhy], [2, 1, 15, 9, "quota"]);
});

test("hard rule: only_this keeps its executor, even Claude", () => {
  const r = scoreExecutors(task({ executor: "opus", onlyThis: true }), [], allOpen);
  assert.deepEqual(names(r), ["opus"]);
  const g = scoreExecutors(task({ executor: "ghostcli", onlyThis: true }), [], { ...allOpen, ghostcli: { open: false, reason: "cooling down" } });
  assert.deepEqual(names(g), ["ghostcli"]);
  assert.match(g.picks[0]!.reason.en, /waiting: cooling down/);
});

test("hard rule: Claude is never picked automatically", () => {
  const r = scoreExecutors(task({ executor: "claude" }), [row({ executor: "claude", ok: true })], allOpen);
  assert.ok(!names(r).some((e) => e === "claude" || e === "opus"));
  assert.ok(r.excluded.some((e) => e.executor === "claude"));
});

test("hard rule: a security-sensitive task is ranked to nobody (Antigravity is never picked by itself), whatever the stats", () => {
  const stats = summarizeRuns(Array.from({ length: 20 }, () => row({ executor: "ghostcli" })));
  const r = scoreExecutors(task({ sensitive: true, relayOk: false, trainOk: false }), stats, allOpen);
  assert.deepEqual(names(r), []);
  assert.match(r.excluded.find((e) => e.executor === "antigravity")!.why, /never picked automatically/);
  assert.deepEqual(names(scoreExecutors(task({ executor: "antigravity", onlyThis: true, sensitive: true }), stats, allOpen)), ["antigravity"]);
});

test("hard rule: out of quota or cooling down is excluded", () => {
  const r = scoreExecutors(task(), [], { ...allOpen, ghostcli: { open: false, relay: true, reason: "cooling down" }, opencode: { open: false } });
  assert.ok(!names(r).includes("ghostcli") && !names(r).includes("opencode"));
  assert.match(r.excluded.find((e) => e.executor === "ghostcli")!.why, /no quota/);
});

test("hard rule: not safe for relay / training keeps it off those", () => {
  const r = scoreExecutors(task({ kind: "research", cls: "research", relayOk: false, trainOk: false }), [], allOpen);
  assert.deepEqual(names(r), []);
});

test("ranking: a better success rate on the class wins; other classes do not count", () => {
  const stats = summarizeRuns([
    ...Array.from({ length: 10 }, () => row({ executor: "opencode", ok: true })),
    ...Array.from({ length: 10 }, (_, i) => row({ executor: "ghostcli", ok: i < 3, status: i < 3 ? "done" : "failed" })),
    ...Array.from({ length: 10 }, () => row({ executor: "antigravity", cls: "docs" })),
    ...Array.from({ length: 10 }, () => row({ executor: "local", ok: false, status: "failed" })),
  ]);
  const r = scoreExecutors(task(), stats, allOpen);
  assert.equal(r.picks[0]!.executor, "opencode");
  assert.ok(names(r).indexOf("ghostcli") > 0);
  assert.ok(!names(r).includes("antigravity"));
  assert.match(r.picks[0]!.reason.en, /10\/10 succeeded on code/);
  assert.match(r.picks[0]!.reason.he, /הצליחו בקוד/);
});

test("ranking: cold start gives an untried executor a chance over a mediocre tried one", () => {
  const stats = summarizeRuns(Array.from({ length: 30 }, (_, i) => row({ executor: "ghostcli", ok: i % 2 === 0, status: i % 2 === 0 ? "done" : "failed" })));
  const r = scoreExecutors(task(), stats, allOpen);
  assert.notEqual(r.picks[0]!.executor, "ghostcli");
  assert.match(r.picks[0]!.reason.en, /not tried/);
});

test("ranking: with no data, the fallback order breaks ties; explore 0 uses rates only", () => {
  assert.deepEqual(names(scoreExecutors(task(), [], allOpen)), ["ghostcli", "opencode", "local"]);
  const stats = summarizeRuns([row({ executor: "local", ok: true }), row({ executor: "local", ok: true })]);
  const r = scoreExecutors(task(), stats, allOpen, undefined, { explore: 0 });
  assert.equal(r.picks[0]!.executor, "local");
  assert.equal(r.picks[0]!.model, "m");
});

test("ranking is deterministic", () => {
  const stats = summarizeRuns([row({ executor: "opencode" }), row({ executor: "ghostcli", ok: false, status: "failed" })]);
  assert.deepEqual(scoreExecutors(task(), stats, allOpen), scoreExecutors(task(), stats, allOpen));
});
