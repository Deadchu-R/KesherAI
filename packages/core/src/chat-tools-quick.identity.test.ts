import assert from "node:assert/strict";
import { test } from "node:test";
import { readGolden, writeGolden } from "../../../tools/identity/golden.mjs";
import { quickChatTools } from "./chat-tools-quick.js";
import { resumeChatTools, runningWorkText } from "./chat-tools-resume.js";
import { cleanupText, lastCleanupText, recoverText, worktreeChatTools } from "./chat-tools-worktrees.js";
import type { AskCode } from "./quick-ask.js";
import type { ResumeItem } from "./resume-board.js";
import type { CleanupResult, RecoverResult } from "./worktree-cleanup.js";

const items: ResumeItem[] = [
  { id: "chat:a", source: "chat", ref: "a", kind: "chat", title: "תשובה", at: "2026-12-22T10:00:00.000Z" },
  { id: "chat:b", source: "chat", ref: "b", kind: "chat", title: "בדיקה", at: "2026-12-22T11:00:00.000Z", detail: "באמצע", auto: true },
  { id: "chat:c", source: "chat", ref: "c", kind: "chat", title: "Stale", at: "2026-12-22T12:00:00.000Z", detail: "" },
];
const cleanup: CleanupResult = {
  at: 1, dryRun: true, kept: 2,
  removed: [{ path: "/work/בדיקה/", branch: "task/x", reason: "merged" }, { path: "/work/empty", reason: "empty" }],
};
const last = { at: Date.UTC(2026, 11, 22, 3), removed: 3, merged: 2, empty: 1, duplicate: 0, kept: 5 };

function recovery(branch: string): RecoverResult {
  return branch === "gone"
    ? { ok: false, branch, reason: "the branch no longer exists" }
    : { ok: true, branch, path: "/work/restored", from: "remote" };
}

