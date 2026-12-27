import assert from "node:assert/strict";
import { test } from "node:test";
import { AUTONOMY_DEFAULTS, type AutonomyPr } from "@kesher/shared";
import { autoMergeRule, autonomyCounts, loadState, policyLine, rankedWaiting, recentRollback, releaseLine, ROLLBACK_SHOW_MS, staleCount, statusFromResult, whyWords } from "./status-surfaces-view.js";
import { BUILT_IN } from "./surfaces.js";

test("each tool's result opens only its own surface", () => {
  const at = { surface: { kind: "autonomy", data: { at: 7 } } };
  assert.deepEqual(statusFromResult("autonomy", "autonomy_status", true, at), { kind: "autonomy", id: "autonomy-7", title: "Code autonomy", data: '{"at":7}' });
  assert.equal(statusFromResult("autonomy", "autonomy_status", false, at), undefined);
  assert.deepEqual(statusFromResult("own-network", "own_network_status", true, { surface: { kind: "own-network", data: { at: 7 } } }), { kind: "own-network", id: "own-network-7", title: "My Tailscale network", data: '{"at":7}' });
  assert.equal(statusFromResult("app-updates", "autonomy_status", true, at), undefined);
  assert.equal(statusFromResult("autonomy", "app_update_status", true, at), undefined);
  assert.equal(statusFromResult("autonomy", "autonomy_status", true, { surface: { kind: "autonomy", data: { at: "x" } } }), undefined);
  assert.equal(statusFromResult("stale-move", "stale_move_status", true, { surface: { kind: "stale-move", data: { at: 1.4 } } })?.id, "stale-move-1");
  assert.equal(statusFromResult("dispatcher", "dispatcher_status", true, { surface: { kind: "dispatcher", data: { at: 9 } } })?.title, "Task dispatcher");
  assert.equal(statusFromResult("agent-board", "agent_board_status", true, { surface: { kind: "agent-board", data: { at: 3 } } })?.title, "All agents");
  assert.equal(statusFromResult("dispatcher", "stale_move_status", true, { surface: { kind: "dispatcher", data: { at: 9 } } }), undefined);
  assert.deepEqual(statusFromResult("computer-help", "computer_help_status", true, { surface: { kind: "computer-help", data: { at: 9 } } }), { kind: "computer-help", id: "computer-help-9", title: "After a Windows update", data: JSON.stringify({ at: 9 }) });
  assert.deepEqual(statusFromResult("schedule", "schedule_status", true, { surface: { kind: "schedule", data: { at: 5 } } }), { kind: "schedule", id: "schedule-5", title: "Autonomous work hours", data: JSON.stringify({ at: 5 }) });
  assert.deepEqual(statusFromResult("schedule", "schedule_status", true, { surface: { kind: "schedule", data: { at: 5, which: "quiet" } } }), { kind: "schedule", id: "schedule-quiet-5", title: "Quiet hours", data: JSON.stringify({ at: 5, which: "quiet" }) });
  assert.equal(statusFromResult("schedule", "schedule_status", true, { surface: { kind: "schedule", data: { at: 5, which: "bogus" } } })?.data, JSON.stringify({ at: 5 }));
  for (const [id, tool] of [["app-updates", "app_update_status"], ["autonomy", "autonomy_status"], ["stale-move", "stale_move_status"], ["limit-fallback", "limit_fallback_status"], ["dispatcher", "dispatcher_status"], ["agent-board", "agent_board_status"], ["logs", "logs_status"], ["schedule", "schedule_status"], ["stuck-stop", "stuck_stop_status"], ["step-permissions", "step_permissions_status"], ["autonomy-budget", "autonomy_budget_status"], ["light-jobs", "light_jobs_status"], ["sites", "sites_status"]]) {
    const s = BUILT_IN.find((x) => x.id === id)!;
    assert.deepEqual([s.kinds, s.tools, s.phone, typeof s.card], [[id], [tool], "view+ask", "function"]);
  }
});

