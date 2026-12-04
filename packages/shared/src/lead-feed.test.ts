import { test } from "node:test";
import assert from "node:assert/strict";
import { answerWaiting, buildPanel, cardOfNote, plainShort, type LeadTask } from "./lead-feed.js";

const note = (title: string, body = "", path = "#/task-inbox") => ({ title, body, path, at: 1000 });

test("event to card: each task event gets its kind", () => {
  const table: Array<[string, string, string]> = [
    ["המשימה התחילה", "", "started"],
    ["Task started", "", "started"],
    ["שלב 2/5", "בודק", "step"],
    ["Working", "step 3 of 7", "step"],
    ["המשימה הסתיימה", "", "done"],
    ["Task done", "", "done"],
    ["המשימה נכשלה", "", "failed"],
    ["Task failed", "", "failed"],
    ["הסתיימה חלקית", "", "partial"],
    ["מחכה למכסה", "", "quota"],
    ["Quota reached", "", "quota"],
    ["חוזרת לתור, ניסיון חוזר", "", "retry"],
  ];
  for (const [title, body, kind] of table) assert.equal(cardOfNote(note(title, body))?.kind, kind, title);
  assert.deepEqual(cardOfNote(note("Working", "step 3 of 7"))?.step, { n: 3, m: 7 });
});

test("event to card: not a task note is skipped; errors are short and have no HTML", () => {
  assert.equal(cardOfNote(note("Update ready", "", "#/updates")), undefined);
  const c = cardOfNote(note("Task failed", `<html><body><h1>502</h1>${"x".repeat(500)}</body></html>`))!;
  assert.ok(!/[<>]/.test(c.detail ?? ""));
  assert.ok((c.detail ?? "").length <= 120);
  assert.equal(plainShort("<b>a</b>&nbsp;b"), "a b");
});

const T = (id: string, title: string, status: string, runBy: string, extra: Partial<LeadTask> = {}): LeadTask => ({ id, title, status, runBy, ...extra });

test("panel: waiting per executor, running with step, items needing the owner", () => {
  const tasks = [
    T("a", "one", "waiting", "gemini", { queued: 2 }),
    T("b", "two", "queued", "gemini", { queued: 1 }),
    T("c", "three", "waiting", "local"),
    T("d", "four", "running", "claude", { plan: [{ content: "x", status: "completed" }, { content: "y", status: "pending" }, { content: "z", status: "pending" }] }),
    T("e", "five", "failed", "gemini"),
    T("f", "six", "needs-approval", "claude"),
  ];
  const p = buildPanel(tasks, 2);
  assert.equal(p.waiting[0]!.executor, "gemini");
  assert.equal(p.waiting[0]!.count, 2);
  assert.equal(p.waiting[0]!.next.id, "b");
  assert.deepEqual(p.running[0]!.step, { n: 2, m: 3 });
  assert.deepEqual(p.needs.map((x) => x.why), ["failed", "approval"]);
  assert.equal(p.needCount, 4);
  assert.equal(buildPanel([], 0).needCount, 0);
});

test("typed questions are answered from the panel", () => {
  const tasks = [T("t-1", "Fix the sidebar", "waiting", "gemini", { queued: 3 }), T("t-2", "Build chart", "running", "claude")];
  const p = buildPanel(tasks, 1);
  assert.match(answerWaiting("מה מחכה?", p, tasks)!, /מחכות: 1/);
  assert.match(answerWaiting("what's waiting?", p, tasks)!, /Waiting: 1/);
  assert.match(answerWaiting("איפה עומדת משימה sidebar", p, tasks)!, /מקום 3/);
  assert.match(answerWaiting("where is task t-2", p, tasks)!, /running/);
  assert.match(answerWaiting("איפה עומדת משימה nothing-like", p, tasks)!, /לא מצאתי/);
  assert.equal(answerWaiting("תוסיף משימה", p, tasks), undefined);
});

import { existingText, findExisting } from "./lead-feed.js";

