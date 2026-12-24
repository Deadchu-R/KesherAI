import { describe, test } from "node:test";
import assert from "node:assert/strict";
import type { InboxTaskView } from "@kesher/shared";
import { NightSelfCheck, type NightSelfCheckDeps } from "./night-self-check.js";

/** A fixed night-time clock (02:00 local). */
const NIGHT_MS = new Date(2026, 11, 20, 2, 0, 0).getTime();
const DAY_MS = new Date(2026, 11, 20, 10, 0, 0).getTime();

/** A task as the check needs it. */
function task(o: Partial<InboxTaskView> & { id: string }): InboxTaskView {
  return { title: `Task ${o.id}`, goal: "g", check: "", status: "waiting", runBy: "antigravity", executor: "antigravity", addedAt: NIGHT_MS - 60_000, ...o } as unknown as InboxTaskView;
}

/** A check over a fixed task list; the calls it makes are collected. */
function setup(tasks: InboxTaskView[], { now, ...o }: Partial<Omit<NightSelfCheckDeps, "now">> & { now?: number } = {}) {
  const calls: string[] = [];
  const list = tasks;
  const check = new NightSelfCheck({
    now: () => now ?? NIGHT_MS,
    tasks: async () => list,
    claudeIdle: async () => true,
    startOnClaude: async (id) => void calls.push(`claude:${id}`),
    moveTo: async (id, to) => void calls.push(`${to}:${id}`),
    providerOpen: () => true,
    rerun: async (id) => void calls.push(`rerun:${id}`),
    ...o,
  });
  return { check, calls, list };
}

