/**
 * Draws the task inbox with the list the PC really sends (2026-12-07, after two crashes on the phone and the PC:
 * "reading 'trim'" and "reading 'length'"). Every task goes through core's own `summaryTask` (the `?fields=summary`
 * cutter), in every status, executor and kind, with and without the optional parts, plus tasks with only a few fields
 * and tasks whose fields are all `null` (an older PC, the relay, a hand-written task file). Nothing may throw.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import * as React from "react";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { register } from "node:module";
import { INBOX_STATUSES, buildPanel, answerDaily, answerWaiting, safeInboxSummary, safeSummaryTask, type InboxSummaryState, type LeadTask } from "@kesher/shared";
import { summaryTask } from "../../../../packages/core/src/inbox-light.js";
import { summaryProposal } from "../../../../packages/core/src/design-proposals-light.js";

// The component files use the JSX of the build (automatic); the test runner compiles them the classic way.
(globalThis as { React?: unknown }).React = React;
// The page reads the address and a few browser stores while it draws; a server render has none.
const store = new Map<string, string>();
const g = globalThis as Record<string, unknown>;
g.location ??= { hash: "#/task-inbox", href: "http://localhost/#/task-inbox", search: "", pathname: "/" };
g.localStorage ??= { getItem: (k: string) => store.get(k) ?? null, setItem: (k: string, v: string) => void store.set(k, v), removeItem: (k: string) => void store.delete(k) };
g.sessionStorage ??= g.localStorage;
g.window ??= globalThis;
// The page's components import their CSS (Vite bundles it); here a CSS file loads as an empty module.
register(`data:text/javascript,${encodeURIComponent('export async function load(u, c, next) { return u.endsWith(".css") ? { format: "module", source: "", shortCircuit: true } : next(u, c); }')}`);

const { TaskInboxPage, QueueRow } = await import("./TaskInboxPage.js");
const { TaskPage } = await import("./TaskPage.js");
const { DesignsTab } = await import("./DesignsTab.js");
const { safeProposals } = await import("./GeminiDesigns.js");
const { DispatchChat } = await import("./Dispatcher.js");
const { orderLine } = await import("../dispatch-view.js");
const { taskSearchText } = await import("../task-search.js");
const { FailureChip } = await import("../FailureViews.js");

const EXECUTORS = ["antigravity", "local", "opus", "gemini", "opencode", "ghostcli", "gemini-code", "gemini-chat", "claude"] as const;
const KINDS = [undefined, "code", "research", "design"] as const;
const NOW = Date.now();

/** A whole task with every optional part a row reads, as the PC keeps it. */
function fullTask(i: number, status: string, runBy: string, kind: string | undefined, rich: boolean): Record<string, unknown> {
  const base: Record<string, unknown> = {
    id: `t${i}`, title: `Task ${i}`, executor: i % 3 ? runBy : "auto", runBy, status, risk: "medium", from: "claude", base: "origin/main",
    allowedPaths: ["apps/web/"], forbiddenPaths: [".env"], check: "pnpm -s typecheck", maxMinutes: 30, maxFiles: 4,
    goal: "g ".repeat(400), acceptance: "- one\n- two", readFirst: "AGENTS.md", report: "r", source: "docs/research/R-1.md", branch: `agy/t${i}`,
    ...(kind ? { kind } : {}),
  };
  if (!rich) return base;
  return {
    ...base,
    category: "code", label: { name: `Name ${i}`, note: "a note" }, model: "gemini-3-pro", modelUsed: "GhostCLI · claude-opus-5-5", modelFallback: "A → B (quota)",
    plan: [{ content: "step one", status: "completed" }, { content: "step two", status: "in_progress" }], steps: 3, failedOn: ["ghostcli"],
    lastFail: { at: NOW - 60_000, status: "failed", note: "n".repeat(900) }, failure: { side: "provider", code: "quota", hint: { he: "ה", en: "h" }, at: NOW },
    note: "Queued for later ".repeat(30), movedFrom: { from: "antigravity", at: NOW - 3_600_000, back: NOW + 3_600_000 }, moves: 1, quotaAskAt: NOW,
    chain: [{ by: "ghostcli", status: "partial", files: 2, at: NOW - 10_000 }, { by: "opencode", status: "failed", files: 0, at: NOW }],
    handoff: { from: "ghostcli", to: "opencode", at: NOW, note: "carry on" }, order: { rank: 2, reason: { he: "סיבה", en: "reason" } },
    runAsk: { requestId: `r${i}`, at: NOW, until: NOW + 600_000, left: 3, ...(i % 2 ? { next: { done: "Previous task", more: 2 } } : {}) },
    queued: 1, boardState: "claimed", retryAt: NOW + 60_000, onlyThis: true,
    stepLog: [{ tool: "edit_file", target: "a.ts", at: NOW, error: true, reason: "x", fail: { side: "agent", code: "loop" } }],
    decisions: [{ at: NOW, verdict: "deny", what: "pnpm add x", rule: "no installs" }], review: { verdict: "doubtful", reasons: ["r"], model: "m" },
    checks: [{ name: "paths", ok: false, note: "x" }], files: [{ path: "a.ts", added: 1, removed: 2 }], diff: "+a\n-b", summary: "done", pushed: true, headSha: "abcdef123",
  };
}

