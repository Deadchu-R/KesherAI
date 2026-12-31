import assert from "node:assert/strict";
import { test } from "node:test";
import type { AgentTool } from "@kesher/agent";
import { readGolden, writeGolden } from "../../../tools/identity/golden.mjs";
import { stepTiersText, stepTiersTools } from "./step-tiers-tools.js";
import { stuckRecentText, stuckStopText, stuckStopTools } from "./stuck-stop-tools.js";
import type { TaskBoard } from "./task-board.js";
import { taskBoardTool } from "./task-board-tool.js";
import { manageTasksTool } from "./task-manage-tool.js";
import { watchNotifyTools } from "./watch-notify-test-tool.js";
import { whoWaitsText, whoWaitsTools } from "./who-waits-tool.js";

const at = Date.UTC(2026, 0, 1, 12, 34, 56);
const chatId = "fixture-id";
const rules = [{ key: "cmd:make build", tier: "always", at: 1 }, { key: "edit:תיקייה", tier: "blocked", at: 2 }];
const steps = [
  { kind: "chat", ref: "c1", at, title: "בדיקת צ׳אט", minutes: 15, outcome: "waits" },
  { kind: "task", ref: "t1", at: at - 61_000, title: "Build", minutes: 5, outcome: "requeue" },
];
const waits = [
  { who: "roee", what: "review", title: "Fix login", since: 1, link: "#/task-inbox/a" },
  { who: "codex", what: "task", title: "בדיקה", since: 2, link: "#/task-inbox/b" },
];
const answers = [
  { at, kind: "approve", via: "watch", ok: true, risk: "high", device: "שעון", title: "בדיקה" },
  { at: at - 100_000, kind: "deny", via: "phone", ok: false },
  { at: -61_000, kind: "answer", via: "ntfy", ok: true },
];
const board = {
  rev: 4,
  tasks: [
    { id: "t1", status: "open", priority: 3, title: "[CoolDown] בדיקה", localOk: true },
    { id: "t2", status: "open", priority: 1, title: "בנייה size: M" },
    { id: "t3", status: "claimed", owner: "claude", priority: 4, title: "[Fable] Plan", result: "First\nSecond" },
    { id: "t4", status: "blocked", priority: 2, title: "Long (L)", forKesher: true },
    { id: "t5", status: "done", priority: 2, title: "Done" },
    { id: "t6", status: "open", priority: 4, title: "א".repeat(601) },
    { id: "t7", status: "open", priority: 5, title: "תיקון (L)", forKesher: true },
    { id: "t8", status: "open", priority: 6, title: "Update [L]" },
  ],
  notes: Array.from({ length: 16 }, (_, i) => ({ at: "2026-01-01T12:34:56Z", from: "kesher", text: `הערה ${i}`, task: "t1" })),
};
const proposal = { kind: "reply", text: "Skip duplicates (2)", proposal: {
  id: "p1", destructive: true, actions: [{ op: "skip", taskId: "a", title: "כפילות" }, { op: "undo" }],
} };
const log = { kind: "log", text: "History", log: [
  { id: "l1", text: "בוצע", undone: false, undoable: true },
  { id: "l2", text: "Undo", undone: true, undoable: true },
  { id: "l3", text: "Read", undoable: false },
] };

type Data = Record<string, unknown>;