describe("NightSelfCheck", () => {
  test("an idle Claude Code starts the waiting 0a task first", async () => {
    const { check, calls } = setup([task({ id: "t1", title: "17: tidy", category: "17" } as never), task({ id: "t2", title: "0a: autonomy", category: "0a" } as never)]);
    const acts = await check.tick();
    assert.deepEqual(calls, ["claude:t2"]);
    assert.equal(acts[0]?.kind, "started");
  });

  test("when every other provider is off or out, a task queues behind a busy Claude Code instead of waiting on an off provider", async () => {
    const quota = task({ id: "q2", status: "deferred-quota", retryAt: NIGHT_MS + 3_600_000, runBy: "opencode" });
    const { check, calls } = setup([quota], { claudeIdle: async () => false, providerOpen: (_id, to) => to === "claude" });
    await check.tick();
    assert.deepEqual(calls, ["claude:q2"]);
    const none = setup([quota], { claudeIdle: async () => false, providerOpen: () => false });
    await none.check.tick();
    assert.deepEqual(none.calls, []);
  });

  test("a stuck executor is released and shows in the night report", async () => {
    const { check } = setup([], { releaseBusy: async () => ["OpenCode was stuck as busy on t9 (failed); released"] });
    const acts = await check.tick();
    assert.equal(acts[0]?.kind, "released");
    assert.match(await check.report(), /Released \(1\):\n- \d\d:\d\d OpenCode was stuck as busy on t9/);
  });

  test("it does nothing by day, when off, or when Claude Code is busy", async () => {
    const day = setup([task({ id: "t1" })], { now: DAY_MS });
    assert.deepEqual(await day.check.tick(), []);
    const off = setup([task({ id: "t1" })], { enabled: () => false });
    assert.deepEqual(await off.check.tick(), []);
    const busy = setup([task({ id: "t1" })], { claudeIdle: async () => false });
    await busy.check.tick();
    assert.deepEqual(busy.calls, []);
  });

  test("a task waiting on a provider out of quota moves; a sensitive one never goes to GhostCLI", async () => {
    const quota = task({ id: "q1", status: "deferred-quota", retryAt: NIGHT_MS + 3_600_000, runBy: "opencode" });
    const open = new Set(["ghostcli", "local"]);
    const a = setup([quota], { claudeIdle: async () => false, providerOpen: (_id, to) => to === "ghostcli" });
    await a.check.tick();
    assert.deepEqual(a.calls, ["ghostcli:q1"]);
    const b = setup([quota], { claudeIdle: async () => false, providerOpen: (_id, to) => open.has(to), sensitive: () => true });
    await b.check.tick();
    assert.deepEqual(b.calls, []);
  });

  test("a security or private-data task stuck on quota goes only to Claude Code", async () => {
    const quota = task({ id: "s1", status: "deferred-quota", retryAt: NIGHT_MS + 3_600_000, runBy: "ghostcli" });
    const others = setup([quota], { providerOpen: (_id, to) => to !== "claude", claudeIdle: async () => false, sensitive: () => true });
    await others.check.tick();
    assert.deepEqual(others.calls, [], "never OpenCode Go, Codex or another service");
    const busy = setup([quota], { providerOpen: () => true, claudeIdle: async () => false, sensitive: () => true });
    await busy.check.tick();
    assert.deepEqual(busy.calls, ["claude:s1"], "queued behind a busy Claude Code");
  });

  test("a task that waited hours for Run on Antigravity moves to an open provider", async () => {
    const { check, calls } = setup([task({ id: "r1", addedAt: NIGHT_MS - 3 * 3_600_000 })], { claudeIdle: async () => false, providerOpen: (_id, to) => to === "opencode" });
    await check.tick();
    assert.deepEqual(calls, ["opencode:r1"]);
  });

  test("a task that failed on a test approval is re-run once only", async () => {
    const failed = task({ id: "f1", status: "failed", lastFail: { at: NIGHT_MS, status: "failed", note: "test command needs approval" } });
    const { check, calls } = setup([failed], { claudeIdle: async () => false });
    await check.tick();
    await check.tick();
    assert.deepEqual(calls, ["rerun:f1"]);
  });

  test("a task that disappears from the inbox is restored", async () => {
    const t = task({ id: "gone", runBy: "claude" });
    const { check, calls, list } = setup([t], { claudeIdle: async () => false, restore: async (x) => void calls.push(`restore:${x.id}`) });
    await check.tick();
    list.length = 0;
    await check.tick();
    assert.deepEqual(calls, ["restore:gone"]);
  });

  test("the report is one short text with what happened", async () => {
    const { check } = setup([task({ id: "t1", title: "0a: x", category: "0a" } as never)]);
    await check.tick();
    const text = await check.report();
    assert.match(text, /Started \(1\)/);
    assert.match(text, /t1/);
    assert.ok(text.length < 1200);
  });

  test("the report lists tasks that belong to no WORK_LIST item; no list, no lines", async () => {
    const tasks = [task({ id: "r-20261221-01", title: "loose" }), task({ id: "r-20261221-02", title: "named" })];
    const { check } = setup(tasks, { workList: async () => "## 0a\n- ⬜ An item about r-20261221-02.\n" });
    const text = await check.report();
    assert.match(text, /Not in WORK_LIST \(1\):\n- r-20261221-01 loose/);
    const none = setup(tasks, { workList: async () => undefined });
    assert.doesNotMatch(await none.check.report(), /Not in WORK_LIST/);
  });

  test("the report lists failed and partial tasks kept on the board, with their reason", async () => {
    const { check } = setup([task({ id: "r-1", status: "failed", note: "The check failed twice.", endedAt: NIGHT_MS - 3_600_000 }), task({ id: "r-2", status: "partial", note: "Half done.", endedAt: NIGHT_MS - 60_000 }), task({ id: "r-3", status: "done", endedAt: NIGHT_MS - 60_000 }), task({ id: "r-4", status: "failed", note: "old", endedAt: NIGHT_MS - 48 * 3_600_000 })]);
    const text = await check.report();
    assert.match(text, /Failed or partial, kept on the board \(2\)/);
    assert.match(text, /r-1 failed: .* — The check failed twice\./);
    assert.match(text, /r-2 partial: .* — Half done\./);
    assert.doesNotMatch(text, /r-3|r-4/);
  });
});

describe("NightSelfCheck out of order", () => {
  test("the report lists uncategorised and out-of-order tasks (at most 10)", async () => {
    const tasks = [task({ id: "w1", title: "0a: wait", category: "0a", status: "waiting" } as never), task({ id: "r1", title: "1: run", category: "1", status: "running" } as never), task({ id: "n1", title: "no number" })];
    const { check } = setup(tasks, { enabled: () => false });
    const text = await check.report();
    assert.match(text, /Out of order \/ no category \(2\)/);
    assert.match(text, /r1 \(running 1, 0a waits\)/);
    assert.match(text, /n1 \(no category\)/);
  });
});
