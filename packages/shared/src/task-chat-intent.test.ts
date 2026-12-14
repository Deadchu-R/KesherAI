import { test } from "node:test";
import assert from "node:assert/strict";
import type { ChatBoardTask } from "./hub-task-chat.js";
import { matchTasks, parseIntent, plainReport, repeatedTasks, similarTitles } from "./task-chat-intent.js";

const NOW = 10 * 24 * 3_600_000;
const t = (taskId: string, title: string, state = "waiting", extra: Partial<ChatBoardTask> = {}): ChatBoardTask => ({ taskId, title, state, executor: "local", ...extra });
const board = [
  t("a", "Watch approvals: show the card on the watch"),
  t("b", "Watch approvals: vibrate on a new card", "queued"),
  t("c", "Fix the hub page", "waiting", { addedAt: NOW - 3 * 24 * 3_600_000 }),
  t("d", "Fix the hub page", "waiting"),
  t("e", "Port the editor plugin", "running", { addedAt: NOW - 30 * 3_600_000 }),
  t("f", "Add the travel page", "done"),
  t("g", "Add the travel page", "waiting"),
  t("h", "תקן את דף ההגדרות", "waiting"),
];

function proposal(text: string) {
  const r = parseIntent(text, board, NOW);
  assert.equal(r?.kind, "proposal", text);
  return r as Extract<NonNullable<typeof r>, { kind: "proposal" }>;
}

test("move to the top: matches the tasks by their words, only ones that have not started, nothing destructive", () => {
  const p = proposal("move the watch tasks to the top");
  assert.deepEqual(p.actions.map((a) => [a.op, (a as { taskId: string }).taskId]), [["priority", "a"], ["priority", "b"]]);
  assert.equal((p.actions[0] as { priority: string }).priority, "high");
  assert.equal(p.destructive, false);
  assert.match(p.text, /Nothing changes before you confirm/);
  assert.equal(parseIntent("move the port editor tasks to the top", board, NOW)?.kind, "reply", "a running task is not moved");
});

test("move to the top, in Hebrew, and a Hebrew prefix still finds the word", () => {
  const p = proposal("העבר את משימות הגדרות לראש");
  assert.deepEqual(p.actions.map((a) => (a as { taskId: string }).taskId), ["h"]);
  assert.match(p.text, /שום דבר לא משתנה/);
});

test("category: by id or by name, and an unknown category is an answer, not a change", () => {
  const p = proposal("change the category of fix hub page to 0b");
  assert.deepEqual(p.actions.map((a) => [a.op, (a as { category: string }).category]), [["category", "0b"], ["category", "0b"]]);
  assert.equal(proposal("change the category of travel to watch approvals").actions.length, 1);
  const bad = parseIntent("change the category of travel to nonsense", board, NOW);
  assert.equal(bad?.kind, "reply");
  assert.match((bad as { text: string }).text, /Unknown category/);
});

test("give to: Gemini code is not Gemini; an unknown target is left to the model", () => {
  assert.equal((proposal("give the watch approvals to Gemini").actions[0] as { to: string }).to, "gemini");
  assert.match((parseIntent("give the editor plugin task to Gemini", board, NOW) as { text: string }).text, /No task that can be handed over/, "a running task is not handed over");
  const r = proposal("give the travel page to Gemini code");
  assert.equal((r.actions[0] as { to: string }).to, "gemini-code");
  assert.equal((proposal("תן את דף הגדרות ל-GhostCLI").actions[0] as { to: string }).to, "ghostcli");
  assert.equal(parseIntent("give the travel page to the moon", board, NOW), undefined);
  assert.equal((proposal("give the travel page to Codex").actions[0] as { to: string }).to, "codex");
  assert.equal((proposal("תן את דף הגדרות לקודקס").actions[0] as { to: string }).to, "codex");
});