test("R43 chat tool identity", async () => {
  const cases: unknown[] = [
    { fn: "runningWorkText", in: [], out: runningWorkText([]) },
    { fn: "runningWorkText", in: items, out: runningWorkText(items) },
    { fn: "lastCleanupText", in: last, out: lastCleanupText(last) },
  ];
  for (const input of [cleanup, { ...cleanup, dryRun: false }, { ...cleanup, removed: [] }]) {
    cases.push({ fn: "cleanupText", in: input, out: cleanupText(input) });
  }
  for (const input of [recovery("task/x"), recovery("gone"), { ok: false, branch: "" }]) {
    cases.push({ fn: "recoverText", in: input, out: recoverText(input) });
  }

  const calls: unknown[][] = [];
  let code: AskCode | undefined;
  let board = "ready";
  let showLast = true;
  const tools = [
    ...quickChatTools({
      ask: async (input) => {
        calls.push(["ask", input]);
        return input.prefer === "ghostcli"
          ? { ok: false, error: "Daily limit reached.", ms: 1 }
          : { ok: true, text: "כן", model: "codex/demo", ms: 2 };
      },
      setModel: async (id, model) => (calls.push(["setModel", id, model]), model ? { model } : {}),
      large: async (action, end) => {
        calls.push(["large", action, end]);
        return end?.until === "0:00" ? { ok: false, text: "Already passed." } : { ok: true, text: `מצב ${action}` };
      },
    }, () => code),
    ...resumeChatTools(() => board === "absent" ? undefined : {
      list: async () => (calls.push(["list"]), { items: board === "empty" ? [] : items }),
      act: async (id, action, ctx) => (calls.push(["act", id, action, ctx]), id !== "chat:c"),
    }),
    ...worktreeChatTools({
      cleanup: async (dryRun) => (calls.push(["cleanup", dryRun]), { ...cleanup, dryRun }),
      recover: async (branch) => (calls.push(["recover", branch]), recovery(branch)),
      last: () => (calls.push(["last"]), showLast ? last : undefined),
    }),
  ];
  for (const { risk, spec } of tools) cases.push({ fn: "spec", in: spec.name, out: { risk, spec } });

  async function run(name: string, args: Record<string, unknown>, state: Record<string, unknown> = {}) {
    const tool = tools.find((tool) => tool.spec.name === name)!;
    code = state.code as AskCode | undefined;
    board = typeof state.board === "string" ? state.board : "ready";
    showLast = state.last !== false;
    const approval = tool.askFirst?.(args);
    assert.deepEqual(calls, []);
    let result: { output: string } | { error: string };
    try {
      result = await tool.run(args, undefined as never);
    } catch (error) {
      assert.ok(error instanceof Error);
      result = { error: error.message };
    }
    cases.push({ fn: name, in: { args, state }, out: { approval: approval ?? null, result, calls: calls.splice(0) } });
  }

  for (const args of [{ taskId: "r-1", model: " demo@high " }, { taskId: "r-1", model: "" },
    { taskId: "r-1" }, { taskId: "בדיקה", model: "x" }, { taskId: false, model: 0 }, { taskId: "r-1\n", model: "x" }]) {
    await run("set_task_model", args);
  }
  for (const args of [{}, { prompt: "x", prefer: "local" }, { prompt: "", prefer: "codex" },
    { prompt: "x", prefer: "codex", model: " " }, { prompt: "x", prefer: "ghostcli" },
    { prompt: "x", prefer: "Codex" }, { prompt: "x", prefer: "codex", device: "cpu" },
    { prompt: "x", prefer: "codex", schema: [] }, { prompt: "x", prefer: "codex", system: null },
    { prompt: "x", prefer: "codex", maxTokens: 0 }, { prompt: "x", prefer: "codex", think: true },
    { prompt: "x", prefer: "codex", thinkTokens: 99 }, { prompt: "x", prefer: "codex", temperature: 3 },
    { prompt: "x", prefer: "codex", timeoutSec: 9 }, { prompt: "x", prefer: "codex", device: "other" },
    { prompt: " Up or down? ", prefer: "codex", model: " demo " },
    { prompt: " בדיקה\u0000\t ", prefer: "codex", system: " Call +1 (202) 555-0100 ", maxTokens: 9999,
      schema: { type: "string" }, thinkTokens: 100, temperature: 0, timeoutSec: 10 }]) {
    await run("quick_ask", args);
  }
  await run("quick_ask", { prompt: "x", prefer: "codex" }, { code: { folder: "/work/demo", unattended: false } });
  await run("quick_ask", { prompt: "x", prefer: "codex", code: { folder: "/work/ignored" } });
  for (const args of [{}, { action: "show", hours: null }, { action: "status" }, { action: "off" }, { action: null },
    { action: "on" }, { action: "on", until: "18:00", hours: 2 }, { action: "on", until: null },
    { action: "on", hours: "2" }, { action: "on", hours: 13 }, { action: "on", hours: 2.5 },
    { action: "on", until: " 18:00 " }, { action: "on", until: "25:00" }, { action: "on", until: "0:00" }]) {
    await run("quick_large", args);
  }
  for (const args of [{}, { action: null }, { action: "wipe" }, { action: "continue", id: "chat:a" },
    { action: "continue", id: "chat:b" }, { action: "drop", id: "chat:b" }, { action: "drop", id: "chat:c" },
    { action: "drop", id: "nope" }, { action: "drop", id: ["chat:a"] }]) {
    await run("running_work", args);
  }
  await run("running_work", {}, { board: "empty" });
  await run("running_work", {}, { board: "absent" });
  for (const args of [{}, { action: "preview" }, { action: "clean" }, { action: null }, { action: "wipe" },
    { action: "recover" }, { action: "recover", branch: 42 }, { action: "recover", branch: "   " },
    { action: "recover", branch: " task/x " }, { action: "recover", branch: "gone" }]) {
    await run("worktree_cleanup", args);
  }
  await run("worktree_cleanup", {}, { last: false });

  if (process.env.KESHER_GOLDEN_WRITE === "1") writeGolden("chat_tools_quick", cases);
  assert.deepEqual(readGolden("chat_tools_quick").map((value: unknown) => JSON.stringify(value)), cases.map((value) => JSON.stringify(value)));
});