/** Every status × executor × kind, plain and with all the optional parts, cut by core's summary list. */
function summaryTasks(): unknown[] {
  const out: unknown[] = [];
  let i = 0;
  for (const status of INBOX_STATUSES) for (const ex of EXECUTORS) for (const kind of KINDS) {
    out.push(summaryTask(fullTask(i++, status, ex, kind, false) as never));
    out.push(summaryTask(fullTask(i++, status, ex, kind, true) as never));
  }
  return out;
}

/** Tasks a newer or older PC, or the relay, may send: few fields, `null` everywhere, unknown words, broken nested parts. */
function oddTasks(): unknown[] {
  const nulls = Object.fromEntries(Object.keys(fullTask(0, "failed", "ghostcli", "code", true)).map((k) => [k, null]));
  return [
    { id: "m1" },
    { id: "m2", status: "running" },
    { id: "m3", status: "waiting", runBy: "antigravity", runAsk: { requestId: "q" } },
    { ...nulls, id: "n1" },
    { ...nulls, id: "n2", status: "needs-approval", runBy: "claude" },
    { id: "u1", title: "Unknown", status: "archived", runBy: "newcomer", executor: "newcomer", from: "mars", kind: "video" },
    { id: "b1", title: "Broken parts", status: "failed", runBy: "local", plan: [null, { status: "completed" }], chain: "x", order: { rank: 1 }, failure: { side: "moon", code: "zzz" },
      lastFail: { at: NOW }, movedFrom: {}, label: "x", runAsk: { requestId: "q2", next: {} }, failedOn: null, goal: 5, check: 7 },
    { id: "b2", status: "waiting", runBy: "antigravity", order: { rank: 3, reason: "an older PC's one string" }, plan: [] },
    null, "not a task", { title: "no id" },
  ];
}

/** A summary state as the PC sends it (and broken variants of its own parts). */
function state(tasks: unknown[], extra: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    settings: { enabled: true, paused: false, dailyCap: 5, branch: "kesher-inbox", repo: "x", dispatch: { on: true }, askBeforeNext: { local: true } },
    today: { date: "2026-12-07", used: 1 }, busy: { free: false, reasons: ["game: X"] }, runHere: true, lastFetch: NOW - 5000, tasks,
    counts: { tasks: 3, research: 1, deep: 0, code: 0, gcode: 0, categories: {} }, ...extra,
  };
}

const render = (el: Parameters<typeof renderToStaticMarkup>[0]): string => renderToStaticMarkup(el);
const act = async () => undefined;

test("every summary task (each status, executor and kind) and every odd task draws as a row", () => {
  const s = safeInboxSummary(state([...summaryTasks(), ...oddTasks()]));
  assert.ok(s.tasks.length > 700, "the odd ones without an id are left out, the rest are kept");
  for (const t of s.tasks) {
    for (const runHere of [true, false]) {
      const html = render(createElement(QueueRow, { t, state: { ...s, runHere }, act, busy: false, onAssigned: () => undefined }));
      assert.match(html, /tinbox-row/, t.id);
    }
  }
});

test("the whole page draws the summary list in every tab, on the PC and the phone, with the search box filled", () => {
  const tasks = [...summaryTasks(), ...oddTasks()];
  const loc = g.location as { hash: string };
  for (const hash of ["#/task-inbox", "#/task-inbox?design", "#/task-inbox?code"]) {
    loc.hash = hash;
    const html = render(createElement(TaskInboxPage, { initial: state(tasks) }));
    assert.match(html, /tinbox/, hash);
  }
  loc.hash = "#/task-inbox";
  // A state with only some of its parts (an older PC), with nulls, and none at all still draws.
  for (const s of [state(tasks, { settings: null, busy: null, today: undefined, counts: null }), { tasks: oddTasks() }, {}, null, "x"]) {
    assert.match(render(createElement(TaskInboxPage, { initial: s })), /tinbox/);
  }
  loc.hash = "#/task-inbox/research-task";
  try {
    const html = render(createElement(TaskInboxPage, { id: "research-task", initial: state(tasks) }));
    assert.match(html, /tinbox-task/);
    assert.match(html, /research-task/);
    assert.match(html, /loading-rows/);
  } finally {
    loc.hash = "#/task-inbox";
  }
});

