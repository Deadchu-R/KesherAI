import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { TaskInbox, type RunCmd } from "./inbox-runner.js";

/**
 * "Already built" (markBuilt): a task whose feature is found in the code ends as done without a run, with an
 * optional note; a running or ended task is refused. The queue file is seeded directly (no git needed).
 */

const NOT_GIT: RunCmd = async () => ({ code: 1, out: "not in tests" });

const task = (id: string, status: string, extra: Record<string, unknown> = {}) => ({
  id, title: `Task ${id}`, executor: "opencode", risk: "low", from: "claude", base: "origin/main", allowedPaths: [], forbiddenPaths: [], check: "",
  maxMinutes: 0, maxFiles: 5, goal: "g", status, runBy: "opencode", branch: `ocgo/${id}`, resultWritten: true, ...extra,
});

function inboxWith(tasks: unknown[]) {
  const root = mkdtempSync(join(tmpdir(), "kesher-built-"));
  writeFileSync(join(root, "inbox.json"), JSON.stringify({ tasks, today: { date: "", used: 0 } }));
  const inbox = new TaskInbox({
    settings: () => ({ enabled: false, repo: "", branch: "kesher-inbox" }),
    file: join(root, "inbox.json"),
    git: NOT_GIT,
    run: NOT_GIT,
    startAgent: () => Promise.reject(new Error("nothing starts here")),
    notify: () => undefined,
    busy: async () => ({ free: true, reasons: [] }),
    now: () => 5_000,
  });
  return { inbox, root };
}

test("already built: a waiting or failed task ends as done with the note; it counts as done, not failed", async () => {
  const { inbox, root } = inboxWith([task("c-1", "waiting"), task("c-2", "failed", { summary: "broke" })]);
  try {
    const a = await inbox.markBuilt("c-1", "  commit 35a18b84\n");
    assert.deepEqual([a.status, a.built, a.note, a.endedAt], ["done", { at: 5_000, note: "commit 35a18b84" }, "Already built: commit 35a18b84", 5_000]);
    const b = await inbox.markBuilt("c-2");
    assert.deepEqual([b.status, b.built, b.note], ["done", { at: 5_000 }, "Already built."]);
    const tasks = await inbox.list();
    assert.equal(tasks.filter((t) => t.status === "done").length, 2);
    assert.equal(tasks.filter((t) => t.status === "failed").length, 0);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("already built: an ended task is refused (a running one is refused too: \"Stop it first.\")", async () => {
  // A seeded "running" task is back in line after the load (a restart), so only the ended ones are seeded here.
  const { inbox, root } = inboxWith([task("c-4", "done"), task("c-5", "skipped")]);
  try {
    await assert.rejects(inbox.markBuilt("c-4"), /already ended/);
    await assert.rejects(inbox.markBuilt("c-5"), /already ended/);
    assert.equal((await inbox.task("c-4")).built, undefined);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
