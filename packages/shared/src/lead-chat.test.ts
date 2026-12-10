import { test } from "node:test";
import assert from "node:assert/strict";
import type { ChatBoardTask } from "./hub-task-chat.js";
import { LEAD_LIMITS, buildLeadContext, claudeGuard, classifyLead, companionCommandOf, leadDesignTitle, pickCodeExecutor, sizeOfRequest, sliceFor, type LeadRoute } from "./lead-chat.js";

const NOW = 1_000_000;

test("router: each message goes to one route (table, Hebrew and English)", () => {
  const table: Array<[string, LeadRoute]> = [
    ["פתח את KesherAI", "companion"],
    ["please update KesherAI", "companion"],
    ["תתקן את קשר", "companion"],
    ["restart the companion", "companion"],
    ["תחקור איך Photoshop עושה מחיקת רקע", "research"],
    ["research how Lightroom masks work", "research"],
    ["עצב מסך הגדרות חדש", "design"],
    ["design a mockup of the lead chat", "design"],
    ["מה הבא בתור?", "next"],
    ["what's next", "next"],
    ["מה המצב", "status"],
    ["status", "status"],
    ["תקן את הבאג בדף ההגדרות", "code"],
    ["implement a dark mode toggle", "code"],
    ["add a feature that exports chats", "code"],
    ["תוסיף משימה לתקן את השעון", "tasks"],
    ["move the watch tasks to the top", "tasks"],
    ["what waits for me", "tasks"],
    ["close duplicates", "tasks"],
    ["undo", "tasks"],
    ["כמה מכסה נשארה", "tasks"],
    ["איפה שמור קובץ ההגדרות?", "ask"],
    ["why did the last release fail?", "ask"],
    ["hello there", "tasks"],
  ];
  for (const [text, route] of table) assert.equal(classifyLead(text), route, text);
});

test("router: a design request about the task board stays with the board", () => {
  assert.equal(classifyLead("design board tasks by category"), "tasks");
});

test("companion command: the verb decides, unknown verbs give none", () => {
  assert.equal(companionCommandOf("פתח את KesherAI"), "open");
  assert.equal(companionCommandOf("update KesherAI"), "update");
  assert.equal(companionCommandOf("תתקן את KesherAI"), "repair");
  assert.equal(companionCommandOf("restart KesherAI"), "restart");
  assert.equal(companionCommandOf("close KesherAI"), "stop");
  assert.equal(companionCommandOf("talk to KesherAI"), undefined);
});

test("code executor: S/M public work to the free executors, L, architecture and security to Claude Code", () => {
  assert.equal(sizeOfRequest("fix a typo in the label"), "S");
  assert.deepEqual([pickCodeExecutor("fix a typo in the settings label").executor, pickCodeExecutor("fix a typo in the settings label").claude], ["local", false]);
  assert.equal(pickCodeExecutor("add a export button to the notes page").executor, "gemini-code");
  assert.equal(pickCodeExecutor("fix the auth token refresh").executor, "claude", "security stays with Claude Code");
  assert.equal(pickCodeExecutor("rewrite the architecture of the engine plugins").claude, true);
  assert.equal(pickCodeExecutor("use opencode to rename the helper").executor, "opencode");
  assert.equal(pickCodeExecutor("let claude refactor the tabs").executor, "claude");
  assert.equal(pickCodeExecutor("x".repeat(500)).size, "L");
});

test("claude guard: stops at 95% of the weekly window, not before, and not after the reset", () => {
  const q = (week: number, resetsAt = NOW + 1000) => ({ at: NOW, sevenDay: { usedPercentage: week, resetsAt } });
  assert.equal(claudeGuard(q(94), NOW).ok, true);
  const g = claudeGuard(q(95), NOW);
  assert.deepEqual(g.ok ? [] : [g.window, g.used], ["seven_day", 95]);
  assert.equal(claudeGuard(q(99, NOW - 1), NOW).ok, true, "the window already reset");
  assert.equal(claudeGuard(undefined, NOW).ok, true, "unknown usage: the inbox's own guard still applies");
  assert.equal(claudeGuard({ at: NOW, fiveHour: { usedPercentage: 100, resetsAt: NOW + 5 } }, NOW).ok, false);
});

