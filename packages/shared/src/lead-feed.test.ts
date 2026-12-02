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
