import { test } from "node:test";
import assert from "node:assert/strict";
import { deleteHints, libraryEntry, nextPrompt, parseTaskLine, promptIdOf, promptStatus, reportParts, reportTasks, researchQueuePlan, taskTitle, tasksInInbox, withSchedule, type ChatRecord } from "./research-status.js";
import { UNITY_REPORT } from "./research-fixtures.js";

const DAY = 86_400_000;

test("prompt matching: the KesherAI#<n> line names the prompt", () => {
  assert.equal(promptIdOf("KesherAI#12 voice cloning"), 12);
  assert.equal(promptIdOf("\u200fkesherai#7"), 7);
  assert.equal(promptIdOf("KesherAI research: voice"), undefined);
  assert.equal(promptIdOf("My holiday plan"), undefined);
});

test("status transitions: not sent → sent → scheduled → done", () => {
  const req = { id: 3, status: "asked" as const };
  assert.equal(promptStatus(req, []), "not-sent");
  assert.equal(promptStatus(req, [{ id: "a", title: "KesherAI#4 x", reqId: 4, at: 1 }]), "not-sent");
  assert.equal(promptStatus(req, [{ id: "a", title: "KesherAI#3 x", reqId: 3, at: 1 }]), "sent");
  assert.equal(promptStatus(req, [{ id: "a", title: "KesherAI#3 x", reqId: 3, at: 1, scheduled: true }]), "scheduled");
  assert.equal(promptStatus(req, [{ id: "a", title: "KesherAI#3 x", reqId: 3, at: 1, scheduled: true }, { id: "b", title: "KesherAI#3 x", reqId: 3, at: 2, file: "f.md" }]), "done");
  assert.equal(promptStatus({ id: 3, status: "done" }, []), "done");
});

test("continue: the oldest prompt not sent yet", () => {
  assert.equal(nextPrompt([{ id: 5, status: "not-sent" }, { id: 2, status: "done" }, { id: 4, status: "not-sent" }]), 4);
  assert.equal(nextPrompt([{ id: 2, status: "sent" }]), undefined);
});

test("delete suggestions: old saved, duplicates, scheduling-only done elsewhere; marks win", () => {
  const now = 100 * DAY;
  const chats: ChatRecord[] = [
    { id: "old", title: "KesherAI#1 a", reqId: 1, at: now - 10 * DAY, file: "a.md" },
    { id: "fresh", title: "KesherAI#2 b", reqId: 2, at: now - DAY, file: "b.md" },
    { id: "dupOld", title: "KesherAI#2 b", reqId: 2, at: now - 2 * DAY },
    { id: "sched", title: "KesherAI#3 c", reqId: 3, at: now - DAY, scheduled: true },
    { id: "schedWait", title: "KesherAI#4 d", reqId: 4, at: now - DAY, scheduled: true },
    { id: "kept", title: "KesherAI#5 e", reqId: 5, at: now - 30 * DAY, file: "e.md", mark: "keep" },
  ];
  const hints = Object.fromEntries(deleteHints(chats, new Set([1, 2, 3, 5]), now).map((h) => [h.id, h.reason]));
  assert.deepEqual(hints, { old: "saved-old", dupOld: "duplicate", sched: "schedule-done-elsewhere" });
});

test("copy with schedule puts the line first, only for HH:MM", () => {
  assert.equal(withSchedule("KesherAI#1 x\n\nbody", "07:05"), "Schedule this task: run it once at 07:05 (Israel time). Title the chat exactly as the next line.\nKesherAI#1 x\n\nbody");
  assert.equal(withSchedule("p", "25:00"), "p");
});

test("library entry: title, date, source, tasks and the first paragraph", () => {
  const text = "# Voice cloning\n\nSource: Gemini scheduled action, read by KesherAI\n\nKesherAI#4 Voice cloning\n\nVoice cloning tools compared: XTTS, F5 and others, with what to take for KesherAI.\n\nTasks:\n- S: add F5\n- M: compare\n";
  const e = libraryEntry("gemini-2026-11-30-voice-cloning", text);
  assert.equal(e.title, "Voice cloning");
  assert.equal(e.date, "2026-11-30");
  assert.equal(e.source, "reader");
  assert.equal(e.tasks, 2);
  assert.match(e.summary, /^Voice cloning tools compared/);
  assert.equal(libraryEntry("x", "# T\n\nSource: Gemini connector (kesher_submit_research)\n").source, "connector");
});