test("step tiers and related task tools match the Rust fixture", async (t) => {
  t.mock.method(Date, "now", () => at);
  const oldTZ = process.env.TZ;
  process.env.TZ = "UTC";
  t.after(() => {
    if (oldTZ === undefined) delete process.env.TZ;
    else process.env.TZ = oldTZ;
  });
  const cases: unknown[] = [];
  for (const list of [rules, []]) {
    cases.push({ name: "stepTiersText", input: list, expected: stepTiersText(list as never) });
  }
  for (const list of [[], steps, [...steps, ...steps, ...steps]]) {
    cases.push({ name: "stuckRecentText", input: list, expected: stuckRecentText(list as never) });
  }
  const hours = { enabled: true, from: "23:00", to: "08:00" };
  for (const settings of [
    {}, { stuckStop: { enabled: false } }, { stuckStop: { minutes: "125.7" }, autonomousHours: hours },
    { stuckStop: { minutes: "bad", ownerDay: "2026-01-01" }, autonomousHours: hours },
    { stuckStop: { minutes: [7] }, autonomousHours: { enabled: true, rows: [{ days: [4, "bad"], from: "00:00", to: "00:00" }] } },
  ]) {
    cases.push({ name: "stuckStopText", input: settings, at, expected: stuckStopText(settings as never, at) });
  }
  const manyWaits = [...waits, ...Array.from({ length: 20 }, () => ({
    who: "other", what: "task", title: "😀".repeat(40) + "סוף", link: "#/task-inbox/c", since: 3,
  }))];
  for (const list of [[], waits, manyWaits]) {
    cases.push({ name: "whoWaitsText", input: list, expected: whoWaitsText(list as never) });
  }

  const run = async (name: string, input: Data, deps: Data = {}) => {
    const calls: unknown[] = [];
    const now = () => at;
    const readList = async (key: string) => {
      if (typeof deps[key] === "string") throw new Error(String(deps[key]));
      return (deps[key] ?? []) as never[];
    };
    let selected: AgentTool[];
    if (name === "step_permissions_status") {
      selected = stepTiersTools({ now, rules: () => readList("rules") });
    } else if (name.startsWith("stuck_stop_")) {
      let inbox = deps.inbox ?? {};
      selected = stuckStopTools({
        now, inbox: () => inbox as never,
        ...(deps.recent === undefined ? {} : { recent: () => readList("recent") }),
        putInbox: async (body) => {
          calls.push(body);
          if (typeof deps.putError === "string") throw new Error(deps.putError);
          inbox = deps.updated ?? inbox;
        },
      });
    } else if (name === "task_board") {
      selected = [taskBoardTool({
        read: async () => {
          if (typeof deps.board === "string") throw new Error(deps.board);
          return deps.board as never;
        },
        change: async (actor, changes) => {
          calls.push({ actor, changes });
          if (typeof deps.changed === "string") throw new Error(deps.changed);
          return deps.changed as never;
        },
      } satisfies Pick<TaskBoard, "read" | "change"> as TaskBoard)];
    } else if (name === "manage_tasks") {
      selected = [manageTasksTool(async (ask) => {
        assert.match(ask.chatId, /^[\w-]{12}$/);
        calls.push({ ...ask, chatId });
        if (typeof deps.answer === "string") throw new Error(deps.answer);
        return { ...deps.answer as object, chatId: ask.chatId } as never;
      })];
    } else if (name === "who_waits") {
      selected = whoWaitsTools({ waits: () => readList("waits") });
    } else {
      selected = watchNotifyTools(deps.answers === undefined ? { now } : { now, answers: () => readList("answers") });
    }
    const tool = selected.find((entry) => entry.spec.name === name);
    assert.ok(tool, name);
    let outcome: { result: unknown } | { error: string };
    try {
      outcome = { result: await tool.run(input, {} as never) };
    } catch (error) {
      assert.ok(error instanceof Error);
      outcome = { error: error.message };
    }
    cases.push({ name, input, deps, at, chatId, expected: { risk: tool.risk, spec: tool.spec, ...outcome, calls } });
  };

  await run("step_permissions_status", {}, { rules });
  await run("step_permissions_status", {});
  await run("step_permissions_status", {}, { rules: "rules unavailable" });
  await run("stuck_stop_status", {}, { recent: steps });
  await run("stuck_stop_status", {}, { recent: "read failed", inbox: { autonomousHours: hours } });
  await run("stuck_stop_status", {}, { inbox: { stuckStop: { enabled: false } } });
  await run("stuck_stop_set", { minutes: "25", today: true, enabled: true }, { updated: { stuckStop: { minutes: 25 } } });
  await run("stuck_stop_set", { enabled: "false", today: 1, minutes: null });
  await run("stuck_stop_set", { today: [false], enabled: 0 });
  await run("stuck_stop_set", { enabled: false }, { putError: "write failed" });
  await run("task_board", {}, { board });
  await run("task_board", { action: null }, { board: { rev: 0, tasks: [], notes: [] } });
  await run("task_board", { action: "read" }, { board: "read failed" });
  for (const id of ["t2", "t6", "t7", "t8"]) {
    await run("task_board", { action: "claim", id }, {
      board: { ...board, tasks: board.tasks.filter((task) => task.id === id), notes: [] },
      ...(id === "t7" ? { changed: { ...board, rev: 5 } } : {}),
    });
  }
  for (const input of [
    { action: "release", id: 3 }, { action: "done", id: "t1", result: "בוצע" }, { action: "block", id: "t1" },
    { action: "note", text: "שאלה", id: "t1" }, { action: "note", text: ["a", "b"] },
    { action: "add", text: "משימה", details: { size: "S" } }, { action: "add", text: true, details: 0 }, { action: false },
  ]) {
    await run("task_board", input, { changed: { rev: 5, tasks: [], notes: [] } });
  }
  await run("task_board", { action: "claim", id: "unknown" }, { board: { rev: 4, tasks: [], notes: [] }, changed: "already claimed" });
  await run("manage_tasks", { op: "say", text: "skip duplicates" }, { answer: proposal });
  await run("manage_tasks", { op: null, text: " \tבדוק\u0001   משימה  " }, { answer: proposal });
  await run("manage_tasks", { op: "apply", proposal_id: "p1", confirm_bulk: true }, { answer: { kind: "applied", text: "1/1" } });
  await run("manage_tasks", { op: "apply", proposal_id: "p1", confirm_bulk: "true" }, { answer: { kind: "applied", text: "1/1" } });
  for (const input of [{ op: "dance" }, { op: "apply" }, { op: "apply", proposal_id: "עברית" }, { text: 5 }, { text: " \t " }]) {
    await run("manage_tasks", input);
  }
  await run("manage_tasks", { op: "log" }, { answer: "no hub" });
  await run("manage_tasks", { op: "log" }, { answer: log });
  await run("manage_tasks", { op: "undo", log_id: "l1" }, { answer: log });
  await run("manage_tasks", { op: "undo", log_id: "invalid id" }, { answer: log });
  await run("watch_notification_test", {}, { answers: "unused" });
  await run("device_answers_status", {});
  await run("device_answers_status", {}, { answers: "read failed" });
  await run("device_answers_status", {}, { answers: Array.from({ length: 4 }, () => answers).flat() });
  await run("who_waits", {}, { waits });
  await run("who_waits", {}, { waits: "down" });
  await run("who_waits", {}, { waits: [] });

  if (process.env.KESHER_GOLDEN_WRITE === "1") writeGolden("step_tiers_tools", cases);
  assert.equal(JSON.stringify(readGolden("step_tiers_tools")), JSON.stringify(cases));
});
