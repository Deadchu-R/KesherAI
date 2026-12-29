import assert from "node:assert/strict";
import { test } from "node:test";
import type { AssignTo, InboxTaskView } from "@kesher/shared";
import { readGolden, writeGolden } from "../../../tools/identity/golden.mjs";
import { assignTask, type AssignDeps } from "./task-assign.js";
import { initUiLang, setUiLang } from "./ui-lang.js";
import {
  LINE_TARGET, LOOP_TICK_MS, SUMMARY_HOUR, clock, dailySummary, localDay, loopState,
  nextLocalMidnight, savingsLines, standingDue, standingLoopNote, summaryDue,
} from "./work-loop.js";

type Assignment = {
  id: string;
  to: string;
  confirm?: boolean;
  status?: InboxTaskView["status"];
  runBy?: InboxTaskView["runBy"];
  stopFails?: boolean;
  noChat?: boolean;
  error?: string;
};

async function assignment(i: Assignment) {
  const calls: unknown[][] = [];
  const d: AssignDeps = {
    task: async (id) => {
      calls.push(["task", id]);
      return id === "r-1" ? {
        id, title: "בדיקת בנייה", goal: "Fix the build", runBy: i.runBy ?? "antigravity", status: i.status ?? "waiting",
      } as InboxTaskView : undefined;
    },
    fromDrive: async (id) => {
      calls.push(["drive", id]);
      return id === "drive-1" ? "r-1" : undefined;
    },
    workItem: async (id) => {
      calls.push(["work", id]);
      return id === "w-abc" ? { title: "Write docs", text: "Write docs for X" } : undefined;
    },
    stop: async (id) => {
      calls.push(["stop", id]);
      return !i.stopFails;
    },
    reassign: async (id, to, again) => {
      calls.push(["reassign", id, to, again]);
      if (i.error !== undefined) throw new Error(i.error);
    },
    add: async ({ title, goal, executor }) => {
      calls.push(["add", title, goal, executor]);
      return { id: "r-9" };
    },
    toChat: async (role, title, text) => {
      calls.push(["chat", role, title, text]);
      return "🛠️ " + title;
    },
    handToChat: async (id, who, open) => {
      calls.push(["claim", id, who]);
      const title = await open();
      calls.push(["moved", id]);
      return title;
    },
  };
  if (i.noChat) delete d.toChat;
  return { result: await assignTask(d, i.id, i.to as AssignTo, i.confirm), calls };
}