test("library entry of a read chat: summary and tasks from the report, never the prompt", () => {
  const e = libraryEntry("gemini-2026-11-30-unity-editor-automation", UNITY_REPORT);
  assert.equal(e.title, "Unity editor automation");
  assert.match(e.summary, /^Unity's own AI tools and third-party MCP servers/);
  assert.ok(e.summary.length <= 280);
  assert.doesNotMatch(e.summary, /An AI agent drives Unity 6/);
  assert.equal(e.tasks, 5);
});

test("report parts: header, the prompt under You said, the report after Gemini said", () => {
  const p = reportParts(UNITY_REPORT);
  assert.match(p.header, /^# Unity editor automation/);
  assert.match(p.prompt, /^KesherAI#12 Unity editor automation\nAn AI agent drives Unity 6/);
  assert.match(p.prompt, /S — task — How to check it is done/);
  assert.match(p.report, /^Unity Editor Automation for an AI Agent/);
  assert.doesNotMatch(p.report, /Show thinking|You said/);
  // A connector report has no labels: all after the header is the report.
  const c = reportParts("# T\n\nSource: Gemini, sent through KesherAI's Gemini connector on 2026-11-30.\n\nThe report text here.\n\n## Tasks\n\n- S: do x (done when: y)\n");
  assert.equal(c.prompt, "");
  assert.match(c.report, /^The report text here\./);
  assert.deepEqual(reportTasks(c.report), [{ size: "S", title: "do x", check: "y" }]);
});

test("task lines: dashes, bold, numbered, bulleted; prose is not a task", () => {
  const t = reportTasks(reportParts(UNITY_REPORT).report);
  assert.deepEqual(t.map((x) => x.size), ["S", "M", "L", "S", "S"]);
  assert.equal(t[0]!.title, "Add a Unity version check that reads ProjectVersion.txt");
  assert.equal(t[0]!.check, "the Unity page shows 6000.x for a test project.");
  assert.equal(t[1]!.title, "Write the editor bridge package that listens on 127.0.0.1 only");
  assert.equal(t[3]!.check, "no Unity process is left after the test");
  assert.equal(parseTaskLine("Most competitors keep the editor open."), undefined);
  assert.equal(parseTaskLine("2. Language and Weight"), undefined);
});

test("tasks in the inbox: own task by title, listed in the research item, or only saved", () => {
  const tasks = reportTasks(reportParts(UNITY_REPORT).report);
  const states = tasksInInbox(tasks, [
    { id: "t1", title: "Add a Unity version check that reads ProjectVersion.txt (done when: the Unity page shows 6000.x)", status: "queued", kind: "code" },
    { id: "r-1", title: "Gemini research: Unity editor automation", status: "done", kind: "research", source: "docs/research/gemini-2026-11-30-unity-editor-automation.md", summary: "Unity: saved; 5 tasks (Write the editor bridge package that listens on 127.0.0.1 only (done when: …))." },
  ], "gemini-2026-11-30-unity-editor-automation");
  assert.deepEqual(states[0], { state: "task", status: "queued", inboxId: "t1" });
  assert.deepEqual(states[1], { state: "listed", inboxId: "r-1" });
  assert.deepEqual(states[2], { state: "saved", inboxId: "r-1" });
  assert.deepEqual(tasksInInbox(tasks.slice(0, 1), [], "x"), [{ state: "none" }]);
});

test("queue plan: sizes route without Claude, research kind, cap of 8, owner tasks apart, fuzzy dedupe", async () => {
  const { researchQueuePlan, forOwner, linkedTasks } = await import("./research-status.js");
  assert.ok(forOwner("Register for a Hugging Face token") && forOwner("Buy a code-signing certificate") && forOwner("להירשם ל-OpenRouter"));
  assert.ok(!forOwner("Register the research page as a chat surface"));
  const many = ["timeline", "layers", "brushes", "filters", "export", "history", "masks", "presets", "shortcuts", "rulers"].map((w) => ({ size: "M" as const, title: `Build the ${w} panel`, check: "" }));
  const plan = researchQueuePlan([
    { size: "S", title: "Add a copy button", check: "it copies" },
    { size: "L", title: "Compare local TTS engines on CPU", check: "" },
    { size: "S", title: "Create an account on the store", check: "" },
    ...many,
  ], ["Add the copy button"], { title: "R", id: "gemini-x" });
  assert.equal(plan.queue.length, 8);
  assert.equal(plan.queue[0]!.title, "Compare local TTS engines on CPU");
  assert.equal(plan.queue[0]!.kind, "research");
  assert.equal(plan.queue[0]!.executor, "auto");
  assert.equal(plan.queue[1]!.executor, "antigravity");
  assert.ok(plan.queue.every((q) => (q.executor as string) !== "claude" && q.title.length <= 110));
  assert.deepEqual(plan.needsRoee.map((t) => t.title), ["Create an account on the store"]);
  assert.equal(researchQueuePlan([{ size: "S", title: "x".repeat(150), check: "" }], [], { title: "R", id: "g" }).queue[0]!.title.length <= 110, true);
  assert.deepEqual(linkedTasks({ ids: ["a", "b"], needsRoee: [], at: 1 }, [{ id: "a", title: "A", status: "queued" }]), [{ id: "a", title: "A", status: "queued" }, { id: "b", title: "b", status: "gone" }]);
});

test("parseTaskLine: bracketed size variants give the task text, never the marker", () => {
  for (const line of ["**T1 (S):** Implement live task list. Build UI.", "- T1 (S): Implement live task list. Build UI.", "1. (S) Implement live task list. Build UI.", "**(S)** Implement live task list. Build UI.", "[S] Implement live task list. Build UI."]) {
    const t = parseTaskLine(line);
    assert.equal(t?.size, "S", line);
    assert.ok(t?.title.startsWith("Implement live task list"), `${line} -> ${t?.title}`);
  }
  assert.equal(parseTaskLine("**T1 (S):**"), undefined);
  assert.equal(parseTaskLine("- (M): ..."), undefined);
});

test("taskTitle and researchQueuePlan: first sentence, at most 110 characters, never a marker", () => {
  assert.equal(taskTitle("Implement live task list with collapsible steps. Build UI…"), "Implement live task list with collapsible steps");
  assert.equal(taskTitle("(S):"), "");
  assert.ok(taskTitle("word ".repeat(60)).length <= 110);
  const plan = researchQueuePlan([{ size: "S", title: "(S): Implement the thing. More text.", check: "" }, { size: "S", title: "(S)", check: "" }], [], { title: "R", id: "r-1" });
  assert.deepEqual(plan.queue.map((q) => q.title), ["Implement the thing"]);
});