test("rankedWaiting: only placed tasks, rank 1 first, at most max", () => {
  const r = (id: string, rank?: number) => ({ id, ...(rank ? { order: { rank } } : {}) });
  assert.deepEqual(rankedWaiting([r("c", 3), r("x"), r("a", 1), r("b", 2)], 2).map((t) => t.id), ["a", "b"]);
  assert.deepEqual(rankedWaiting([r("x")], 5), []);
  assert.deepEqual(rankedWaiting([r("a", 1)], -1), []);
});

test("the four states", () => {
  assert.equal(loadState(null, "", false), "loading");
  assert.equal(loadState(null, "down", false), "error");
  assert.equal(loadState({}, "down", false), "done", "an old answer stays while a refresh fails");
  assert.equal(loadState({}, "", true), "empty");
});

test("a rollback shows for 14 days", () => {
  const r = { from: "0.6.2", to: "0.6.1", at: 1000, reason: "crash", reinstalled: true };
  assert.equal(recentRollback(r, 1000 + ROLLBACK_SHOW_MS - 1), r);
  assert.equal(recentRollback(r, 1000 + ROLLBACK_SHOW_MS), undefined);
  assert.equal(recentRollback(undefined, 0), undefined);
});

test("the four counts, the rule and the release line", () => {
  const pr = (stage: AutonomyPr["stage"], ci: AutonomyPr["ci"]) => ({ stage, ci }) as AutonomyPr;
  assert.deepEqual(autonomyCounts([pr("needs-roee", "success"), pr("watching", "pending"), pr("merged", "pending"), pr("closed", "failure")]), { open: 2, ci: 1, merged: 1, waiting: 1 });
  assert.match(autoMergeRule({ ...AUTONOMY_DEFAULTS, autoMerge: true }).en, /≤8 files, ≤300 lines/);
  assert.match(autoMergeRule({ ...AUTONOMY_DEFAULTS, autoMerge: false }).he, /כבוי/);
  const base = { settings: AUTONOMY_DEFAULTS, mergedSinceRelease: 3 };
  assert.equal(releaseLine(base).en, "Self-release: Dry run · 3 merged since the last release");
  assert.equal(releaseLine({ ...base, releaseHold: "0.6.2 rolled back" }).en, "Self-release: Dry run · On hold: 0.6.2 rolled back");
  assert.equal(releaseLine({ ...base, settings: { ...AUTONOMY_DEFAULTS, release: "off" } }).en, "Self-release: Off");
  assert.equal(releaseLine({ ...base, plan: { result: "dry-run", version: "0.6.9" } as never }).en, "Self-release: Dry run · Dry run: would release 0.6.9");
});

test("whyWords: 'no review' is a plain sentence in both languages (waiting, or none answered); other reasons stay as they are", () => {
  assert.match(whyWords("no review", 0).en, /Waiting for a model's review/);
  assert.match(whyWords("no review", 1).he, /מחכה לסקירה/);
  assert.match(whyWords("no review", 3).en, /No model answered after 3 tries/);
  assert.deepEqual(whyWords("reviewer: doubtful — changes the retry limit"), { he: "reviewer: doubtful — changes the retry limit", en: "reviewer: doubtful — changes the retry limit" });
  assert.equal(staleCount([{ stale: true }, {}, { stale: true }] as AutonomyPr[]), 2);
});

test("policyLine: the repository's automerge.yml in one line, or why it stopped auto-merge (r-20261205-66)", () => {
  assert.equal(policyLine(undefined), undefined);
  const p = { file: ".kesher/automerge.yml", maxFiles: 5, maxLines: 150, allowedPaths: ["apps/web/src/", "docs/"], forbiddenPaths: ["*.lock"] };
  assert.match(policyLine(p)!.en, /≤5 files, ≤150 lines, only in apps\/web\/src\/, docs\/, not in \*\.lock\. The stricter/);
  assert.match(policyLine(p)!.he, /עד 5 קבצים ו-150 שורות/);
  assert.match(policyLine({ ...p, allowedPaths: ["a", "b", "c", "d", "e", "f"] })!.en, /d \+2/);
  assert.match(policyLine({ ...p, error: "unknown key \"x\"" })!.en, /could not be read .*stopped/);
});