const HANDOFF = [
  "# Handoff",
  "## State (update on each move)",
  "- Released 0.6.546 and 0.6.547, both installed.",
  "- Waiting on Gemini research.",
  "## Standing rule (Roee, 22.11 10:04): move work to KesherAI",
  "Every task goes through the inbox first.",
  "More text that is not the first sentence.",
  "## Standing rule (Roee, 29.11 21:05): test chats",
  "Every test chat gets a test name.",
].join("\n");
const WORK = ["## Alpha", "- ✅ done one", "- ✅ done two", "- ⬜ build the thing", "- 👤 waits for Roee", "## Beta", "- ⬜ other"].join("\n");
const tasks: ChatBoardTask[] = [
  { taskId: "a", title: "One", state: "waiting", executor: "local" },
  { taskId: "b", title: "Two", state: "running", executor: "local" },
  { taskId: "c", title: "Three", state: "failed", executor: "local" },
];

test("context pack: sections, counts and next items, and a hard size cap", () => {
  const c = buildLeadContext({ handoff: HANDOFF, workList: WORK, tasks, research: ["a", "b"], quotas: [{ name: "Gemini", state: "ok", left: 0.5 }] });
  assert.match(c.text, /WORK LIST[^]*Alpha ✅2 ⬜2 → build the thing/);
  assert.match(c.text, /BOARD: waiting 1, queued 0, running 1, needs you 1/);
  assert.match(c.text, /RELEASES: 0\.6\.546/);
  assert.match(c.text, /Gemini ok 50%/);
  assert.match(c.text, /STANDING RULES:\n.*Every task goes through the inbox first\./);
  assert.ok(!c.text.includes("More text"), "only the rule's first line");
  const big = buildLeadContext({ handoff: HANDOFF + "\n" + "x ".repeat(5000), workList: Array.from({ length: 80 }, (_, i) => `## Cat ${i}\n- ⬜ item ${i} ${"y".repeat(100)}`).join("\n"), tasks, research: Array.from({ length: 50 }, (_, i) => `research ${i} ${"z".repeat(90)}`), quotas: Array.from({ length: 60 }, (_, i) => ({ name: `Provider ${i}`, state: "ok" as const })) });
  assert.ok(big.text.length <= LEAD_LIMITS.contextChars, `pack ${big.text.length} chars`);
  assert.ok(buildLeadContext({ tasks: [] }).text.length < 200, "no docs: only the board line");
});

test("context slice: a route gets only its part, under the slice cap", () => {
  const c = buildLeadContext({ handoff: HANDOFF, workList: WORK, tasks, research: ["topic one"], quotas: [{ name: "Gemini", state: "ok" }] });
  const research = sliceFor(c, "research");
  assert.match(research, /RESEARCH QUEUE: topic one/);
  assert.ok(!research.includes("WORK LIST") && !research.includes("QUOTAS"));
  assert.match(sliceFor(c, "next"), /WORK LIST: Alpha/);
  const huge = buildLeadContext({ handoff: HANDOFF, workList: WORK, tasks });
  assert.ok(sliceFor(huge, "ask").length <= LEAD_LIMITS.sliceChars);
});

test("design title: at most 160 characters, Hebrew prefix, the verb dropped", () => {
  assert.equal(leadDesignTitle("עצב מסך הגדרות"), "עיצוב: מסך הגדרות");
  const t = leadDesignTitle(`design ${"word ".repeat(80)}`);
  assert.ok(t.length <= LEAD_LIMITS.designTitleChars, String(t.length));
  assert.ok(t.startsWith("עיצוב: "));
});

test("a question about the status of the categories goes to the category list, not the task chat", () => {
  assert.equal(classifyLead("מה סטטוס הקטגוריות?"), "next");
  assert.equal(classifyLead("where are we per category"), "next");
});