test("check before add: open task, ended task, work list, research, and missing", () => {
  const have = {
    tasks: [{ title: "Fix the sidebar badge count", state: "waiting" }, { title: "Chart of token savings", state: "done" }],
    workList: "- ✅ Photo editor background removal\n- ⬜ Calendar sync with Google",
    research: ["How Lightroom masks work"],
  };
  assert.equal(findExisting("fix sidebar badge", have)?.kind, "task");
  assert.equal(findExisting("token savings chart", have)?.kind, "done-task");
  assert.equal(findExisting("add photo editor background removal", have)?.kind, "work-done");
  assert.equal(findExisting("calendar sync google", have)?.kind, "work-open");
  assert.equal(findExisting("research lightroom masks", have)?.kind, "research");
  assert.equal(findExisting("add a dark theme", have), undefined);
  assert.match(existingText(findExisting("fix sidebar badge", have)!, true), /^כבר קיים/);
  assert.match(existingText(findExisting("token savings chart", have)!, true), /^כבר עשינו/);
});

import { answerDaily, buildDaily, dailyText, DAILY_ROWS } from "./lead-feed.js";

test("daily summary: what finished in the last 24 hours and what waits for the owner", () => {
  const now = Date.UTC(2026, 11, 4, 20);
  const h = 3_600_000;
  const tasks: LeadTask[] = [
    { id: "a", title: "Old done", status: "done", runBy: "opencode", endedAt: now - 30 * h },
    { id: "b", title: "Done <b>today</b>", status: "done", runBy: "gemini", endedAt: now - 2 * h },
    { id: "c", title: "Done just now", status: "done", runBy: "local", endedAt: now - 60_000 },
    { id: "d", title: "Half", status: "partial", runBy: "local", endedAt: now - h },
    { id: "e", title: "Broke", status: "failed", runBy: "ghostcli", endedAt: now - h },
    { id: "f", title: "Check me", status: "needs-approval", runBy: "opencode" },
    { id: "g", title: "Big one", status: "waiting", runBy: "claude", runAsk: { at: 1 } },
    { id: "h", title: "Plain wait", status: "waiting", runBy: "opencode" },
  ];
  const d = buildDaily(tasks, 2, now);
  assert.equal(d.finishedCount, 2);
  assert.deepEqual(d.finished.map((r) => r.id), ["c", "b"]);
  assert.equal(d.finished[1]!.title, "Done today");
  assert.equal(d.partialCount, 1);
  assert.equal(d.failedCount, 1);
  assert.deepEqual(d.waits.map((r) => [r.id, r.why]), [["f", "approval"], ["g", "run"], ["e", "failed"]]);
  assert.equal(d.approvals, 2);
  const he = dailyText(d, true);
  assert.match(he, /2 הסתיימו, 1 חלקית, 1 נכשלו/);
  assert.match(he, /מחכה לך: 5 \(2 אישורים/);
  assert.match(dailyText(d, false, (e) => e.toUpperCase()), /Done just now \(LOCAL\)/);
});

test("daily summary: rows are capped, counts are not; typed asks are answered, other text is not", () => {
  const now = 1_000_000_000;
  const many: LeadTask[] = Array.from({ length: DAILY_ROWS + 3 }, (_, i) => ({ id: `t${i}`, title: `T${i}`, status: "done", runBy: "local", endedAt: now - i * 1000 }));
  const d = buildDaily(many, [], now);
  assert.equal(d.finished.length, DAILY_ROWS);
  assert.equal(d.finishedCount, DAILY_ROWS + 3);
  assert.ok(answerDaily("סיכום יומי", many, 0, now)?.startsWith("ב-24 השעות"));
  assert.ok(answerDaily("daily summary?", many, 0, now)?.startsWith("Last 24 hours"));
  assert.equal(answerDaily("summarize the research about maps", many, 0, now), undefined);
});

import { researchIndexTitles } from "./lead-feed.js";

test("check before add: a research already done (INDEX.md) is found by its topic, number first", () => {
  const md = [
    "# Research index",
    "| Id | Topic | File |",
    "|---|---|---|",
    "| r-20261204-25 | מחקר: Freebuff כמבצע חינמי בתיבת המשימות | [r-20261204-25.md](r-20261204-25.md) |",
    "| r-20261203-56 | Gemini research: Light/heavy GPU profile switching for a local AI app… | [r-20261203-56.md](r-20261203-56.md) |",
    "| x-bad | not a research | [../../etc.md](../../etc.md) |",
    "| r-20261201-01 | Bad link | [x](../secret.md) |",
  ].join("\n");
  const idx = researchIndexTitles(md);
  assert.deepEqual(idx.map((x) => x.id), ["r-20261204-25", "r-20261203-56", "r-20261201-01"]);
  assert.equal(idx[1]!.title, "Gemini research: Light/heavy GPU profile switching for a local AI app");
  assert.equal(idx[2]!.file, undefined);
  const hit = findExisting("research GPU profile switching for the local app", { tasks: [], researchIndex: idx });
  assert.deepEqual(hit && { kind: hit.kind, ...(hit.kind === "research-done" ? { id: hit.id } : {}) }, { kind: "research-done", id: "r-20261203-56" });
  assert.match(existingText(hit!, true), /^כבר נחקר: r-20261203-56 · "Gemini research/);
  assert.equal(findExisting("לחקור Freebuff כמבצע חינמי", { tasks: [], researchIndex: idx })?.kind, "research-done");
  // The words every topic has ("Gemini", "research") alone are not a match.
  assert.equal(findExisting("Gemini research on maps", { tasks: [], researchIndex: idx }), undefined);
  // A task on the board still wins over the index.
  assert.equal(findExisting("GPU profile switching", { tasks: [{ title: "GPU profile switching", state: "waiting" }], researchIndex: idx })?.kind, "task");
});

import { PROACTIVE, proactiveCards } from "./lead-feed.js";

test("proactive cards: a stuck task, a release that waits, an expiring Claude week with tasks waiting", () => {
  const now = Date.UTC(2026, 11, 4, 18);
  const m = 60_000;
  const tasks: LeadTask[] = [
    { id: "s1", title: "Long run", status: "running", runBy: "opencode", startedAt: now - 120 * m },
    { id: "s2", title: "Fresh run", status: "running", runBy: "local", startedAt: now - 10 * m },
    { id: "c1", title: "Big Claude job", status: "waiting", runBy: "claude", queued: 2 },
    { id: "c2", title: "First Claude job", status: "deferred-quota", runBy: "claude", queued: 1 },
  ];
  const input = {
    tasks,
    claude: { quota: { at: now, sevenDay: { usedPercentage: 40.4, resetsAt: now + 6 * 60 * m } }, weekMax: 85 },
    update: { waitingSince: now - 45 * m, blockedBy: ["agent task"] },
  };
  const cards = proactiveCards(input, now);
  assert.deepEqual(cards.map((c) => c.kind), ["stuck", "release", "quota"]);
  const st = cards[0]!;
  assert.ok(st.kind === "stuck" && st.task.id === "s1" && st.minutes === 120);
  const q = cards[2]!;
  assert.ok(q.kind === "quota" && q.used === 40 && q.waiting === 2 && q.next.id === "c2");
  // "Later" hides a card until its situation changes (a new id).
  assert.deepEqual(proactiveCards({ ...input, dismissed: new Set([st.id, cards[1]!.id]) }, now).map((c) => c.kind), ["quota"]);
});

test("proactive cards stay quiet: a short wait, a busy week, a window far from reset, no Claude task waiting", () => {
  const now = 10_000_000_000;
  const h = 3_600_000;
  const claudeTask: LeadTask = { id: "c", title: "C", status: "waiting", runBy: "claude" };
  assert.deepEqual(proactiveCards({ tasks: [], update: { waitingSince: now - PROACTIVE.releaseWaitMs + 1000 } }, now), []);
  assert.equal(proactiveCards({ tasks: [], update: { gaveUpUntil: now + h } }, now)[0]?.kind, "release");
  const week = (used: number, inH: number) => ({ quota: { at: now, sevenDay: { usedPercentage: used, resetsAt: now + inH * h } }, weekMax: 85 });
  assert.deepEqual(proactiveCards({ tasks: [claudeTask], claude: week(70, 5) }, now), [], "too little room left");
  assert.deepEqual(proactiveCards({ tasks: [claudeTask], claude: week(20, 48) }, now), [], "not resetting soon");
  assert.deepEqual(proactiveCards({ tasks: [], claude: week(20, 5) }, now), [], "nothing to run");
});
