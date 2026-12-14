import { test } from "node:test";
import assert from "node:assert/strict";
import { rmSync } from "node:fs";
import { isStuckNote } from "@kesher/shared";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import type { TaskInboxDeps } from "./inbox-runner.js";
import { TASK, inboxFor, setup, syncAndRun } from "./inbox-test-kit.js";

/**
 * A coder that edits one file, takes one step and then hangs; while it hangs the test clock jumps `jump` minutes every
 * few milliseconds (so the guard sees a stall, then the rescue's second window, then the stop), until it is stopped.
 */
function stuckCoder(skew: { ms: number }, jump = 6) {
  let runs = 0;
  const coder: NonNullable<TaskInboxDeps["coder"]> = {
    ready: () => true,
    models: async () => ["opencode-go/mimo-v2.6-flash", "opencode-go/mimo-v2.6-pro"],
    free: {},
    run: async ({ worktree, signal, onStep }) => {
      runs++;
      writeFileSync(join(worktree, "apps", "a.ts"), `export const a = ${runs + 20};\n`);
      onStep(1, { tool: "read", args: "a" });
      const tick = setInterval(() => void (skew.ms += jump * 60_000), 5);
      try {
        await new Promise<never>((_, rej) => signal.addEventListener("abort", () => rej(new Error("stopped")), { once: true }));
      } finally {
        clearInterval(tick);
      }
      return { text: "" };
    },
  };
  return { coder, runs: () => runs };
}

/**
 * "Stop what is stuck" end to end (WORK_LIST item 09): a fake coder that takes one step and then hangs, a clock that
 * jumps past the window, the real run guard and `finish`. A first stop puts the task back to `waiting` with the stuck
 * note; a second stop leaves it failed for review; with the switch off the old limit's wording is used instead.
 */

test("stuck stop: no progress puts the task back once, the second time it stays for review, and the note says why", async () => {
  const { root, repo } = await setup({ "c-20261210-01": TASK("c-20261210-01", "opencode") });
  const skew = { ms: 0 };
  const g = stuckCoder(skew);
  const heard: string[] = [];
  const { inbox } = inboxFor(repo, root, g.coder, { handoff: false, stuckStop: { minutes: 5 } }, () => Date.now() + skew.ms, { watchEveryMs: 5, onStuckStop: (r) => void heard.push(`${r.kind}:${r.ref}:${r.minutes}:${r.outcome}`) });
  try {
    // The queue loop takes the task again at once after the first stop, so one pass shows both stops.
    await syncAndRun(inbox);
    await inbox.idle();
    const t = await inbox.task("c-20261210-01");
    assert.equal(g.runs(), 2, "the first stop put it back in the queue and it ran again");
    assert.equal(t.stuckStops, 2);
    assert.ok(t.status === "failed" || t.status === "partial", `the second stop leaves it for review: ${t.status}`);
    assert.ok(isStuckNote(t.note ?? ""), t.note);
    assert.match(t.note ?? "", /5 min, a second time\. Marked failed for your review/);
    // Each stop is heard once (stuck-stops.ts records it): the first went back to the queue, the second waits.
    assert.deepEqual(heard, ["task:c-20261210-01:5:requeue", "task:c-20261210-01:5:waits"]);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("stuck stop: switched off, a stall is stopped by the older limit and never counted as a stuck stop", async () => {
  const { root, repo } = await setup({ "c-20261210-02": TASK("c-20261210-02", "opencode") });
  const skew = { ms: 0 };
  const g = stuckCoder(skew);
  const { inbox } = inboxFor(repo, root, g.coder, { handoff: false, stuckStop: { enabled: false } }, () => Date.now() + skew.ms, { watchEveryMs: 5 });
  try {
    await syncAndRun(inbox);
    const t = await inbox.task("c-20261210-02");
    assert.equal(t.stuckStops ?? 0, 0);
    assert.match(t.note ?? "", /no progress for 10 minutes\./, "the older limit's own wording");
    assert.doesNotMatch(t.note ?? "", /back to the queue|Marked failed for your review/);
    assert.notEqual(t.status, "running");
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

// A guard only: here the "not the same executor a third time" rule would also stop the handoff. On the PC (13.12) the
// chain alternated OpenCode's free and paid models, and a task failed for review ran a third and fourth time.
test("stuck stop: with handoff on, a stuck task is never handed to the next model (second stop waits for review)", async () => {
  const { root, repo } = await setup({ "c-20261213-01": TASK("c-20261213-01", "opencode") });
  const skew = { ms: 0 };
  const g = stuckCoder(skew);
  const { inbox } = inboxFor(repo, root, g.coder, { stuckStop: { minutes: 5 } }, () => Date.now() + skew.ms, { watchEveryMs: 5 });
  try {
    await syncAndRun(inbox);
    await inbox.idle();
    const t = await inbox.task("c-20261213-01");
    assert.equal(g.runs(), 2, "one requeue, then it stops: no handoff runs");
    assert.equal(t.stuckStops, 2);
    assert.ok(t.status === "failed" || t.status === "partial", `left for review: ${t.status}`);
    assert.ok(!t.handoff, "not handed on");
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
