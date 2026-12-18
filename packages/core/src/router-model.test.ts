/**
 * Model-based tests for the task router (cat 15, tear trial): random runs of moves, pulls, refusals and limit answers,
 * each step checked against a plain model. Covers provider fallback (moves record where a task came from), the
 * concurrency caps (GhostCLI lanes and rests), quota and limit readings, and "no bounce back" (a task that left a
 * provider is never pulled back to it by a free lane). Replay one run: `MODEL_SEED=7`.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { isTaskSensitivity } from "@kesher/shared";
import { CODEX_PULL_FROM, GHOSTCLI_MAX_LANES, codexMayPull, ghostcliBusyWait, ghostcliErrorClass, ghostcliLanes, ghostcliMayPull, quotaUntil } from "./inbox-runner.js";
import { int, pick, rng, seeds, type Rand } from "./model-check.js";

type Task = Parameters<typeof codexMayPull>[0];
type MovedFrom = NonNullable<Task["movedFrom"]>;

const EXECUTORS = ["ghostcli", "codex", "opencode", "gemini-code", "claude", "opus", "local", "antigravity"] as const;
const STATUSES = ["waiting", "deferred-quota", "queued", "running", "done", "failed"] as const;
const HOUR = 3_600_000;

/** A random task: mostly a small code task that a relay may get, sometimes one that some gate must refuse. */
function randomTask(r: Rand, id: string): Task {
  const runBy = pick(r, EXECUTORS);
  return {
    id,
    kind: r() < 0.15 ? "research" : "code",
    risk: r() < 0.1 ? "high" : "medium",
    runBy,
    executor: r() < 0.8 ? runBy : pick(r, EXECUTORS),
    status: pick(r, STATUSES),
    allowedPaths: ["apps/**"],
    title: "Add a button",
    goal: "Add a clear button.",
    check: "git status",
    maxFiles: 5,
    ...(r() < 0.1 ? { onlyThis: true } : {}),
    ...(r() < 0.1 ? { sensitivity: { level: "sensitive", reasons: ["a name"] } } : {}),
  } as unknown as Task;
}

/**
 * A move the way the fallback writes it (inbox-runner.ts `moveForQuota`): the provider it leaves becomes `from`, the
 * older ones stay in `via` (at most 6, without the one it leaves).
 */
function move(t: Task, to: string, now: number): void {
  const from = t.runBy;
  const via = [...new Set([...(t.movedFrom?.via ?? []), ...(t.movedFrom ? [t.movedFrom.from] : [])])].filter((x) => x !== from).slice(-6);
  t.movedFrom = { from, at: now, ...(via.length ? { via } : {}) } as MovedFrom;
  (t as { runBy: string }).runBy = to;
  (t as { status: string }).status = "waiting";
}

const sensitive = (t: Task) => isTaskSensitivity(t.sensitivity) && t.sensitivity.level === "sensitive";

test("model: pull gates never bounce a task back, and take only what the model allows", () => {
  /** Pulls that happened, and refusals only because the task had left that provider (a run must reach both). */
  const seen = new Set<string>();
  const all = seeds();
  for (const seed of all) {
    const r = rng(seed);
    let now = Date.UTC(2026, 11, 15, 22, 0);
    const tasks = Array.from({ length: 8 }, (_, i) => randomTask(r, `t${i}`));
    /** The model: the providers each task has left. */
    const left = new Map(tasks.map((t) => [t.id, new Set<string>()]));
    const busy = new Set<string>();
    for (let step = 0; step < 300; step++) {
      const t = pick(r, tasks);
      const at = `seed ${seed} step ${step} task ${t.id}`;
      const action = pick(r, ["fallback", "pull-ghostcli", "pull-codex", "start", "end", "status", "time"] as const);
      if (action === "fallback") {
        if (busy.has(t.id)) continue;
        const to = pick(r, EXECUTORS.filter((e) => e !== t.runBy));
        left.get(t.id)!.add(t.runBy);
        move(t, to, now);
      } else if (action === "pull-ghostcli") {
        const got = ghostcliMayPull(t, busy);
        const want = !busy.has(t.id) && !left.get(t.id)!.has("ghostcli") && (t.status === "waiting" || t.status === "deferred-quota") && (t.runBy === "opencode" || t.runBy === "gemini-code") && t.kind !== "research" && !(t.onlyThis && t.executor !== "ghostcli") && t.risk !== "high" && !sensitive(t);
        assert.equal(got, want, `${at}: ghostcliMayPull ${JSON.stringify(t)}`);
        if (!got && left.get(t.id)!.has("ghostcli") && (t.runBy === "opencode" || t.runBy === "gemini-code")) seen.add("no-bounce-ghostcli");
        if (got) {
          seen.add("pull-ghostcli");
          left.get(t.id)!.add(t.runBy);
          move(t, "ghostcli", now);
        }
      } else if (action === "pull-codex") {
        const got = codexMayPull(t, busy, r() < 0.5, now);
        if (got) {
          // Codex's own content rules are their own tests (inbox-codex.test.ts); here only what the model knows.
          assert.ok(!left.get(t.id)!.has("codex"), `${at}: pulled back to Codex, which it left`);
          assert.ok(!busy.has(t.id) && CODEX_PULL_FROM.includes(t.runBy), `${at}: busy or not a pull queue`);
          assert.ok(t.status === "waiting" || (t.status === "queued" && t.runBy === "local") || (t.status === "deferred-quota" && (t.retryAt ?? 0) <= now), `${at}: not ready`);
          assert.ok(t.kind !== "research" && t.risk !== "high" && !sensitive(t) && !(t.onlyThis && t.executor !== "codex"), `${at}: a task Codex must not take`);
          seen.add("pull-codex");
          left.get(t.id)!.add(t.runBy);
          move(t, "codex", now);
        }
      } else if (action === "start") {
        busy.add(t.id);
      } else if (action === "end") {
        busy.delete(t.id);
      } else if (action === "status") {
        (t as { status: string }).status = pick(r, STATUSES);
        if (t.status === "deferred-quota") (t as { retryAt?: number }).retryAt = now + int(r, -2, 2) * HOUR;
      } else {
        now += int(r, 1, 120) * 60_000;
      }
    }
  }
  if (all.length > 1) assert.deepEqual([...seen].sort(), ["no-bounce-ghostcli", "pull-codex", "pull-ghostcli"]);
});

