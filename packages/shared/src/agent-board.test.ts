import { test } from "node:test";
import assert from "node:assert/strict";
import { agentAttentionOf, agentBoardOf, agentStateTone, attentionNote, findOverlaps, globsOverlap, overlapLine, ownershipOf, type AgentTaskLike } from "./agent-board.js";

const t = (id: string, status: string, more: Partial<AgentTaskLike> = {}): AgentTaskLike => ({ id, title: `Task ${id}`, status, ...more });

test("status: one clear state per task status", () => {
  assert.deepEqual(agentAttentionOf(t("a", "running")), { state: "working" });
  assert.deepEqual(agentAttentionOf(t("a", "needs-approval")), { state: "needs-you", reason: "approval" });
  assert.deepEqual(agentAttentionOf(t("a", "partial")), { state: "needs-you", reason: "partial" });
  assert.deepEqual(agentAttentionOf(t("a", "deferred-quota")), { state: "needs-you", reason: "quota" });
  assert.equal(agentAttentionOf(t("a", "done")).state, "done");
  assert.equal(agentAttentionOf(t("a", "failed")).state, "failed");
  assert.equal(agentAttentionOf(t("a", "declined")).state, "failed");
  assert.equal(agentAttentionOf(t("a", "skipped")).state, "idle");
  assert.equal(agentAttentionOf(t("a", "waiting")).state, "queued");
  assert.equal(agentAttentionOf(t("a", "something-new")).state, "queued");
});

test("status: a live run ask or a no-progress stop needs the person; an expired ask does not", () => {
  assert.equal(agentAttentionOf(t("a", "waiting", { runAsk: { until: 2000 } }), 1000).reason, "run-ask");
  assert.equal(agentAttentionOf(t("a", "waiting", { runAsk: { until: 500 } }), 1000).state, "queued");
  assert.equal(agentAttentionOf(t("a", "queued", { stuckStops: 1 })).reason, "stuck");
});

test("tone: needs-you is warn, failed bad, working and done good", () => {
  assert.equal(agentStateTone("needs-you"), "warn");
  assert.equal(agentStateTone("failed"), "bad");
  assert.equal(agentStateTone("working"), "good");
  assert.equal(agentStateTone("queued"), "muted");
});

test("notification text: only for a task that needs you, in both languages, short", () => {
  assert.equal(attentionNote(t("a", "running"), false), null);
  const en = attentionNote(t("t9", "needs-approval", { pending: { what: "pnpm add fuse.js" } }), false)!;
  assert.match(en.title, /waits for you · t9/);
  assert.match(en.body, /Task t9 · asks you to approve a step: pnpm add fuse\.js/);
  const he = attentionNote(t("t9", "partial"), true)!;
  assert.match(he.title, /מחכה לך/);
  assert.match(he.body, /עבודה חלקית/);
  assert.ok(attentionNote(t("x", "needs-approval", { title: "y".repeat(500), pending: { what: "z".repeat(500) } }), false)!.body.length <= 160);
});

test("board: counts, needs-you rows first, and the row cap keeps the counts", () => {
  const b = agentBoardOf([t("1", "done"), t("2", "running"), t("3", "needs-approval"), t("4", "failed"), t("5", "waiting")], 0, 3);
  assert.deepEqual(b.counts, { working: 1, "needs-you": 1, done: 1, failed: 1, queued: 1, idle: 0 });
  assert.deepEqual(b.rows.map((r) => r.id), ["3", "4", "2"]);
  assert.equal(b.rows[0]!.reasonText?.en, "asks you to approve a step");
});

test("globs: same folder, parent and child meet; different folders and files do not", () => {
  assert.ok(globsOverlap("apps/web/src/**", "apps/web/src/pages/X.tsx"));
  assert.ok(globsOverlap("apps/web/src/*.tsx", "apps/web/src/a.tsx"));
  assert.ok(globsOverlap("docs/WORK_LIST.md", "docs/**"));
  assert.ok(globsOverlap("**/*.ts", "packages/core/src/x.ts"));
  assert.ok(!globsOverlap("apps/web/**", "apps/desktop/**"));
  assert.ok(!globsOverlap("docs/A.md", "docs/B.md"));
});

test("overlaps: only active tasks, smaller id first, none without ownership", () => {
  const tasks = [
    t("b", "running", { allowedPaths: ["apps/web/src/**"] }),
    t("a", "waiting", { allowedPaths: ["apps/web/src/pages/X.tsx"] }),
    t("c", "done", { allowedPaths: ["apps/web/src/**"] }),
    t("d", "running", { allowedPaths: ["packages/core/**"] }),
    t("e", "running", {}),
  ];
  const o = findOverlaps(tasks);
  assert.equal(o.length, 1);
  assert.deepEqual([o[0]!.a, o[0]!.b], ["a", "b"]);
  assert.deepEqual(o[0]!.where, ["apps/web/src/** ~ apps/web/src/pages/X.tsx"]);
  assert.equal(overlapLine("b", o, false), "May collide with a (same files)");
  assert.match(overlapLine("a", o, true), /עלול להתנגש עם b/);
  assert.equal(overlapLine("d", o, false), "");
});

test("overlaps: a whole-folder forbidden path of either task removes the clash; a pattern does not", () => {
  const mk = (forbid: string[]) => [t("a", "running", { allowedPaths: ["apps/**"], forbiddenPaths: forbid }), t("b", "queued", { allowedPaths: ["apps/web/**"] })];
  assert.equal(findOverlaps(mk([])).length, 1);
  assert.equal(findOverlaps(mk(["apps/web/**"])).length, 0);
  assert.equal(findOverlaps(mk(["**/*.test.ts"])).length, 1);
});

test("ownership: blanks and ./ are cleaned", () => {
  assert.deepEqual(ownershipOf({ allowedPaths: ["./a/**", " ", "b"], forbiddenPaths: undefined }), { allow: ["a/**", "b"], forbid: [] });
});

test("connector list line says when a task waits for you or shares files", async () => {
  const { tasksText } = await import("./connector-text.js");
  const line = tasksText([{ taskId: "a-1", title: "T", state: "running", executor: "local", attention: "needs-you", attentionReason: "approval", overlaps: ["b-2"] }]);
  assert.match(line, /a-1 \[running\] T ⚠ waits for you \(approval\) ⚠ may collide with b-2 \(local\)/);
  assert.equal(tasksText([{ taskId: "a-1", title: "T", state: "done", executor: "local", attention: "done" }]), "a-1 [done] T (local)");
});
