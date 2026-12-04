import assert from "node:assert/strict";
import { test } from "node:test";
import type { ChatCodeSeen, InboxTaskView } from "@kesher/shared";
import { buildChatCodeView, checkChatCodeFields, validChatPath } from "./chat-code-view.js";

const NOW = 1_000_000_000_000;
const task = (over: Record<string, unknown> = {}): InboxTaskView => ({ id: "t-1", title: "Fix the label", goal: "Change the button label.", executor: "auto", kind: "code", risk: "low", from: "roee", base: "origin/main", allowedPaths: ["apps/web/src/list.ts"], forbiddenPaths: [], check: "", maxMinutes: 20, maxFiles: 1, status: "waiting", runBy: "claude", branch: "claude/t-1-fix", addedAt: NOW - 1000, ...over }) as InboxTaskView;
const view = (tasks: InboxTaskView[], seen: Record<string, ChatCodeSeen> = {}) => buildChatCodeView({ tasks, seen, on: true, used: 2, dailyCap: 60, now: NOW });

test("an eligible waiting task is listed as waiting; an ineligible one is not", () => {
  const v = view([task(), task({ id: "t-2", risk: "high" }), task({ id: "t-3", kind: "research" })]);
  assert.deepEqual(v.tasks.map((t) => [t.id, t.state]), [["t-1", "waiting"]]);
});

test("states: reserved with the lease end, diff, checks, pushed, refused, failed", () => {
  const seen = { F: { at: NOW - 5000, event: "leased", id: "r-1", until: NOW + 3_600_000 } } as Record<string, ChatCodeSeen>;
  const v = view(
    [
      task({ id: "r-1", runBy: "gemini-chat", chat: { agent: "F", tries: 0, was: "claude" }, branch: "gem/r-1-x" }),
      task({ id: "d-1", runBy: "gemini-chat", status: "running", chat: { tries: 0, was: "claude" } }),
      task({ id: "c-1", runBy: "gemini-chat", status: "running", checks: [{ name: "lint", ok: true, note: "" }, { name: "tests", ok: false, note: "" }], chat: { tries: 0, was: "claude" } }),
      task({ id: "p-1", runBy: "gemini-chat", status: "done", pushed: true, endedAt: NOW - 10, branch: "gem/p-1-x", chat: { tries: 0, was: "claude" } }),
      task({ id: "x-1", runBy: "gemini-chat", chat: { tries: 1, reason: "The diff does not apply.", was: "claude" } }),
      task({ id: "f-1", runBy: "gemini-chat", status: "failed", endedAt: NOW - 10, note: "refused twice", chat: { tries: 2, was: "claude" } }),
    ],
    seen,
  );
  assert.deepEqual(v.tasks.map((t) => [t.id, t.state]), [["c-1", "checks"], ["d-1", "diff"], ["r-1", "reserved"], ["x-1", "refused"], ["p-1", "pushed"], ["f-1", "failed"]]);
  assert.equal(v.tasks.find((t) => t.id === "r-1")?.until, NOW + 3_600_000);
  assert.deepEqual(v.tasks.find((t) => t.id === "c-1")?.checks, { ok: 1, total: 2 });
  assert.equal(v.tasks.find((t) => t.id === "x-1")?.reason, "The diff does not apply.");
});

test("a finished task older than a week and a finished task no chat touched are not listed", () => {
  const v = view([task({ id: "o-1", runBy: "gemini-chat", status: "done", pushed: true, endedAt: NOW - 8 * 86_400_000, chat: { tries: 0, was: "claude" } }), task({ id: "n-1", status: "done", pushed: true, endedAt: NOW })]);
  assert.equal(v.tasks.length, 0);
});

test("agents: E to H always, never / idle / holding, and any other letter that was seen", () => {
  const seen = { E: { at: NOW - 60_000, event: "idle" }, F: { at: NOW - 1000, event: "leased", id: "r-1", until: NOW + 1000 }, A: { at: NOW, event: "idle" } } as Record<string, ChatCodeSeen>;
  const v = view([task({ id: "r-1", runBy: "gemini-chat", chat: { agent: "F", tries: 0, was: "claude" } })], seen);
  assert.deepEqual(v.agents.map((a) => [a.letter, a.state]), [["A", "idle"], ["E", "idle"], ["F", "holding"], ["G", "never"], ["H", "never"]]);
  assert.equal(v.agents.find((a) => a.letter === "F")?.taskId, "r-1");
  assert.equal(v.agents.find((a) => a.letter === "E")?.lastSeenAt, NOW - 60_000);
});

test("the list is cut and the rest is counted", () => {
  const many = Array.from({ length: 45 }, (_, i) => task({ id: `m-${i}` }));
  const v = view(many);
  assert.equal(v.tasks.length, 40);
  assert.equal(v.more, 5);
});

test("the add form: same eligibility as kesher_next_code, with a reason in both languages", () => {
  const ok = { title: "T", goal: "G", check: "pnpm -s typecheck", paths: ["apps/web/src/list.ts"], maxFiles: 2, risk: "low" };
  assert.deepEqual(checkChatCodeFields(ok), { ok: true });
  const no = (over: Partial<typeof ok>) => checkChatCodeFields({ ...ok, ...over });
  const r = no({ risk: "high" });
  assert.ok(!r.ok && /low-risk/.test(r.why) && /סיכון נמוך/.test(r.whyHe));
  assert.ok(!no({ maxFiles: 9 }).ok);
  assert.ok(!no({ paths: [] }).ok);
  assert.ok(!no({ paths: ["../x"] }).ok);
  assert.ok(!no({ paths: ["/etc/passwd"] }).ok);
  assert.ok(!no({ paths: ["apps/hub/src/mcp.ts"] }).ok);
  assert.ok(!no({ paths: ["packages/core/src/auth.ts"] }).ok);
  assert.ok(!no({ title: " " }).ok);
  assert.ok(!no({ check: "echo `x`" }).ok);
  assert.ok(!no({ goal: "Update the connector text" }).ok);
});

test("validChatPath", () => {
  for (const p of ["a/b.ts", "apps/web/**", "a_b-c@1+2.ts"]) assert.ok(validChatPath(p), p);
  for (const p of ["", "..", "a/../b", "/a", "C:/a", "a b", ".git/config", "a//b", "a\\b", "~/x"]) assert.ok(!validChatPath(p), p);
});