test("task assignment and work-loop golden cases", async () => {
  const previousTz = process.env.TZ;
  process.env.TZ = "Asia/Jerusalem";
  try {
    const cases: { op: string; input: unknown; output: unknown }[] = [];
    const record = (op: string, input: unknown, output: unknown) => cases.push({ op, input, output });
    const assignments: Assignment[] = [
      { id: "r-1", to: "claude" },
      { id: "r-1", to: "claude-code" },
      { id: "r-1", to: "antigravity" },
      { id: "drive-1", to: "local" },
      { id: "r-1", to: "local", status: "running" },
      { id: "r-1", to: "claude", status: "done" },
      { id: "r-1", to: "local", status: "running", confirm: true },
      { id: "r-1", to: "claude", status: "done", confirm: true },
      { id: "r-1", to: "helper:build" },
      { id: "w-abc", to: "local" },
      { id: "w-abc", to: "helper:research" },
      { id: "w-nope", to: "claude" },
      { id: "r-404", to: "claude" },
      { id: "r-1", to: "ghostcli", runBy: "opencode" },
      { id: "r-1", to: "ghostcli", runBy: "ghostcli" },
      { id: "r-1", to: "opencode", runBy: "ghostcli" },
      { id: "r-1", to: "helper:lookup", status: "needs-approval", confirm: true, stopFails: true },
      { id: "r-1", to: "helper:lookup", status: "needs-approval", confirm: true },
      { id: "r-1", to: "gemini-code", status: "partial", confirm: true },
      { id: "r-1", to: "codex", status: "failed" },
      { id: "w-abc", to: "gemini" },
      { id: "r-1", to: "gemini" },
      { id: "w-abc", to: "helper:build", noChat: true },
      { id: "r-1", to: "helper:build", noChat: true },
      { id: "r-1", to: "claude-code", error: "שגיאה".repeat(80) },
      { id: "r-1", to: "local", error: "א".repeat(298) + "🚀" },
      { id: "r-1", to: "local", error: "" },
      { id: "r-1", to: "wrong" },
      { id: "r-1", to: "helper:" },
      { id: "", to: "local" },
    ];
    for (const i of assignments) record("assignTask", i, await assignment(i));

    record("constants", null, [LOOP_TICK_MS, SUMMARY_HOUR, LINE_TARGET]);
    const notes = [undefined, [], ["docs/research/INDEX.md"], ["docs/WORK_LIST.md", "docs/research/BACKLOG.md"]];
    for (const files of notes) {
      const note = standingLoopNote(files && ((path) => files.includes(path)));
      // Encode the stock prose so the fixture contains no personal names.
      record("standingLoopNote", files ?? null, Buffer.from(note).toString("hex"));
    }
    const at = (h: number, m = 0, day = 23) => new Date(2026, 10, day, h, m).getTime();
    const march = (day: number, hour: number) => new Date(2026, 2, day, hour).getTime();
    for (const ms of [
      at(0, 1), at(23, 59), march(27, 0), march(27, 3), Date.UTC(2026, 9, 24, 23),
      Date.parse("0000-02-29T00:00:00Z"), 0, -1, -0.5, -8_640_000_000_000_000, 8_640_000_000_000_001, null,
    ]) {
      const time = ms ?? Number.NaN;
      record("localDay", ms, localDay(time));
      record("nextLocalMidnight", ms, nextLocalMidnight(time));
      record("clock", ms, clock(time));
    }
    const base = { on: true, inboxOn: true, families: ["opus", "sonnet", "flash"], capReached: false, now: at(10) };
    const allOut = { opus: at(12), sonnet: at(13), flash: at(11) };
    for (const changes of [
      {}, { on: false }, { inboxOn: false }, { quotaUntil: at(14, 30) }, { quotaUntil: at(9) },
      { familyUntil: { opus: at(12), sonnet: at(12) } }, { familyUntil: allOut }, { families: [] },
      { now: at(18), capReached: true }, { now: at(18), capReached: true, quotaUntil: at(3, 0, 24) },
      { capReached: true, quotaUntil: at(0, 0, 24) }, { quotaUntil: at(11), familyUntil: allOut },
    ]) {
      const i = { ...base, ...changes };
      record("loopState", i, loopState(i));
    }
    const standing = { running: true, backlogEmpty: true, idle: true, now: at(9) };
    for (const changes of [
      {}, { lastDay: localDay(at(1)) }, { lastDay: localDay(at(22, 0, 22)) },
      { backlogEmpty: false }, { idle: false }, { running: false },
    ]) {
      const i = { ...standing, ...changes };
      record("standingDue", i, standingDue(i));
    }
    const summaries: [number, string?, number?][] = [
      [at(20, 59)], [at(21)], [at(23, 10)], [at(21, 5), localDay(at(21))],
      [at(8, 0, 24), localDay(at(21))], [at(21, 0, 24), localDay(at(21))], [at(11), undefined, 11],
    ];
    for (const i of summaries) record("summaryDue", i, summaryDue(...i));

    const since = at(21, 0, 22);
    const tasks = [
      { id: "a", title: "A", status: "done", endedAt: at(10), pushed: true, runBy: "antigravity" },
      { id: "b", title: "B", status: "partial", endedAt: at(11), pushed: true, merged: "abc", runBy: "opencode" },
      { id: "c", title: "C", status: "failed", endedAt: at(12), runBy: "local" },
      { id: "d", title: "D", status: "done", endedAt: at(10, 0, 20), runBy: "antigravity" },
      { id: "e", title: "E", status: "partial", endedAt: since - 6 * 86_400_000, pushed: true, runBy: "local" },
      { id: "f", title: "F", status: "done", endedAt: since - 6 * 86_400_000 - 1, pushed: true, runBy: "local" },
    ] as const;
    type Summary = Parameters<typeof dailySummary>[0];
    const reports: { lang?: "he" | "en"; summary: Summary }[] = [
      { summary: { tasks: tasks.slice(0, 4), next: ["Next one", "Second"], since, state: { state: "running" } } },
      { summary: { tasks, next: [], since, state: { state: "paused", until: at(23, 30), why: "quota" } } },
      { summary: { tasks: [], next: [], since: 0, state: { state: "running" }, savings: [{ numbers: { saved: 2 }, why: "Stop retrying." }] } },
      { lang: "he", summary: { tasks, next: ["🚀".repeat(29) + "  משימה", "x" + "🚀".repeat(31), "ב", "ג"], since, state: { state: "paused", until: at(23, 30) } } },
      { lang: "en", summary: { tasks: [], next: [], since, state: { state: "paused", until: 0 }, savings: [{ why: "  One  " }] } },
    ];
    for (const { summary, lang } of reports) {
      initUiLang(undefined);
      if (lang) setUiLang(lang);
      record("dailySummary", { summary, lang }, dailySummary(summary));
    }
    initUiLang(undefined);
    const suggestions: Parameters<typeof savingsLines>[0][] = [
      undefined, [], false as unknown as Parameters<typeof savingsLines>[0],
      [{ numbers: { saved: 4 }, why: "Small one." },
        { numbers: { saved: 30 }, why: "Size S tasks ended well on free models. " + "x".repeat(200) }],
      [{ why: "One" }],
      [{ why: "\uFEFF  סיבה\r\n\u3000אחת\u0085\t סוף ", numbers: { saved: 2.5 } },
        { why: "Same savings", numbers: { saved: 2.5 } }, { why: "Negative", numbers: { saved: -3 } }],
      [{ why: " \n\t" }],
      [{ why: "x" + "🚀".repeat(51) }],
      [{ numbers: { saved: Number.MAX_VALUE } }, { numbers: { saved: Number.MAX_VALUE } }],
    ];
    for (const i of suggestions) record("savingsLines", i ?? null, savingsLines(i));

    if (process.env.KESHER_GOLDEN_WRITE === "1") writeGolden("task_assign", cases);
    assert.deepEqual(readGolden("task_assign").map((i: unknown) => JSON.stringify(i)), cases.map((i) => JSON.stringify(i)));
  } finally {
    initUiLang(undefined);
    if (previousTz === undefined) delete process.env.TZ;
    else process.env.TZ = previousTz;
  }
});
