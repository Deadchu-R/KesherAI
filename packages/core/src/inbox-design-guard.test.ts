import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { TaskInbox } from "./inbox-runner.js";

/** A design task is never failed by a code executor's guard: the load puts it back to waiting; a repeated title returns the first task. */

function inboxIn(root: string): TaskInbox {
  return new TaskInbox({
    settings: () => ({ enabled: true, repo: root, branch: "kesher-inbox", dailyCap: 10 }),
    file: join(root, "inbox.json"),
    git: async () => ({ code: 1, out: "not in tests" }),
    run: async () => ({ code: 1, out: "not in tests" }),
    startAgent: () => Promise.reject(new Error("no agent here")),
    notify: () => undefined,
    busy: async () => ({ free: true, reasons: [] }),
  });
}

test("a design task failed by the Gemini code guard goes back to waiting on load", async () => {
  const root = mkdtempSync(join(tmpdir(), "kesher-design-guard-"));
  try {
    const base = { title: "Board", executor: "gemini-code", risk: "medium", size: "S", from: "roee", base: "origin/main", allowedPaths: [], forbiddenPaths: [], check: "", maxMinutes: 10, maxFiles: 5, goal: "x" };
    const guard = "Not sent to Gemini code: only low-risk tasks go to services that may train.";
    const tasks = [
      { ...base, id: "r-1", kind: "design", status: "failed", endedAt: 5, note: guard },
      { ...base, id: "r-2", status: "failed", endedAt: 5, note: guard },
    ];
    writeFileSync(join(root, "inbox.json"), JSON.stringify({ tasks, today: { date: "", used: 0 } }));
    const inbox = inboxIn(root);
    assert.equal((await inbox.task("r-1")).status, "waiting");
    assert.equal((await inbox.task("r-2")).status, "failed");
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("an add with the same title within 10 minutes returns the existing task", async () => {
  const root = mkdtempSync(join(tmpdir(), "kesher-design-dedupe-"));
  try {
    const now = Date.now();
    const old = { id: "r-1", title: "Same title", goal: "g", executor: "auto", risk: "low", status: "waiting", addedAt: now - 1000 };
    writeFileSync(join(root, "inbox.json"), JSON.stringify({ tasks: [old], today: { date: "", used: 0 } }));
    const inbox = inboxIn(root);
    const again = await inbox.add({ title: "Same title", goal: "g" });
    assert.equal(again.id, "r-1");
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