test("duplicates and finished work: skips only tasks that have not started, keeps the earliest, and is destructive", () => {
  const d = proposal("skip duplicates");
  assert.deepEqual(d.actions.map((a) => [a.op, (a as { taskId: string }).taskId]), [["skip", "d"], ["skip", "g"]]);
  assert.equal(d.destructive, true);
  assert.deepEqual(repeatedTasks(board, true).map((x) => x.taskId), ["g"], "finished work repeated by an open task");
  const c = proposal("close everything already done");
  assert.deepEqual(c.actions.map((a) => (a as { taskId: string }).taskId), ["g"]);
  assert.equal(c.destructive, true);
  assert.equal(parseIntent("skip duplicates", [t("x", "Alone")], NOW)?.kind, "reply");
});

test("bulk safety: never more than the bulk cap, never a running task", () => {
  const many = Array.from({ length: 60 }, (_, i) => t(`m${i}`, "Same words here again", i === 3 ? "running" : "waiting"));
  const p = parseIntent("close duplicates", many, NOW) as Extract<ReturnType<typeof parseIntent>, { kind: "proposal" }>;
  assert.ok(p.actions.length <= 40);
  assert.ok(!p.actions.some((a) => (a as { taskId: string }).taskId === "m3"));
  assert.equal(matchTasks("same words", many, new Set(["waiting"])).length, 40);
});

test("stuck: lists what is older than the limit (a day by default, or the hours named)", () => {
  const day = parseIntent("what is stuck more than a day", board, NOW) as { kind: string; text: string };
  assert.equal(day.kind, "reply");
  assert.match(day.text, /Fix the hub page/);
  assert.match(day.text, /Port the editor/);
  const two = parseIntent("stuck for more than 2 days", board, NOW) as { text: string };
  assert.doesNotMatch(two.text, /Port the editor/);
  assert.match((parseIntent("מה תקוע יותר מיום", board, NOW) as { text: string }).text, /תקועות/);
});

test("add, undo, log and status sentences", () => {
  assert.deepEqual(parseIntent("תוסיף משימה לתקן את הכפתור", board, NOW), { kind: "add", title: "תקן את הכפתור" });
  assert.deepEqual(parseIntent("add a task: fix the login", board, NOW), { kind: "add", title: "fix the login" });
  assert.deepEqual(parseIntent("undo", board, NOW), { kind: "undo" });
  assert.deepEqual(parseIntent("בטל", board, NOW), { kind: "undo" });
  assert.deepEqual(parseIntent("log", board, NOW), { kind: "log" });
  assert.deepEqual(parseIntent("מה המצב?", board, NOW), { kind: "report", what: "today" });
  assert.deepEqual(parseIntent("what are the quotas", board, NOW), { kind: "report", what: "quota" });
  assert.deepEqual(parseIntent("what waits for me", board, NOW), { kind: "report", what: "waiting" });
  assert.equal(parseIntent("make the app prettier please", board, NOW), undefined);
});

test("similarTitles: same words match, different ones do not", () => {
  assert.ok(similarTitles("Fix the hub page", "fix hub page the"));
  assert.ok(!similarTitles("Fix the hub page", "Fix the editor page"));
});

test("plainReport: quotas, what waits for the owner, today's summary", () => {
  const q = [{ name: "Antigravity", state: "low" as const, left: 0.1 }, { name: "Gemini", state: "out" as const }, { name: "Local", state: "ok" as const }];
  assert.match(plainReport(board, q, true, "quota"), /Antigravity: נשאר 10%\nGemini: נגמרה/);
  const ask = [t("p", "Approve push", "needs-approval"), t("q", "Broken", "failed")];
  assert.match(plainReport(ask, [], false, "waiting"), /Waiting for your approval \(1\): "Approve push"/);
  assert.equal(plainReport([], [], false, "waiting"), "Nothing is waiting for you.");
  assert.match(plainReport(board, q, false, "today"), /Low quota: Antigravity: 10% left, Gemini: used up/);
});
