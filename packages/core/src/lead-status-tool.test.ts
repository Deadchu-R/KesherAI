import assert from "node:assert/strict";
import { test } from "node:test";
import type { InboxTaskView } from "@kesher/shared";
import { leadStatusTools } from "./lead-status-tool.js";

const task = (o: Partial<InboxTaskView>): InboxTaskView => ({ executor: "auto", status: "waiting", title: "T", ...o }) as InboxTaskView;

test("lead_status reads the board and the approvals, answers in counts and short titles, and opens the lead surface", async () => {
  const now = Date.UTC(2026, 11, 4, 20);
  const [tool] = leadStatusTools({
    now: () => now,
    approvals: () => 2,
    tasks: async () => [
      task({ id: "a", title: "Fix <b>hub</b>", runBy: "opencode", queued: 1, goal: "secret goal text", diff: "--- a" }),
      task({ id: "b", title: "Run long", runBy: "local", status: "running", plan: [{ content: "x", status: "completed" }, { content: "y", status: "pending" }] }),
      task({ id: "c", title: "Done today", runBy: "gemini", status: "done", endedAt: now - 3_600_000 }),
      task({ id: "d", title: "Broke", runBy: "ghostcli", status: "failed", endedAt: now - 60_000 }),
    ],
  });
  assert.equal(tool!.spec.name, "lead_status");
  assert.equal(tool!.risk, "read");
  const r = (await tool!.run({}, {} as never)) as { output: string; surface: { kind: string; data: { at: number } } };
  assert.match(r.output, /Waiting: 1 \(opencode 1; next: Fix hub\)/);
  assert.match(r.output, /Running: 1 · Run long 2\/2/);
  assert.match(r.output, /Need the owner: 3 \(2 approvals/);
  assert.match(r.output, /Last 24 hours: 1 finished, 0 partly, 1 failed/);
  assert.doesNotMatch(r.output, /secret goal|--- a/);
  assert.deepEqual(r.surface, { kind: "lead-status", data: { at: now } });
});

test("lead_status still answers when the board cannot be read", async () => {
  const [tool] = leadStatusTools({ tasks: async () => Promise.reject(new Error("no repo")), approvals: () => 0 });
  const r = (await tool!.run({}, {} as never)) as { output: string };
  assert.match(r.output, /^Waiting: 0/);
});