test("a task's own page draws a whole task, a summary one and a broken one", () => {
  const s = safeInboxSummary(state([]));
  const all = [fullTask(1, "failed", "ghostcli", "code", true), fullTask(2, "running", "antigravity", "research", true), summaryTask(fullTask(3, "done", "claude", undefined, true) as never), ...oddTasks().filter(Boolean)];
  for (const t of all) {
    const id = (t as { id?: string }).id ?? "x";
    assert.doesNotThrow(() => render(createElement(TaskPage, { id, state: s, act, busy: false, fromName: String, initial: t })), id);
  }
});

test("the Designs tab, the dispatcher chat and the lead chat read the summary list without throwing", () => {
  const s = safeInboxSummary(state([...summaryTasks(), ...oddTasks()]));
  const proposals = [
    summaryProposal({ id: "p1", group: "g", title: "T", screen: "s", kind: "new", notes: "n".repeat(2000), receivedAt: "2026-12-07", state: "waiting", render: "done" } as never),
    summaryProposal({ id: "p2", group: "g", title: "T2", screen: "s", kind: "change", notes: "", receivedAt: "2026-12-06", state: "published", render: "failed", published: { at: "2026-12-07" } } as never),
    ...safeProposals([{ id: "p3", state: "published" }, { id: "p4", title: null, taskId: 5 }, null]),
  ];
  assert.match(render(createElement(DesignsTab, { tasks: s.tasks, proposals: proposals as never, reload: () => undefined })), /dtab/);
  assert.doesNotThrow(() => render(createElement(DispatchChat, { s })));
  const lead = s.tasks as unknown as LeadTask[];
  const panel = buildPanel(lead, []);
  for (const q of ["סיכום יומי", "מה מחכה?", "איפה עומדת משימה t5", "where is task unknown"]) {
    assert.doesNotThrow(() => answerDaily(q, lead, [], NOW) ?? answerWaiting(q, panel, lead));
  }
});

test("the row helpers take what an older PC or the relay sends", () => {
  assert.equal(orderLine({ rank: 1 } as never, true), undefined);
  assert.equal(orderLine({ rank: 1, reason: "one string" } as never, false), "one string");
  assert.equal(orderLine({ rank: 1, reason: { en: "only English" } } as never, true), undefined);
  const t = safeSummaryTask({ id: "x", title: null, label: null, category: 3 })!;
  assert.equal(t.title, "x", "a task with no title shows its id");
  assert.match(taskSearchText(t), /x/);
  assert.match(render(createElement(FailureChip, { f: { side: "moon", code: "zzz" } as never })), /moon/);
});

test("the safe state fills what the page reads and leaves the summary's dropped fields out", () => {
  const s: InboxSummaryState = safeInboxSummary({ tasks: [summaryTask(fullTask(1, "waiting", "local", undefined, true) as never)] });
  assert.equal(s.busy.reasons.length, 0);
  assert.equal(s.settings.dailyCap, 0);
  assert.equal(s.today.used, 0);
  const t = s.tasks[0]!;
  assert.equal(t.allowedPaths, undefined, "dropped by the summary, still optional");
  assert.equal(t.check, undefined);
  assert.equal(t.plan?.[0]?.content, "", "the summary empties the plan steps' text");
});

test("a running task row has a collapsed 'Latest steps' box (closed, nothing loaded); other statuses have none", () => {
  const s = safeInboxSummary(state(summaryTasks()));
  const running = s.tasks.find((t) => t.status === "running")!;
  const done = s.tasks.find((t) => t.status === "done")!;
  const html = render(createElement(QueueRow, { t: running, state: s, act, busy: false, onAssigned: () => undefined }));
  assert.match(html, /<details class="small tinbox-live"><summary>[^<]+<\/summary><\/details>/);
  assert.doesNotMatch(render(createElement(QueueRow, { t: done, state: s, act, busy: false, onAssigned: () => undefined })), /tinbox-live/);
});

test("time left: each listed task, per category, and the rough rows marked as rough", () => {
  const s = safeInboxSummary({ ...state([summaryTask(fullTask(1, "waiting", "local", undefined, true) as never)]), eta: { tasks: { t1: { estMinutes: 75, etaAt: NOW + 4_500_000 } }, categories: [{ category: "0a", open: 1, estMinutes: 75, etaAt: NOW + 4_500_000 }] } });
  const html = render(createElement(TaskInboxPage, { initial: s }));
  assert.match(html, /~1 שע׳ 15 דק׳/);
  assert.match(html, /0a אוטונומיה/);
  assert.match(html, /הערכה גסה/);
});