/** Error texts with the class and reset the model expects. */
function randomError(r: Rand): { msg: string; cls: string; resetMin?: number } {
  const h = int(r, 0, 5);
  const m = int(r, 0, 59);
  const reset = h || m ? h * 60 + m : 60;
  return pick(r, [
    { msg: "429 Too many simultaneous requests", cls: "concurrency" },
    { msg: "Error: concurrent limit reached, one request at a time", cls: "concurrency" },
    { msg: `You exceeded your current quota. Please retry in ${h}h${m}m.`, cls: "quota", resetMin: reset },
    { msg: `Usage limit reached. Try again in ${h} hours ${m} minutes`, cls: "quota", resetMin: reset },
    { msg: "RESOURCE_EXHAUSTED: quota", cls: "quota", resetMin: 60 },
    { msg: "502 Bad Gateway: upstream rejected, retry shortly", cls: "provider-5xx" },
    { msg: "<!DOCTYPE html><html><body>error</body></html>", cls: "provider-5xx" },
    { msg: "TypeError: cannot read properties of undefined", cls: "other" },
  ]);
}

test("model: GhostCLI lanes, rests and limit readings follow refusals and answers", () => {
  const waitsMin = [0, 5, 15, 30, 60, 120];
  for (const seed of seeds()) {
    const r = rng(seed);
    let now = Date.UTC(2026, 11, 15, 22, 0);
    const parallel = r() < 0.2 ? undefined : int(r, -1, 6);
    // The model: refusals in a row, the one-lane hour, and the rest.
    let refusals = 0;
    let serialUntil = 0;
    let restUntil = 0;
    for (let step = 0; step < 300; step++) {
      const at = `seed ${seed} step ${step}`;
      const e = randomError(r);
      const ok = r() < 0.3;
      if (ok) refusals = 0;
      else {
        assert.equal(ghostcliErrorClass(e.msg, false), e.cls, `${at}: class of ${e.msg}`);
        if (e.cls === "concurrency") {
          refusals++;
          serialUntil = now + HOUR;
          const wait = ghostcliBusyWait(refusals);
          assert.equal(wait, waitsMin[Math.min(refusals, waitsMin.length) - 1]! * 60_000, `${at}: rest after ${refusals} refusals`);
          restUntil = Math.max(restUntil, now + wait);
        } else if (e.resetMin !== undefined) {
          assert.equal(quotaUntil(e.msg, now).until, now + e.resetMin * 60_000, `${at}: reset of ${e.msg}`);
        }
      }
      const lanes = ghostcliLanes(parallel, serialUntil, now);
      const want = serialUntil > now ? 1 : Math.min(GHOSTCLI_MAX_LANES, Math.max(1, Math.round(parallel ?? 3)));
      assert.equal(lanes, want, `${at}: lanes (parallel ${parallel})`);
      assert.ok(lanes >= 1 && lanes <= GHOSTCLI_MAX_LANES, `${at}: lanes within the cap`);
      assert.ok(restUntil - now <= 120 * 60_000, `${at}: a rest never longer than 2 hours`);
      now += int(r, 1, 90) * 60_000;
    }
  }
});

// Findings of the model runs (cat 15, 18.12), kept as todo tests: they show the bug and do not fail CI until fixed.

test("finding: a reset given in milliseconds reads as minutes", { todo: "quotaUntil reads 'try again in 820ms' as 820 minutes (13.7 hours)" }, () => {
  const now = 0;
  assert.ok(quotaUntil("Rate limit reached. Please try again in 820ms.", now).until <= now + 60 * 60_000);
});

test("finding: a reset given with a fraction loses it", { todo: "quotaUntil reads 'try again in 1.5h' as 5 hours" }, () => {
  assert.equal(quotaUntil("Rate limit reached. Please try again in 1.5h.", 0).until, 90 * 60_000);
});

test("finding: a move to Claude forgets the providers it left before, so Codex can pull it back", { todo: "inbox-runner.ts moveToClaude writes movedFrom without via" }, () => {
  const t = randomTask(rng(1), "b1");
  Object.assign(t, { kind: "code", risk: "medium", runBy: "codex", executor: "codex", status: "waiting" });
  delete (t as { onlyThis?: boolean }).onlyThis;
  delete (t as { sensitivity?: unknown }).sensitivity;
  move(t, "claude", 0);
  // Claude Code's quota guard hands it to Claude's own agent; moveToClaude writes only { from, at }.
  (t as { runBy: string }).runBy = "opus";
  t.movedFrom = { from: "claude", at: 1 } as MovedFrom;
  assert.equal(codexMayPull(t, new Set(), false, 2), false, "it left Codex already");
});
